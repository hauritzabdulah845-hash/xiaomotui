/**
 * 云播控会话中枢（服务端大脑）
 * ─────────────────────────────────────────────────────────────
 * 对照帮卖语音 1.7.7 的架构：**客户端只是播放器，播什么全由服务端决定**。
 *
 *   audio-plan（决定下一条） → live-protocol（组帧） → WS（下发）
 *            ↑                                        ↓
 *            └────── played / progress / bullet / error ──┘
 *
 * 关键设计：
 *  1. seq 单调，played 带 seq，重复上报直接忽略 —— 防止断线重连把同一条播两遍；
 *  2. 低水位预推（shouldPush），播放器永远有 1 条缓冲，不会因网络抖动断音；
 *  3. 弹幕回复生成慢时用 holdUntil 在段末等待对齐，而不是硬插导致音频断裂；
 *  4. 插播项只进 forced 队列，仍由下一轮 play 帧驱动，避免 ADD_AUDIO 双播；
 *  5. 断线保留会话进入 reconnecting， grace 期内重连可续播（重发 current）。
 *
 * 所有 IO（鉴权、读任务、落流水、TTS）通过 deps 注入，核心推进逻辑可纯测。
 */
'use strict';

const plan = require('./audio-plan');
const P = require('./live-protocol');
const inter = require('./interaction');
const tts = require('./tts');

/** 连接/会话状态（与 live-engine 的业务状态机分开，这里管的是「链路」） */
const LINK = {
  IDLE: 'idle',
  CONNECTING: 'connecting',
  LIVE: 'live',
  RECONNECTING: 'reconnecting',
  FAILED: 'failed',
  PAUSED: 'paused',
  ENDED: 'ended',
};

/** 合法迁移，越界迁移会被拒绝并记日志（防状态被乱改） */
const TRANSITIONS = {
  idle: ['connecting'],
  connecting: ['live', 'failed', 'ended'],
  live: ['reconnecting', 'paused', 'failed', 'ended'],
  reconnecting: ['live', 'failed', 'ended'],
  failed: ['connecting', 'ended'],
  paused: ['live', 'ended'],
  ended: ['connecting'],
};

function canTransition(from, to) {
  return !!(TRANSITIONS[from] || []).includes(to);
}

function transition(s, to, reason) {
  if (s.status === to) return true;
  if (!canTransition(s.status, to)) {
    s.logs.push({ ts: Date.now(), text: '非法状态迁移 ' + s.status + ' → ' + to + '（已忽略）' });
    if (s.logs.length > 50) s.logs.shift();
    return false;
  }
  const from = s.status;
  s.status = to;
  s.logs.push({ ts: Date.now(), text: '状态 ' + from + ' → ' + to + (reason ? '：' + reason : '') });
  if (s.logs.length > 50) s.logs.shift();
  return true;
}

/** 默认：把一条开播任务转成编排引擎需要的配置 */
function defaultTaskConfig(task) {
  const t = task || {};
  const stream = Array.isArray(t.stream) ? t.stream : [];
  const audio = t.audio || {};
  return {
    mode: audio.mode || '1',                       // 默认半自由：按参考话术逐句播
    language: t.language || '中文',
    dialect: t.dialect || '普通话',
    polyphoneRules: audio.polyphoneRules || t.polyphoneRules || '',
    customerPrompt: t.customerPrompt || '',
    productId: t.productId || '',
    hostRatio: Number(audio.hostRatio),
    speedRange: audio.speedRange,
    pauseRange: audio.pauseRange,
    hostGapSec: Number(audio.hostGapSec),
    auxGapSec: Number(audio.auxGapSec),
    skipWords: Array.isArray(audio.skipWords) ? audio.skipWords : [],
    scripts: stream.map((x, i) => ({
      id: x.key || ('s' + (i + 1)), name: x.name || ('第 ' + (i + 1) + ' 段'),
      text: String(x.text || ''), durMs: Number(x.minutes) ? Number(x.minutes) * 60000 : 0,
      alts: Array.isArray(x.alts) ? x.alts : undefined,
      productId: x.productId || '',
      loop: !!x.loop,
    })).filter(x => x.text),
    hostAudios: Array.isArray(audio.hostAudios) ? audio.hostAudios : [],
    auxAudios: Array.isArray(audio.auxAudios) ? audio.auxAudios : [],
    remixAudios: Array.isArray(audio.remixAudios) ? audio.remixAudios : [],
    interaction: Object.assign({}, inter.DEFAULT_CFG, t.interaction || {}),
    lowWater: 1,
    leadMs: 6000,
    reconnectGraceMs: 60000,
  };
}

