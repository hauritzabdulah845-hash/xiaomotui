/**
 * 直播语音播控引擎（纯函数，无 IO）
 * ─────────────────────────────────────────────────────────────
 * 对应原系统 /biz/ail/liveseat/task/* 的语义：
 *   basicset / advancedset / languageset / telltime / livechat / startlive / stoplive
 *
 * 这里只做「算」：时间轴怎么走、什么时候该报时、什么时候该插话、下一句该用谁的声音。
 * 落库、扣费、审计由 server.js 负责，保证这些逻辑可以单独跑测试。
 *
 * 设计约束：
 *   1. 不生成音频，只产出「播报稿 + 时间轴」，音频合成由外部 TTS 或人工完成；
 *   2. 单进程内的状态机，任务对象是不可变的（advance 返回新对象），避免定时器写坏引用；
 *   3. 所有时间都以毫秒时间戳传入，不在函数内部读 Date.now()，方便测试。
 */

const MIN = 60 * 1000;
/** 中文 TTS 语速经验值：约 4 字/秒 */
const CHARS_PER_SEC = 4;
const MIN_SEG_MS = 8 * 1000;

const STATUS = {
  IDLE: '未开播',
  LIVE: '直播中',
  PAUSED: '已暂停',
  ENDED: '已结束',
};

const TELLTIME_STYLES = ['完整', '简洁', '仅整点', '每半点', '自定义'];

/** 默认定时播报模板 */
const TELLTIME_TPL = {
  完整: '现在是{period}{hour}点{minute}分，{online}。',
  简洁: '现在{period}{hour}点{minute}分。',
  仅整点: '现在是{period}{hour}点整，{online}。',
  每半点: '现在是{period}{hour}点{minute}分，{online}。',
  自定义: '现在是{hour}点{minute}分。',
};

/** 冷场插话的默认话术，可按任务覆盖 */
const INSERT_TPL = [
  '刚进来的朋友点个关注，右下角小黄车是今天的福利价。',
  '还没有人扣 1 吗？扣个 1，我把细节讲细一点。',
  '再讲三分钟我们就上福利，没点关注的先点一下。',
  '有问题的直接把问题打在公屏上，我一条条回。',
];

/* ------------------------------------------------------------------ */
/* 基础工具                                                            */
/* ------------------------------------------------------------------ */

const pad2 = (n) => String(n).padStart(2, '0');

function parseHM(s, fallback) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return fallback;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h > 23 || mi > 59) return fallback;
  return h * 60 + mi;
}

function periodOf(hour) {
  if (hour < 5) return '凌晨';
  if (hour < 9) return '早上';
  if (hour < 12) return '上午';
  if (hour < 13) return '中午';
  if (hour < 18) return '下午';
  if (hour < 23) return '晚上';
  return '深夜';
}

/** 估算一段话术的播放时长：优先用显式 minutes，否则按字数折算 */
function estDurMs(text, minutes) {
  const m = Number(minutes);
  if (Number.isFinite(m) && m > 0) return Math.max(MIN_SEG_MS, Math.round(m * MIN));
  const chars = String(text || '').replace(/\s+/g, '').length;
  return Math.max(MIN_SEG_MS, Math.round((chars / CHARS_PER_SEC) * 1000));
}

/**
 * 把话术分块编译成时间轴。
 * @param {Array} stream [{key,name,text,minutes,loop,cta}]
 * @returns {{items:Array, totalMs:number, loopFrom:number}}
 */
function buildTimeline(stream) {
  const list = Array.isArray(stream) ? stream.filter((x) => x && String(x.text || '').trim()) : [];
  let cursor = 0;
  let loopFrom = -1;
  const items = list.map((seg, i) => {
    const durMs = estDurMs(seg.text, seg.minutes);
    const item = {
      index: i,
      key: seg.key || 's' + (i + 1),
      name: seg.name || '第 ' + (i + 1) + ' 段',
      text: String(seg.text || ''),
      cta: Array.isArray(seg.cta) ? seg.cta : [],
      loop: !!seg.loop,
      minutes: Number(seg.minutes) || 0,
      startMs: cursor,
      durMs,
      endMs: cursor + durMs,
      chars: String(seg.text || '').replace(/\s+/g, '').length,
    };
    if (item.loop && loopFrom < 0) loopFrom = i;
    cursor += durMs;
    return item;
  });
  return { items, totalMs: cursor, loopFrom };
}

