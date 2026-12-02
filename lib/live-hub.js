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
  const chunkSec = Math.max(5, Number(audio.chunkSec) || 30);
  // 长音频（> 1.5 倍目标片长）按 chunkPlan 切成碎片入池：同一 URL 带 startMs/endMs，
  // 播放器 seek 到片段区间播放 —— 这是 chunkPlan 的生产调用点（此前只有测试在用）。
  const expandChunks = (list) => (Array.isArray(list) ? list : []).flatMap((a) => {
    const dur = Number(a && (a.durMs || a.duration)) || 0;
    if (!a || !a.url || dur <= chunkSec * 1500) return [a];
    const parts = plan.chunkPlan(dur, chunkSec);
    if (!parts.length) return [a];
    return parts.map((p) => Object.assign({}, a, {
      id: String(a.id || 'a') + '#' + p.index,
      startMs: p.startMs, endMs: p.endMs, durMs: p.durMs,
    }));
  });
  return {
    mode: audio.mode || '1',                       // 默认半自由：按参考话术逐句播
    hostRatio: Number(audio.hostRatio),
    speedRange: audio.speedRange,
    pauseRange: audio.pauseRange,
    hostGapSec: Number(audio.hostGapSec),
    auxGapSec: Number(audio.auxGapSec),
    scripts: stream.map((x, i) => ({
      id: x.key || ('s' + (i + 1)), name: x.name || ('第 ' + (i + 1) + ' 段'),
      text: String(x.text || ''), durMs: Number(x.minutes) ? Number(x.minutes) * 60000 : 0,
    })).filter(x => x.text),
    hostAudios: expandChunks(audio.hostAudios),
    auxAudios: expandChunks(audio.auxAudios),
    remixAudios: expandChunks(audio.remixAudios),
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
 *   replyFor(bullet, session)   -> string|null（可选 AI 回复）
 *   transformText(mode, text, session) -> Promise<string>|string（可选：按播报模式改写稿子，
 *                                 semi 逐句改写 / free 自由发挥 / humanized 拟人化；off 不调用）
 *   balanceFor(tenantId)        -> {算力,点数,余额,直播时长}|null（可选：余额变化时推 upsuanli）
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
    transformText: null,
    balanceFor: null,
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
      s.task = task || s.task;
      // 上一场已关播/失败的会话被复用时，必须按最新任务配置重建编排状态，
      // 否则改了播报模式/话术后重开播仍按旧模式播。
      if (task && (s.status === LINK.ENDED || s.status === LINK.FAILED)) {
        s.cfg = d.taskConfig(task);
        s.plan = plan.initState(s.cfg);
        s.interaction = inter.initState(s.cfg.interaction);
        s.seq = 0; s.lastPlayedSeq = 0; s.current = null;
        s.queueSize = 0; s.remainingMs = 0; s.positionMs = 0;
        s.lastPushAt = 0; s.holdUntil = 0; s.lastPullAt = 0; s.lastBalanceKey = '';
        s.name = task.name || s.name;
        log(s, '会话按最新配置重建（模式 ' + plan.summary(s.plan).modeName + '）');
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
      stats: { pushed: 0, played: 0, bullets: 0, replies: 0, errors: 0, forceRefresh: 0, reconnects: 0 },
      logs: [],
    };
    sessions.set(taskId, s);
    log(s, '会话创建（模式 ' + plan.summary(s.plan).modeName + '）');
    return s;
  }

  /**
   * 推进一条：编排 → 可选 TTS → 组 play 帧 → 广播。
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

    // 模式差异化：semi 逐句改写 / free 自由发挥 / humanized 拟人化（off 原样朗读）。
    // 只作用于话术条目；碎音频是现成音频，不改文本。变换失败就用原文，不中断播控。
    if (text && r.action === 'script' && d.transformText && ['semi', 'free', 'humanized'].includes(s.plan.mode)) {
      try {
        const t2 = await d.transformText(s.plan.mode, text, s);
        if (t2 && String(t2).trim()) text = String(t2).trim();
      } catch (e) { log(s, '模式改写失败用原文：' + e.message); }
    }

    // 没可用音频地址时，可选走真实 TTS；未配置/失败就保持 text-only（播放器用本地语音朗读）
    if (text && textOnly && s.synthesize) {
      try {
        const a = await s.synthesize(text, {
          speed: r.speed,
          voice: (s.task && s.task.voice && s.task.voice.anchor) || '',
          tenantId: s.tenantId,
        });
        if (a && a.ok && a.url) { url = String(a.url); textOnly = false; provider = a.provider || 'tts'; }
      } catch (e) { log(s, 'TTS 失败按纯文本降级：' + e.message); }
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
      kind: r.action,
      source: item.source || '',
      speed: r.speed,
      pauseMs: r.pauseMs,
      estMs,
      // 碎音频片段区间（chunkPlan 切分产物）：播放器 seek 到 startMs、播到 endMs 停
      startMs: Number(item.startMs) || 0,
      endMs: Number(item.endMs) || 0,
      reason: r.reason,
    };
    s.current = Object.assign({ seq, pushedAt: now }, payload);
    s.lastPushAt = now;
    s.queueSize = Math.max(1, s.queueSize + 1);
    s.stats.pushed++;
    broadcast(s, P.S2C.PLAY, payload, seq);
    log(s, '下发 #' + seq + ' [' + r.action + '] ' + text.slice(0, 40) + (payload.textOnly ? '（纯文本）' : '（音频）'));
    return { pushed: true, seq, action: r.action, reason: r.reason };
  }

  /** 插播：只进 forced 队列，真正的播放仍由下一轮 play 帧驱动 */
  async function pushForced(taskId, item) {
    const s = sessions.get(taskId);
    if (!s) return { ok: false, reason: '会话不存在' };
    s.plan = plan.pushForced(s.plan, item);
    broadcast(s, P.S2C.ADD_AUDIO, { itemId: item.id || '', text: String(item.text || ''), kind: item.kind || '插播', queued: (s.plan.forced || []).length }, s.seq);
    log(s, '插播入队：' + String(item.text || item.kind).slice(0, 40));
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

  async function onError(conn, f) {
    const s = sessions.get(conn.meta.taskId);
    if (!s) return { ok: false };
    const fail = plan.recordFailure(s.plan, d.now());
    s.plan = fail.state;
    s.stats.errors++;
    log(s, '播放器报错：' + String(f.code || f.message || 'unknown').slice(0, 60));
    if (fail.forceRefresh) {
      s.stats.forceRefresh++;
      // 先发 whatstatus 回执，让播放器知道服务端正在换源（此前这帧从不发送）
      sendTo(conn, P.S2C.STATUS, { status: 'forceRefresh', note: '音频连续失败，正在重新合成当前条' }, s.seq);
      // 真换源：绕过缓存重新合成当前条文本，拿新文件地址重发；合成不可用时才退回拼时间戳
      if (s.current && s.current.text && s.synthesize) {
        try {
          const a = await s.synthesize(s.current.text, {
            speed: s.current.speed, noCache: true,
            voice: (s.task && s.task.voice && s.task.voice.anchor) || '',
            tenantId: s.tenantId,
          });
          if (a && a.ok && a.url) {
            const next = Object.assign({}, s.current, { url: String(a.url), textOnly: false, provider: a.provider || s.current.provider });
            s.current = next;
            sendTo(conn, P.S2C.PLAY, next, next.seq);
            log(s, 'forceRefresh 已重新合成并重发 #' + next.seq);
            return { ok: true, action: 'retry-resynth' };
          }
        } catch (e) { log(s, 'forceRefresh 重合成失败：' + e.message); }
      }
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
    if (d.replyFor) {
      try { replyText = String(d.replyFor(f, s) || ''); } catch (e) { d.log('replyFor: ' + e.message); }
    }
    const r = inter.makeInteraction({ state: s.interaction, kind, now, cfg: s.cfg.interaction, ctx });
    s.interaction = r.state;
    if (!r.item) return { ok: true, fired: false, reason: r.reason };

    let text = r.item.text;
    if (kind === inter.KINDS.REPLY && replyText) {
      text = inter.render('[昵称]问：' + String(f.content || '').slice(0, 40) + '。' + replyText, ctx);
      s.stats.replies++;
    }
    // 回复生成慢于当前剩余时长 → 段末等一会儿再下发，避免迟到十几秒或硬插断裂
    const genMs = Number(f.genMs) || (kind === inter.KINDS.REPLY ? 3500 : 0);
    if (genMs > 0 && s.remainingMs > 0) {
      const w = P.shouldWait({ remainingMs: s.remainingMs, genMs, maxWaitMs: (s.cfg.interaction && s.cfg.interaction.maxWaitMs) || 8000 });
      broadcast(s, P.S2C.DENG_DANMU, { wait: w.wait, waitMs: w.waitMs, reason: w.reason, kind }, s.seq);
      if (w.wait) s.holdUntil = Math.max(s.holdUntil, now + w.waitMs);
    }
    return await pushForced(s.taskId, Object.assign({}, r.item, { text, source: '互动语' }));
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
          // 先让播放器停掉卡住的这条（nextaudio），再下发下一条，避免两条叠播
          broadcast(s, P.S2C.NEXT, { reason: '单条超时，跳过' }, s.seq);
          await advance(s, { force: true });
          out.push({ taskId: s.taskId, action: 'timeout-skip' });
        } else {
          const r = await advance(s);
          if (r.pushed) out.push({ taskId: s.taskId, action: 'prefetch', seq: r.seq });
          // 没内容可下发且队列已空：发 sendAudio 让播放器主动 pull，
          // 播放器拉到新内容（或仍为空）都会回一帧，链路保持活着；10 秒内不重复发。
          else if (r.action === 'idle' && s.queueSize === 0 && now - (s.lastPullAt || 0) >= 10000) {
            s.lastPullAt = now;
            broadcast(s, P.S2C.PULL, { reason: r.reason || '暂无可播内容' }, s.seq);
            out.push({ taskId: s.taskId, action: 'pull' });
          }
        }
        broadcast(s, P.S2C.ROOM_STATS, {
          online: s.players.size, played: s.stats.played, bullets: s.stats.bullets,
          replies: s.stats.replies, errors: s.stats.errors,
        }, s.seq);
        // 余额变化才推 upsuanli，避免每 5 秒刷屏
        if (d.balanceFor) {
          try {
            const bal = d.balanceFor(s.tenantId);
            const key = bal ? JSON.stringify(bal) : '';
            if (bal && key !== s.lastBalanceKey) {
              s.lastBalanceKey = key;
              broadcast(s, P.S2C.BALANCE, { balances: bal }, s.seq);
            }
          } catch (e) { /* 余额查询失败不影响播控 */ }
        }
      } else if (s.status === LINK.RECONNECTING && s.reconnectDeadline && now > s.reconnectDeadline) {
        transition(s, LINK.FAILED, '重连宽限期已过');
        out.push({ taskId: s.taskId, action: 'failed' });
      } else if (s.status === LINK.ENDED && s.disconnectedAt && now - s.disconnectedAt > 10 * 60 * 1000) {
        sessions.delete(s.taskId);
      }
    }
    return out;
  }

  /** 跳过当前条：发 nextaudio，播放器 finish(skipped) 上报 played 后自然推进下一条 */
  function skipCurrent(taskId) {
    const s = sessions.get(taskId);
    if (!s || s.status !== LINK.LIVE) return { ok: false, reason: '当前不可跳过' };
    const n = broadcast(s, P.S2C.NEXT, { reason: '服务端跳过本条' }, s.seq);
    log(s, '跳过当前条 #' + s.seq);
    return { ok: !!n, seq: s.seq };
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

  /** 给 /api/live/sessions 与前端面板 */
  function describe() {
    return [...sessions.values()].map(s => ({
      taskId: s.taskId, name: s.name, tenantId: s.tenantId, status: s.status,
      mode: plan.summary(s.plan).modeName, modeKey: s.plan.mode,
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
    };
  }

  return {
    LINK, TRANSITIONS, canTransition, transition,
    sessions, links,
    attach, detach, handle, hello, advance, pushForced,
    onPlayed, onProgress, onError, onBullet,
    pause, resume, close, tick, describe, stats, skipCurrent,
    getSession, broadcast, log,
  };
}

module.exports = {
  LINK, TRANSITIONS, canTransition, transition, defaultTaskConfig,
  createHub,
};