/**
 * @param {object} deps
 *   authenticate(token, taskId) -> {tenantId,userId,username,role}|null
 *   loadTask(tenantId, taskId)  -> task|null
 *   taskConfig(task)            -> audio-plan cfg（可选）
 *   onEvent(tenantId, taskId, ev) -> void（落播报流水）
 *   synthesize(text, opts)      -> Promise<{ok,url?}>|null（可选真实 TTS）
 *   replyFor(bullet, session)   -> Promise<string|object>|string|null（可选 AI 回复）
 *   rewriteText(item, session, ctx) -> Promise<{text,source?}|string>|null（可选实时改文/翻译）
 *   translateText(text, session)    -> Promise<{text,translated?}|string>|null（可选实时插话翻译）
 *   now() / log() / rnd()
 */
function createHub(deps) {
  const d = Object.assign({
    now: () => Date.now(),
    log: () => {},
    rnd: Math.random,
    authenticate: () => null,
    loadTask: () => null,
    taskConfig: defaultTaskConfig,
    onEvent: () => {},
    synthesize: null,
    replyFor: null,
    rewriteText: null,
    translateText: null,
  }, deps || {});

  /** taskId -> session */
  const sessions = new Map();
  /** conn.id -> { conn, taskId } */
  const links = new Map();

  function log(s, text) {
    s.logs.push({ ts: d.now(), text: String(text).slice(0, 200) });
    if (s.logs.length > 50) s.logs.shift();
    d.log('[' + s.taskId + '] ' + text);
  }

  function broadcast(s, type, payload, seq) {
    const frame = P.frame(type, payload, seq);
    let n = 0;
    for (const c of s.players) {
      if (c.closed) continue;
      try { if (c.send(frame)) n++; } catch (e) { d.log('broadcast: ' + e.message); }
    }
    return n;
  }

  function sendTo(conn, type, payload, seq) {
    try { return conn.send(P.frame(type, payload, seq)); } catch (e) { return false; }
  }

  function getSession(taskId, identity, task) {
    let s = sessions.get(taskId);
    if (s) {
      if (task) {
        s.task = task;
        s.semiAutoReply = !!task.semiAutoReply;
      }
      return s;
    }
    const cfg = d.taskConfig(task);
    s = {
      taskId,
      tenantId: identity.tenantId,
      name: (task && task.name) || taskId,
      status: LINK.IDLE,
      task: task || null,
      semiAutoReply: !!(task && task.semiAutoReply),
      cfg,
      plan: plan.initState(cfg),
      interaction: inter.initState(cfg.interaction),
      seq: 0,
      lastPlayedSeq: 0,
      current: null,
      queueSize: 0,
      remainingMs: 0,
      positionMs: 0,
      lastPushAt: 0,
      holdUntil: 0,
      players: new Set(),
      connectedAt: 0,
      disconnectedAt: 0,
      reconnectDeadline: 0,
      rnd: d.rnd,
      synthesize: d.synthesize,
      stats: {
        pushed: 0, played: 0, bullets: 0, replies: 0, errors: 0,
        forceRefresh: 0, reconnects: 0,
        aiRewrites: 0, ttsCalls: 0, ttsCacheHits: 0, ttsBillableChars: 0,
      },
      pendingReplies: [],
      logs: [],
    };
    sessions.set(taskId, s);
    log(s, '会话创建（模式 ' + plan.summary(s.plan).modeName + '）');
    return s;
  }

  /**
   * 推进一条：编排 → 可选实时改文/翻译 → 可选 TTS → 组 play 帧 → 广播。
   * 返回 {pushed, reason, action, seq}
   */
  async function advance(s, opts) {
    const o = opts || {};
    if (s.status !== LINK.LIVE) return { pushed: false, reason: '状态非直播中（' + s.status + '）' };
    const now = d.now();
    if (now < s.holdUntil) return { pushed: false, reason: '段末等待对齐中，暂缓下发' };
    if (!o.force) {
      const sp = P.shouldPush({ now, lastPushAt: s.lastPushAt, queueSize: s.queueSize, lowWater: s.cfg.lowWater, leadMs: s.cfg.leadMs });
      if (!sp.push) return { pushed: false, reason: sp.reason };
    }

    const r = plan.planNext(s.plan, now, { rnd: s.rnd });
    s.plan = r.state;
    if (r.action === 'idle' || !r.item) return { pushed: false, action: r.action, reason: r.reason };

    const item = r.item;
    let text = String(item.text || item.name || '').trim();
    let url = item.url ? String(item.url) : '';
    let textOnly = !url || /^(script|text|oss|file):\/\//i.test(url);
    let provider = '';
    let cached = false;

    // 实时大模型改文 / 跨语种口播改写（仅对文本稿执行；已有实录 .wav 碎音频片段保持原声）
    let alreadyTranslated = false;
    if (text && textOnly && r.action === 'script' && d.rewriteText) {
      try {
        const rw = await d.rewriteText(item, s, {
          action: r.action,
          mode: s.plan.mode,
          language: s.cfg.language || '中文',
          dialect: s.cfg.dialect || '普通话',
        });
        const nextText = typeof rw === 'string' ? rw : (rw && rw.text);
        if (nextText) {
          text = String(nextText).trim();
          if (rw && rw.source === 'ai') s.stats.aiRewrites++;
          if (rw && rw.translated) alreadyTranslated = true;
        }
      } catch (e) { log(s, '实时改文降级原文：' + e.message); }
    }
    if (text && textOnly && !alreadyTranslated && d.translateText && s.cfg.language && s.cfg.language !== '中文' && s.cfg.language !== '普通话') {
      try {
        const tr = await d.translateText(text, s);
        const trText = typeof tr === 'string' ? tr : (tr && tr.text);
        if (trText) text = String(trText).trim();
      } catch (e) { /* keep original text */ }
    }

    // 没可用音频地址时，可选走真实 TTS；未配置/失败就保持 text-only（播放器用本地语音朗读）
    // 若配置了助播轮换，循环段按 rotateMinutes 自动切换助播音色
    let segVoice = (s.task && s.task.voice && s.task.voice.anchor) || '';
    if (s.task && s.task.voice && Array.isArray(s.task.voice.partners) && s.task.voice.partners.length && item.loop) {
      const rotMs = Math.max(1, Number(s.task.voice.rotateMinutes) || 15) * 60000;
      const elapsed = Math.max(0, now - (s.connectedAt || now));
      const pIdx = Math.floor(elapsed / rotMs) % s.task.voice.partners.length;
      if (s.task.voice.partners[pIdx]) segVoice = s.task.voice.partners[pIdx];
    }
    if (text && textOnly && s.synthesize) {
      try {
        const a = await s.synthesize(text, {
          speed: r.speed,
          voice: segVoice,
          tenantId: s.tenantId,
          language: s.cfg.language || '中文',
          dialect: s.cfg.dialect || '普通话',
          polyphoneRules: s.cfg.polyphoneRules || '',
        });
        if (a && a.ok && a.url) {
          url = String(a.url);
          textOnly = false;
          provider = a.provider || 'tts';
          cached = !!a.cached;
          s.stats.ttsCalls++;
          if (cached) s.stats.ttsCacheHits++;
          if (Number(a.billableChars) > 0) s.stats.ttsBillableChars += Number(a.billableChars);
        }
      } catch (e) { log(s, 'TTS 失败按纯文本降级：' + e.message); }
    }

    if (item.productId) {
      s.activeProductId = item.productId;
    } else if (s.task && s.task.activeProductId) {
      s.activeProductId = s.task.activeProductId;
    }

    const seq = ++s.seq;
    const estMs = Number(item.durMs) || tts.estDurationMs(text, r.speed);
    const payload = {
      itemId: item.id || ('i' + seq),
      name: item.name || item.kind || r.action,
      text,
      url: textOnly ? '' : url,
      textOnly,
      provider,
      cached,
      language: s.cfg.language || '中文',
      dialect: s.cfg.dialect || '普通话',
      kind: r.action,
      source: item.source || '',
      productId: item.productId || s.activeProductId || '',
      voiceId: segVoice,
      speed: r.speed,
      pauseMs: r.pauseMs,
      estMs,
      reason: r.reason,
    };
    s.current = Object.assign({ seq, pushedAt: now }, payload);
    s.lastPushAt = now;
    s.queueSize = Math.max(1, s.queueSize + 1);
    s.stats.pushed++;
    broadcast(s, P.S2C.PLAY, payload, seq);
    log(s, '下发 #' + seq + ' [' + r.action + '] ' + text.slice(0, 40) + (payload.textOnly ? '（纯文本）' : (cached ? '（音频·缓存）' : '（音频）')));
    return { pushed: true, seq, action: r.action, reason: r.reason };
  }

  /** 插播：只进 forced 队列，真正的播放仍由下一轮 play 帧驱动 */
  async function pushForced(taskId, item) {
    const s = sessions.get(taskId);
    if (!s) return { ok: false, reason: '会话不存在' };
    let nextItem = Object.assign({}, item);
    if (nextItem.text && nextItem.translate !== false && !nextItem._translated && d.translateText && s.cfg.language && s.cfg.language !== '中文') {
      try {
        const tr = await d.translateText(String(nextItem.text), s);
        const trText = typeof tr === 'string' ? tr : (tr && tr.text);
        if (trText) {
          nextItem.text = String(trText).trim();
          nextItem._translated = true;
        }
      } catch (e) { log(s, '插话翻译失败：' + e.message); }
    }
    s.plan = plan.pushForced(s.plan, nextItem);
    broadcast(s, P.S2C.ADD_AUDIO, { itemId: nextItem.id || '', text: String(nextItem.text || ''), kind: nextItem.kind || '插播', queued: (s.plan.forced || []).length }, s.seq);
    log(s, '插播入队：' + String(nextItem.text || nextItem.kind).slice(0, 40));
    if (s.status === LINK.LIVE && s.queueSize <= 1) return await advance(s, { force: true });
    return { ok: true, queued: (s.plan.forced || []).length };
  }

  function onPlayed(conn, f) {
    const s = sessions.get(conn.meta.taskId);
    if (!s) return { ok: false, reason: '会话不存在' };
    const seq = Number(f.seq) || 0;
    if (seq <= s.lastPlayedSeq) return { ok: false, reason: '重复上报 #' + seq + ' 已忽略' };
    s.lastPlayedSeq = seq;
    s.stats.played++;
    s.queueSize = Math.max(0, s.queueSize - 1);
    const item = s.current || {};
    d.onEvent(s.tenantId, s.taskId, {
      type: item.source || item.kind || '播报',
      name: item.name || '', text: item.text || '',
      seq, reason: f.reason || 'ended', playedMs: Number(f.playedMs) || 0,
    });
    // 只有播放器单独发 C2S.ERROR（音频 URL 加载失败）才计「失败次数」。
    // played 里的 reason 只是本条怎么结束的，不能再计一次，否则
    // 浏览器本地朗读失败会连锁触发 forceRefresh 换签名。
    if (f.reason === 'error') log(s, '本条以 error 结束（失败计数以 error 帧为准）');
    log(s, '播完 #' + seq + '（' + (f.reason || 'ended') + '）');
    // 播完上报是「播放器明确要下一条」，必须绕过预推水位，否则会断音；
    // 但 advance 里的 holdUntil（段末等待对齐）依然生效。
    return advance(s, { force: true });
  }

  function onProgress(conn, f) {
    const s = sessions.get(conn.meta.taskId);
    if (!s) return { ok: false };
    s.positionMs = Math.max(0, Number(f.positionMs) || 0);
    const dur = Math.max(0, Number(f.durationMs) || Number(f.estMs) || 0);
    s.remainingMs = dur ? Math.max(0, dur - s.positionMs) : 0;
    return { ok: true, remainingMs: s.remainingMs };
  }

  function onError(conn, f) {
    const s = sessions.get(conn.meta.taskId);
    if (!s) return { ok: false };
    const fail = plan.recordFailure(s.plan, d.now());
    s.plan = fail.state;
    s.stats.errors++;
    log(s, '播放器报错：' + String(f.code || f.message || 'unknown').slice(0, 60));
    if (fail.forceRefresh) {
      s.stats.forceRefresh++;
      // 换签名后重发当前条；没有可换的地址就跳过，交给下一轮 advance
      if (s.current && s.current.url) {
        const sep = s.current.url.includes('?') ? '&' : '?';
        const next = Object.assign({}, s.current, { url: s.current.url + sep + 'r=' + d.now() });
        s.current = next;
        sendTo(conn, P.S2C.PLAY, next, next.seq);
        return { ok: true, action: 'retry' };
      }
    }
    return advance(s, { force: true });
  }

  /** 弹幕/互动事件 → 五类互动语 + 等待对齐 */
  async function onBullet(conn, f) {
    const s = sessions.get(conn.meta.taskId);
    if (!s) return { ok: false };
    const now = d.now();
    s.stats.bullets++;
    const kind = String(f.kind || inter.KINDS.REPLY);
    const ctx = {
      nickname: f.nickname, time: f.time || '', online: f.online,
      platform: (s.task && s.task.platform) || '', content: f.content || '',
    };
    let replyText = '';
    let replyAlreadyTranslated = false;
    if (d.replyFor) {
      try {
        const res = await Promise.resolve(d.replyFor(f, s));
        if (res && typeof res === 'object') {
          if (res.blocked) {
            log(s, '弹幕触发七层拦截：' + (res.reason || '违规'));
            return { ok: true, fired: false, blocked: true, reason: res.reason || '合规拦截' };
          }
          replyText = String(res.reply || '');
          replyAlreadyTranslated = !!res.translated;
        } else {
          replyText = String(res || '');
        }
      } catch (e) { d.log('replyFor: ' + e.message); }
    }
    const r = inter.makeInteraction({ state: s.interaction, kind, now, cfg: s.cfg.interaction, ctx });
    s.interaction = r.state;
    if (!r.item) return { ok: true, fired: false, reason: r.reason };

    let text = r.item.text;
    let skipTranslate = false;
    if (kind === inter.KINDS.REPLY && replyText) {
      if (replyAlreadyTranslated && s.cfg.language && s.cfg.language !== '中文') {
        // 已是目标语种口语回答：直接用外语回答，不拼中文前缀
        text = replyText;
        skipTranslate = true;
      } else {
        text = inter.render('[昵称]问：' + String(f.content || '').slice(0, 40) + '。' + replyText, ctx);
      }
      s.stats.replies++;
      // 半自动人工智能接管模式：高意向问答先进入待确认队列，等主播/运营点「确认插播 / 改写 / 跳过」
      if (s.task && s.task.semiAutoReply && !f.autoConfirmed) {
        if (!Array.isArray(s.pendingReplies)) s.pendingReplies = [];
        const pendingItem = {
          id: 'pr_' + now + '_' + s.stats.bullets,
          nickname: String(f.nickname || '观众').slice(0, 32),
          content: String(f.content || '').slice(0, 200),
          reply: replyText,
          text,
          kind,
          skipTranslate,
          createdAt: new Date(now).toISOString(),
          status: '待确认',
        };
        s.pendingReplies.unshift(pendingItem);
        if (s.pendingReplies.length > 30) s.pendingReplies.length = 30;
        broadcast(s, P.S2C.PENDING_REPLY, { item: pendingItem }, s.seq);
        log(s, '弹幕进入半自动待审：' + pendingItem.nickname + ' -> ' + pendingItem.content.slice(0, 24));
        return { ok: true, fired: false, pending: true, item: pendingItem };
      }
    }
    // 回复生成慢于当前剩余时长 → 段末等一会儿再下发，避免迟到十几秒或硬插断裂
    const genMs = Number(f.genMs) || (kind === inter.KINDS.REPLY ? 3500 : 0);
    if (genMs > 0 && s.remainingMs > 0) {
      const w = P.shouldWait({ remainingMs: s.remainingMs, genMs, maxWaitMs: (s.cfg.interaction && s.cfg.interaction.maxWaitMs) || 8000 });
      broadcast(s, P.S2C.DENG_DANMU, { wait: w.wait, waitMs: w.waitMs, reason: w.reason, kind }, s.seq);
      if (w.wait) s.holdUntil = Math.max(s.holdUntil, now + w.waitMs);
    }
    return await pushForced(s.taskId, Object.assign({}, r.item, {
      text,
      source: '互动语',
      _translated: skipTranslate,
    }));
  }

  async function hello(conn, f) {
    const identity = d.authenticate(f.token, f.taskId);
    if (!identity) {
      sendTo(conn, P.S2C.ERROR, { code: 401, msg: '令牌无效或已过期' });
      conn.close(4001, 'unauthorized');
      return { ok: false, reason: '鉴权失败' };
    }
    const task = d.loadTask(identity.tenantId, f.taskId);
    if (!task) {
      sendTo(conn, P.S2C.ERROR, { code: 404, msg: '开播任务不存在' });
      conn.close(4004, 'task not found');
      return { ok: false, reason: '任务不存在' };
    }
    const s = getSession(f.taskId, identity, task);
    const wasLive = s.status === LINK.LIVE || s.status === LINK.RECONNECTING;
    // failed / ended / idle 不能直接跳到 live，先回 connecting
    if (![LINK.CONNECTING, LINK.LIVE, LINK.RECONNECTING, LINK.PAUSED].includes(s.status)) {
      transition(s, LINK.CONNECTING, '播放器接入');
    }
    transition(s, LINK.LIVE, wasLive ? '断线重连' : '首次接入');
    if (wasLive) s.stats.reconnects++;
    s.connectedAt = d.now();
    s.disconnectedAt = 0;
    s.reconnectDeadline = 0;
    s.players.add(conn);
    conn.ready = true;
    conn.meta = Object.assign({}, identity, { taskId: f.taskId });
    links.set(conn.id, { conn, taskId: f.taskId });

    sendTo(conn, P.S2C.HELLO, {
      taskId: s.taskId, name: s.name, status: s.status,
      mode: plan.summary(s.plan).modeName,
      heartbeatMs: P.TIMING.HEARTBEAT_MS,
      proto: P.PROTO,
      resumed: wasLive && !!s.current,
    }, s.seq);
    log(s, '播放器 ' + conn.id + ' 接入' + (wasLive ? '（续播）' : ''));

    // 断线重连：把没播完的那条原样重发，seq 不变，播放器据此去重
    if (wasLive && s.current) sendTo(conn, P.S2C.PLAY, s.current, s.current.seq);
    else await advance(s, { force: true });
    return { ok: true, taskId: s.taskId, resumed: wasLive && !!s.current };
  }

  function detach(conn) {
    const l = links.get(conn.id);
    links.delete(conn.id);
    if (!l) return;
    const s = sessions.get(l.taskId);
    if (!s) return;
    s.players.delete(conn);
    log(s, '播放器 ' + conn.id + ' 断开（剩余 ' + s.players.size + ' 个）');
    if (s.players.size === 0 && s.status === LINK.LIVE) {
      if (transition(s, LINK.RECONNECTING, '全部播放器离线')) {
        s.disconnectedAt = d.now();
        s.reconnectDeadline = d.now() + (Number(s.cfg.reconnectGraceMs) || 60000);
      }
    }
  }

  function attach(conn) {
    conn.on('message', async (raw) => {
      try { await handle(conn, raw); } catch (e) { d.log('handle: ' + e.message); }
    });
    conn.on('close', () => detach(conn));
    conn.on('error', () => detach(conn));
    // 握手后 10 秒内不发 ready 视为僵连接
    const grace = setTimeout(() => { if (!conn.ready && !conn.closed) { d.log('hello 超时，关闭 ' + conn.id); conn.close(4008, 'hello timeout'); } }, 10000);
    if (grace.unref) grace.unref();
    return conn;
  }

  async function handle(conn, raw) {
    const r = P.parse(raw, 'c2s');
    if (!r.ok) { sendTo(conn, P.S2C.ERROR, { code: 400, msg: r.reason }); return { ok: false, reason: r.reason }; }
    const f = r.data;
    switch (r.type) {
      case P.C2S.HELLO: return await hello(conn, f);
      case P.C2S.PING: sendTo(conn, P.S2C.PONG, { ts: d.now() }); return { ok: true };
      default: break;
    }
    if (!conn.ready || !conn.meta || !conn.meta.taskId) {
      sendTo(conn, P.S2C.ERROR, { code: 409, msg: '请先发送 ready 完成鉴权' });
      return { ok: false, reason: '未鉴权' };
    }
    switch (r.type) {
      case P.C2S.PLAYED: return await onPlayed(conn, f);
      case P.C2S.PROGRESS: return onProgress(conn, f);
      case P.C2S.ERROR: return await onError(conn, f);
      case P.C2S.BULLET: return await onBullet(conn, f);
      case P.C2S.PULL: {
        const s = sessions.get(conn.meta.taskId);
        return s ? await advance(s, { force: true }) : { ok: false, reason: '会话不存在' };
      }
      case P.C2S.LOG: {
        const s = sessions.get(conn.meta.taskId);
        if (s) log(s, '播放器日志：' + String(f.message || '').slice(0, 120));
        return { ok: true };
      }
      default: return { ok: false, reason: '未处理的指令 ' + r.type };
    }
  }

  /** 心跳巡检：低水位补帧、重连超时、单条卡死 */
  async function tick() {
    const now = d.now();
    const out = [];
    for (const s of sessions.values()) {
      if (s.status === LINK.LIVE) {
        if (s.current && now - s.current.pushedAt > P.TIMING.MAX_ITEM_MS) {
          log(s, '单条播放超时，强制换下一条');
          s.stats.errors++;
          s.queueSize = 0;
          await advance(s, { force: true });
          out.push({ taskId: s.taskId, action: 'timeout-skip' });
        } else {
          const r = await advance(s);
          if (r.pushed) out.push({ taskId: s.taskId, action: 'prefetch', seq: r.seq });
        }
        broadcast(s, P.S2C.ROOM_STATS, {
          online: s.players.size, played: s.stats.played, bullets: s.stats.bullets,
          replies: s.stats.replies, errors: s.stats.errors,
        }, s.seq);
      } else if (s.status === LINK.RECONNECTING && s.reconnectDeadline && now > s.reconnectDeadline) {
        transition(s, LINK.FAILED, '重连宽限期已过');
        out.push({ taskId: s.taskId, action: 'failed' });
      } else if (s.status === LINK.ENDED && s.disconnectedAt && now - s.disconnectedAt > 10 * 60 * 1000) {
        sessions.delete(s.taskId);
      }
    }
    return out;
  }

  function pause(taskId) {
    const s = sessions.get(taskId);
    if (!s || s.status !== LINK.LIVE) return { ok: false, reason: '当前不可暂停' };
    transition(s, LINK.PAUSED, '服务端暂停');
    return { ok: !!broadcast(s, P.S2C.PAUSE, { reason: '服务端暂停' }, s.seq) };
  }

  function resume(taskId) {
    const s = sessions.get(taskId);
    if (!s || s.status !== LINK.PAUSED) return { ok: false, reason: '当前未暂停' };
    transition(s, LINK.LIVE, '服务端恢复');
    broadcast(s, P.S2C.RESUME, {}, s.seq);
    return { ok: true };
  }

  function close(taskId) {
    const s = sessions.get(taskId);
    if (!s) return { ok: false, reason: '会话不存在' };
    transition(s, LINK.ENDED, '关播');
    s.disconnectedAt = d.now();
    broadcast(s, P.S2C.CLOSE, { reason: '直播已结束' }, s.seq);
    for (const c of s.players) { try { c.close(1000, '直播结束'); } catch (e) { /* ignore */ } }
    s.players.clear();
    return { ok: true, stats: Object.assign({}, s.stats) };
  }

  function triggerSoundFx(taskId, fxId, opts) {
    const s = sessions.get(taskId);
    const o = opts || {};
    if (!s || !s.players.size) return { ok: false, reason: '当前无在线播放器连接' };
    const sent = broadcast(s, P.S2C.SOUNDFX, {
      fxId: String(fxId || 'ding'),
      label: String(o.label || fxId || '提示音'),
      volume: o.volume != null ? Number(o.volume) : 0.85,
    }, s.seq);
    log(s, '下发垫音音效：' + String(fxId || 'ding'));
    return { ok: sent > 0, sent };
  }

  async function resolvePendingReply(taskId, replyId, actionOrOpts, overrideTextArg) {
    const s = sessions.get(taskId);
    if (!s) return { ok: false, reason: '会话不存在' };
    const isObj = actionOrOpts && typeof actionOrOpts === 'object';
    const action = isObj ? String(actionOrOpts.decision || actionOrOpts.action || 'approve') : String(actionOrOpts || 'approve');
    const overrideText = isObj ? actionOrOpts.overrideText : overrideTextArg;
    const list = Array.isArray(s.pendingReplies) ? s.pendingReplies : [];
    const idx = list.findIndex((x) => x.id === replyId);
    if (idx < 0) return { ok: false, reason: '待审回复已处理或不存在' };
    const item = list[idx];
    list.splice(idx, 1);
    if (action === 'skip') {
      log(s, '跳过半自动回复：' + item.nickname);
      return { ok: true, action: 'skip', item };
    }
    const finalText = String(overrideText || item.text || item.reply || '').trim();
    if (!finalText) return { ok: false, reason: '回复文案不能为空' };
    const pushed = await pushForced(s.taskId, {
      key: 'pending_' + item.id,
      kind: item.kind || 'reply',
      name: '接管插播(' + item.nickname + ')',
      text: finalText,
      source: '人工确认插播',
      priority: 100,
      _translated: !!item.skipTranslate && !overrideText,
    });
    return { ok: true, action: action || 'approve', pushed, text: finalText };
  }

  /** 给 /api/live/sessions 与前端面板 */
  function describe() {
    return [...sessions.values()].map(s => ({
      taskId: s.taskId, name: s.name, tenantId: s.tenantId, status: s.status,
      mode: plan.summary(s.plan).modeName, modeKey: s.plan.mode,
      activeProductId: s.activeProductId || (s.task && (s.task.activeProductId || s.task.productId)) || '',
      semiAutoReply: !!(s.task && s.task.semiAutoReply),
      pendingReplies: (s.pendingReplies || []).slice(0, 20),
      players: s.players.size, seq: s.seq, lastPlayedSeq: s.lastPlayedSeq,
      queueSize: s.queueSize, remainingMs: s.remainingMs,
      holdUntil: s.holdUntil || 0,
      current: s.current ? { seq: s.current.seq, name: s.current.name, text: s.current.text, kind: s.current.kind, textOnly: s.current.textOnly, speed: s.current.speed } : null,
      connectedAt: s.connectedAt, disconnectedAt: s.disconnectedAt,
      stats: Object.assign({}, s.stats),
      forced: (s.plan.forced || []).length,
      logs: s.logs.slice(-8),
    }));
  }

  /** 热更新运行中会话的商品与话术队列（用于多品切品与分时段话术策略） */
  function reloadTask(taskId, nextTask, reason) {
    const s = sessions.get(taskId);
    if (!s || !nextTask) return { ok: false, reason: '会话不存在' };
    s.task = JSON.parse(JSON.stringify(nextTask));
    s.semiAutoReply = !!(s.task && s.task.semiAutoReply);
    const cfg = d.taskConfig(s.task);
    s.cfg = cfg;
    if (s.task.activeProductId) s.activeProductId = s.task.activeProductId;
    if (Array.isArray(cfg.scripts) && cfg.scripts.length) {
      s.plan = Object.assign({}, s.plan, {
        scripts: cfg.scripts,
        cursor: Object.assign({}, s.plan.cursor, { script: 0 }),
      });
    }
    log(s, reason || '热更新任务话术/商品上下文');
    return { ok: true };
  }

  function stats() {
    const list = describe();
    return {
      sessions: list.length,
      live: list.filter(x => x.status === LINK.LIVE).length,
      players: list.reduce((n, x) => n + x.players, 0),
      pushed: list.reduce((n, x) => n + x.stats.pushed, 0),
      played: list.reduce((n, x) => n + x.stats.played, 0),
      bullets: list.reduce((n, x) => n + x.stats.bullets, 0),
      errors: list.reduce((n, x) => n + x.stats.errors, 0),
      aiRewrites: list.reduce((n, x) => n + (x.stats.aiRewrites || 0), 0),
      ttsCalls: list.reduce((n, x) => n + (x.stats.ttsCalls || 0), 0),
      ttsCacheHits: list.reduce((n, x) => n + (x.stats.ttsCacheHits || 0), 0),
      ttsBillableChars: list.reduce((n, x) => n + (x.stats.ttsBillableChars || 0), 0),
    };
  }

  return {
    LINK, TRANSITIONS, canTransition, transition,
    sessions, links,
    attach, detach, handle, hello, advance, pushForced,
    onPlayed, onProgress, onError, onBullet,
    pause, resume, close, tick, describe, stats, reloadTask,
    triggerSoundFx, resolvePendingReply,
    getSession, broadcast, log,
  };
}

module.exports = {
  LINK, TRANSITIONS, canTransition, transition, defaultTaskConfig,
  createHub,
};