/* ------------------------------------------------------------------ */
/* 状态机                                                              */
/* ------------------------------------------------------------------ */

/** 累计播放毫秒：暂停期间不前进 */
function elapsedMs(task, now) {
  const p = task.progress || {};
  const base = Number(p.elapsedMs) || 0;
  if (task.status !== STATUS.LIVE || !p.runningSince) return base;
  return base + Math.max(0, now - Number(p.runningSince));
}

/** 当前应该播到哪一段、还剩多久 */
function computeState(task, now) {
  const tl = buildTimeline(task.stream || []);
  const total = Math.max(1, tl.totalMs);
  const el = elapsedMs(task, now);
  const loopFrom = tl.loopFrom >= 0 ? tl.items[tl.loopFrom].startMs : -1;
  let eff = el;
  if (loopFrom >= 0 && el >= total && total > loopFrom) {
    eff = loopFrom + ((el - loopFrom) % (total - loopFrom));
  }
  const cursor = Math.min(tl.items.length - 1, Math.max(0, tl.items.findIndex((it) => eff < it.endMs)));
  const cur = tl.items[cursor] || null;
  return {
    timeline: tl,
    elapsedMs: el,
    effectiveMs: eff,
    cursor,
    current: cur,
    remainMs: cur ? Math.max(0, cur.endMs - eff) : 0,
    segProgress: cur ? Math.min(1, Math.max(0, (eff - cur.startMs) / cur.durMs)) : 0,
    finished: loopFrom < 0 && el >= total,
    looped: loopFrom >= 0 && el >= total,
  };
}

/** 开播：未开播 / 已结束 都可开 */
function start(task, now) {
  if (task.status === STATUS.LIVE) return { task, events: [] };
  const next = clone(task);
  const restart = task.status === STATUS.ENDED;   // 已结束再开播 = 新的一场
  next.status = STATUS.LIVE;
  next.progress = Object.assign({}, next.progress, {
    runningSince: now,
    // 新一场必须刷新开始时间，否则对账里第二场的「开始时间」会沿用上一场
    startedAt: restart ? now : ((next.progress && next.progress.startedAt) || now),
    pausedAt: 0,
    // 开播瞬间把「已报过的边界」对齐到现在，否则第一次 tick 会把上一个整点补报一遍
    lastTellAt: lastTellTimeAt(next.tellTime, now) || 0,
  });
  if (restart) { next.progress.elapsedMs = 0; next.progress.lastChatAt = now; next.progress.insertCount = 0; }
  return {
    task: next,
    events: [{ type: '状态', text: restart ? '重新开播' : '开播' }],
  };
}

function pause(task, now) {
  if (task.status !== STATUS.LIVE) throw new Error('只有直播中的任务可以暂停');
  const next = clone(task);
  next.progress = Object.assign({}, next.progress, {
    elapsedMs: elapsedMs(task, now),
    runningSince: 0,
    pausedAt: now,
  });
  next.status = STATUS.PAUSED;
  return { task: next, events: [{ type: '状态', text: '暂停' }] };
}

function resume(task, now) {
  if (task.status !== STATUS.PAUSED) throw new Error('只有已暂停的任务可以恢复');
  const next = clone(task);
  next.progress = Object.assign({}, next.progress, { runningSince: now, pausedAt: 0 });
  next.status = STATUS.LIVE;
  return { task: next, events: [{ type: '状态', text: '恢复播放' }] };
}

function stop(task, now) {
  if (task.status === STATUS.IDLE || task.status === STATUS.ENDED) throw new Error('任务未在直播中');
  const next = clone(task);
  next.progress = Object.assign({}, next.progress, {
    elapsedMs: elapsedMs(task, now),
    runningSince: 0,
    stoppedAt: now,
  });
  next.status = STATUS.ENDED;
  next.endedAt = new Date(now).toISOString();
  return { task: next, events: [{ type: '状态', text: '关播' }] };
}

/** 跳到指定段（下一句 / 跳过 / 指定） */
function seek(task, targetIndex, now) {
  const st = computeState(task, now);
  const items = st.timeline.items;
  if (!items.length) throw new Error('没有可播的话术分块');
  const idx = Math.max(0, Math.min(items.length - 1, Number(targetIndex) || 0));
  const next = clone(task);
  const running = task.status === STATUS.LIVE;
  next.progress = Object.assign({}, next.progress, {
    elapsedMs: items[idx].startMs,
    runningSince: running ? now : 0,
  });
  return {
    task: next,
    events: [{ type: '跳转', text: '切到「' + items[idx].name + '」' }],
  };
}

function next(task, now) {
  const st = computeState(task, now);
  const items = st.timeline.items;
  if (!items.length) throw new Error('没有可播的话术分块');
  const last = items.length - 1;
  if (st.cursor >= last) {
    if (st.timeline.loopFrom >= 0) return seek(task, st.timeline.loopFrom, now);
    return stop(task, now);
  }
  return seek(task, st.cursor + 1, now);
}

function clone(o) {
  return JSON.parse(JSON.stringify(o));
}

/* ------------------------------------------------------------------ */
/* 定时报时                                                            */
/* ------------------------------------------------------------------ */

function isQuiet(minutesOfDay, startMin, endMin) {
  if (startMin === endMin) return false;
  if (startMin < endMin) return minutesOfDay >= startMin && minutesOfDay < endMin;
  return minutesOfDay >= startMin || minutesOfDay < endMin;
}

/** 报时节奏：返回该配置下一个「边界点」的间隔毫秒 */
function tellStepMs(cfg) {
  const style = TELLTIME_STYLES.includes(cfg.style) ? cfg.style : '完整';
  if (style === '仅整点') return 60 * MIN;
  if (style === '每半点') return 30 * MIN;
  const step = Number(cfg.intervalMinutes) > 0 ? Number(cfg.intervalMinutes) : 30;
  return Math.max(1, Math.min(1440, step)) * MIN;
}

/** 距离 t 最近的上一个边界（落在免打扰段返回 null） */
function lastTellTimeAt(cfg, now) {
  if (!cfg || !cfg.enabled) return null;
  const startMin = parseHM(cfg.quietStart, 23 * 60);
  const endMin = parseHM(cfg.quietEnd, 8 * 60);
  const step = tellStepMs(cfg);
  const anchor = Number(cfg.intervalMinutes) > 0 && Number(cfg.anchorAt) ? Number(cfg.anchorAt) : 0;
  const at = anchor + Math.floor((now - anchor) / step) * step;
  const d = new Date(at);
  if (isQuiet(d.getHours() * 60 + d.getMinutes(), startMin, endMin)) return null;
  return at;
}

/** 距离 t 最近的下一个边界（自动跳过免打扰段） */
function nextTellTimeAt(cfg, now) {
  if (!cfg || !cfg.enabled) return null;
  const startMin = parseHM(cfg.quietStart, 23 * 60);
  const endMin = parseHM(cfg.quietEnd, 8 * 60);
  const step = tellStepMs(cfg);
  const anchor = Number(cfg.intervalMinutes) > 0 && Number(cfg.anchorAt) ? Number(cfg.anchorAt) : 0;
  let cand = anchor + Math.ceil((now + 1 - anchor) / step) * step;
  for (let i = 0; i < 48; i++) {
    const d = new Date(cand);
    if (!isQuiet(d.getHours() * 60 + d.getMinutes(), startMin, endMin)) return cand;
    cand += step;
  }
  return null;
}

const CN_NUM = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];

/** 12 小时制的口语读法：13 → 1，0 → 12 */
function hour12(h) {
  const v = h % 12;
  return v === 0 ? 12 : v;
}

/** 分钟的汉语读法：5 → 零五，15 → 十五，35 → 三十五 */
function cnMinute(mi) {
  if (mi === 0) return '整';
  if (mi < 10) return '零' + CN_NUM[mi];
  if (mi === 10) return '十';
  if (mi < 20) return '十' + CN_NUM[mi % 10];
  return CN_NUM[Math.floor(mi / 10)] + '十' + (mi % 10 ? CN_NUM[mi % 10] : '');
}

function renderTemplate(tpl, ctx) {
  return String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (ctx[k] === undefined || ctx[k] === null ? '' : String(ctx[k])));
}

/**
 * 渲染一条报时报文。
 * @param {object} cfg
 * @param {number} now
 * @param {{online?:number, tpl?:string}} opts
 */
function renderTellTime(cfg, now, opts = {}) {
  const d = new Date(now);
  const h = d.getHours();
  const mi = d.getMinutes();
  const style = TELLTIME_STYLES.includes(cfg && cfg.style) ? cfg.style : '完整';
  const tpl = opts.tpl || (cfg && cfg.template) || TELLTIME_TPL[style] || TELLTIME_TPL.完整;
  const online = Number(opts.online) > 0 ? Number(opts.online) : 0;
  const onlineText = cfg && cfg.withOnline === false
    ? '感谢大家还在直播间'
    : (online > 0 ? '当前 ' + online + ' 人在线' : '感谢大家还在直播间');
  return renderTemplate(tpl, {
    period: periodOf(h),
    hour: h >= 13 ? h - 12 : h,   // 与 period 搭配用 12 小时制，避免「下午13点」
    hour12: hour12(h),
    minute: mi,
    minuteCn: cnMinute(mi),
    time: pad2(h) + ':' + pad2(mi),
    date: d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()),
    online: onlineText,
  }).replace(/\s+/g, ' ').trim();
}

/* ------------------------------------------------------------------ */
/* 冷场插话                                                            */
/* ------------------------------------------------------------------ */

/**
 * 是否需要插话。
 * @param {object} cfg {enabled,idleSeconds,maxPerHour,templates}
 * @param {{idleMs:number, countThisHour:number, now:number, seed?:string}} opts
 */
function insertPlan(cfg, opts = {}) {
  if (!cfg || !cfg.enabled) return { due: false, reason: '未开启' };
  const idleNeed = Math.max(15, Number(cfg.idleSeconds) || 90) * 1000;
  const cap = Math.max(1, Number(cfg.maxPerHour) || 15);
  const count = Number(opts.countThisHour) || 0;
  if (count >= cap) return { due: false, reason: '已达每小时上限（' + cap + ' 次）' };
  const idle = Number(opts.idleMs) || 0;
  if (idle < idleNeed) return { due: false, reason: '距上次互动 ' + Math.round(idle / 1000) + ' 秒，未到 ' + idleNeed / 1000 + ' 秒' };
  const pool = (Array.isArray(cfg.templates) && cfg.templates.length ? cfg.templates : INSERT_TPL).filter(Boolean);
  const seed = String(opts.seed || '') + '|' + Math.floor((opts.now || 0) / idleNeed);
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0;
  return { due: true, text: pool[h % pool.length], reason: '冷场 ' + Math.round(idle / 1000) + ' 秒' };
}

/* ------------------------------------------------------------------ */
/* 主播 / 助播轮换                                                      */
/* ------------------------------------------------------------------ */

/**
 * 当前该用谁的声音。
 * 规则：主播负责非循环段，助播负责循环段（副播位）；助播池按 rotateMinutes 轮换。
 * @returns {{role:'主播'|'助播', voiceId:string, rotationIndex:number, nextSwitchInMs:number}}
 */
function voicePlan(task, now) {
  const v = task.voice || {};
  const partners = (v.partners || []).filter(Boolean);
  const st = computeState(task, now);
  const cur = st.current;
  const isLoop = !!(cur && cur.loop);
  const rotateMin = Math.max(1, Math.min(60, Number(v.rotateMinutes) || 15));
  const el = elapsedMs(task, now);
  const rotationIndex = partners.length ? Math.floor(el / (rotateMin * MIN)) % partners.length : 0;
  const role = isLoop && partners.length ? '助播' : '主播';
  const voiceId = role === '助播' ? partners[rotationIndex] : (v.anchor || '');
  const switchIn = rotateMin * MIN - (el % (rotateMin * MIN));
  return { role, voiceId, rotationIndex, nextSwitchInMs: switchIn, isLoop };
}

/* ------------------------------------------------------------------ */
/* 任务默认值                                                          */
/* ------------------------------------------------------------------ */

function defaultTask(patch = {}) {
  return Object.assign({
    name: '',
    seatId: '',
    platform: '抖音',
    liveType: '带货',
    priceMechanism: '',
    cartLink: '',
    groupBuy: { couponNote: '', storeAddress: '', businessHours: '' },
    liveUrl: '',
    roomId: '',
    scriptId: '',
    stream: [],
    status: STATUS.IDLE,
    mode: '全自动',
    language: '中文',
    dialect: '普通话',
    voice: { anchor: '', partners: [], rotateMinutes: 15 },
    tellTime: {
      enabled: true, style: '完整', intervalMinutes: 0, template: '',
      quietStart: '23:00', quietEnd: '08:00', withOnline: true, anchorAt: 0,
    },
    insert: { enabled: true, idleSeconds: 90, maxPerHour: 15, templates: [] },
    progress: { elapsedMs: 0, runningSince: 0, startedAt: 0, pausedAt: 0, lastChatAt: 0, insertCount: 0 },
  }, patch);
}

/** 单次 tick：推进时间轴、判断报时、判断插话（每步都返回新对象） */
function tick(task, now, ctx = {}) {
  const events = [];
  if (task.status !== STATUS.LIVE) return { task, events };
  let cur = task;

  // 1) 时间轴推进：跨段的瞬间记一条播报
  const st = computeState(cur, now);
  if (st.current && Number((cur.progress || {}).lastIndex) !== st.cursor) {
    events.push({ type: '话术', index: st.cursor, name: st.current.name, text: st.current.text, chars: st.current.chars });
    cur = clone(cur);
    cur.progress.lastIndex = st.cursor;
  }

  // 2) 定时报时：取「最近一个已到的边界」，比上次报过的边界新才报
  const lastTell = Number((cur.progress || {}).lastTellAt) || 0;
  const boundary = lastTellTimeAt(cur.tellTime, now);
  if (boundary && boundary > lastTell) {
    const text = renderTellTime(cur.tellTime, now, { online: ctx.online });
    events.push({ type: '报时', name: '定时播报', text });
    cur = clone(cur);
    cur.progress.lastTellAt = boundary;
  }

  // 3) 冷场插话：每小时计数按自然小时归零
  const hourKey = new Date(now).getFullYear() + '-' + (new Date(now).getMonth() + 1) + '-' + new Date(now).getDate() + '-' + new Date(now).getHours();
  if ((cur.progress || {}).insertHour !== hourKey) {
    cur = clone(cur);
    cur.progress.insertCount = 0;
    cur.progress.insertHour = hourKey;
  }
  const lastChatAt = Number((cur.progress || {}).lastChatAt) || Number((cur.progress || {}).startedAt) || now;
  const plan = insertPlan(cur.insert, {
    idleMs: now - lastChatAt,
    countThisHour: Number((cur.progress || {}).insertCount) || 0,
    now, seed: cur.id + '|' + (Number(cur.progress.insertCount) || 0),
  });
  if (plan.due) {
    events.push({ type: '插话', name: plan.reason, text: plan.text });
    cur = clone(cur);
    cur.progress.insertCount = (Number(cur.progress.insertCount) || 0) + 1;
    cur.progress.lastInsertAt = now;
    // 插话本身算一次互动，冷场计时重新开始，否则下一个 tick 会立刻再插一次
    cur.progress.lastChatAt = now;
  }

  return { task: cur, events };
}

/* ------------------------------------------------------------------ */
/* 话术 → 播控分段                                                     */
/* ------------------------------------------------------------------ */

/**
 * 把一段话术拆成播控用的分块。
 * 优先按【小标题】切；没有小标题就按句号切，每 2~3 句一块。
 * 第一块若含「开场/欢迎」标记则标为非循环，其余默认不循环，
 * 由调用方再决定哪几块设为循环（一般取「卖点循环」）。
 * @param {string} content
 * @returns {Array<{key,name,text,minutes,loop}>}
 */
/** 多版本合集只允许明确选中一版；旧调用默认首版，避免把备选稿连续播出。 */
function scriptVersionTexts(content) {
  const text = String(content || '').replace(/\r/g, '').trim();
  if (!text) return [];
  if (!/^【版本\s*1[^】]*】/.test(text)) return [text];
  const chunks = text.split(/\n*─{4,}\n*/).map(x => x.trim()).filter(Boolean);
  return chunks.length > 1 && chunks.every((x, i) => new RegExp('^【版本\\s*' + (i + 1) + '[^】]*】').test(x)) ? chunks : [text];
}

function selectScriptVersion(content, version) {
  const chunks = scriptVersionTexts(content);
  const n = Number(version == null || version === '' ? 1 : version);
  if (!Number.isInteger(n) || n < 1 || n > chunks.length) throw new Error('话术版本不存在，请重新选择');
  return chunks[n - 1];
}

function splitScript(content) {
  let text = String(content || '').replace(/\r/g, '').trim();
  if (!text) return [];
  // 若传入多版本话术合集（含 ────────── 分隔与【版本 1｜...】标题），仅取版本 1 并清理编辑提示，避免播报重复或读出排版符
  if (text.includes('──────────')) {
    text = text.split(/\n*─{4,}\n*/)[0].trim();
  }
  text = text.replace(/^【版本\s*\d+[^】]*】\s*\n?/gm, '').replace(/\n?（可换：[^）\n]+）/g, '').trim();
  if (!text) return [];

  const heads = [...text.matchAll(/【([^】]{1,24})】/g)];
  const blocks = [];
  if (heads.length >= 2) {
    heads.forEach((m, i) => {
      const from = m.index + m[0].length;
      const to = i + 1 < heads.length ? heads[i + 1].index : text.length;
      const cleanName = m[1].replace(/^第\s*\d+\s*段\s*[·|]\s*/, '').trim();
      // 若标题后紧跟着时长标记如 "3-5分\n" 或 "3分钟\n"，顺手剥离不让 TTS 念出
      const body = text.slice(from, to).replace(/^\s*\d+(?:-\d+)?分(?:钟)?\s*(?:\n|$)/, '').trim();
      if (body) blocks.push({ name: cleanName || m[1].trim(), text: body });
    });
  } else {
    const sentences = text.split(/(?<=[。！？；!?;])/).map((s) => s.trim()).filter(Boolean);
    for (let i = 0; i < sentences.length; i += 3) {
      const part = sentences.slice(i, i + 3).join('');
      blocks.push({ name: '第 ' + (Math.floor(i / 3) + 1) + ' 段', text: part });
    }
  }
  return blocks.map((b, i) => {
    const alts = b.text.split(/\s*\|\|\|\s*/).map((s) => s.trim()).filter(Boolean);
    const mainText = alts[0] || b.text;
    const seg = {
      key: 'p' + (i + 1),
      name: b.name,
      text: mainText,
      minutes: 0,
      loop: /循环|卖点|反复|报价|价值/.test(b.name) && i > 0,
    };
    if (alts.length > 1) seg.alts = alts;
    return seg;
  });
}

module.exports = {
  STATUS, TELLTIME_STYLES, TELLTIME_TPL, INSERT_TPL,
  estDurMs, buildTimeline, elapsedMs, computeState,
  start, pause, resume, stop, seek, next,
  nextTellTimeAt, lastTellTimeAt, renderTellTime, insertPlan, voicePlan,
  defaultTask, tick, parseHM, periodOf, hour12, splitScript, scriptVersionTexts, selectScriptVersion,
};
