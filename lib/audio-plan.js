/**
 * 音频编排引擎（纯函数，无 IO）
 * ─────────────────────────────────────────────────────────────
 * 解决的问题：**同一段话术播 6 小时，怎么听都不像复读机。**
 *
 * 对标同行（帮卖语音 1.7.7）的八种播报模式，并且把它的隐藏参数显式化：
 *   - 主辅双音频按比例轮转（zhu_baifenbi，默认 30%）
 *   - 每条音频在语速区间内随机取值
 *   - 每条音频播完在停顿区间内随机停顿
 *   - 碎音频按设定秒数切分（6 小时真人口播 → 几百条短音频）
 *   - 二创模式带过滤词，命中就跳过该条
 *
 * 设计约束：
 *   1. 不碰网络、不碰数据库，传入 now 与 rnd，方便测试；
 *   2. state 是不可变的：返回 { state, action, item }，调用方替换引用；
 *   3. 没有音频也能跑：AI 稿模式不需要任何上传素材。
 */

/* ------------------------------------------------------------------ */
/* 模式定义（value 与同行一致，便于对照）                                */
/* ------------------------------------------------------------------ */

const MODES = {
  free: {
    value: '0', name: '全自由模式',
    desc: 'AI 自主根据商品信息与弹幕自由发挥讲解',
    needScript: false, needGoods: true, maxChars: 990000,
    playScript: true, aiReply: true,
  },
  semi: {
    value: '1', name: '半自由模式',
    desc: '按参考话术逐句改写，遇提问自动插入 AI 回复',
    needScript: true, needGoods: false, maxChars: 5000,
    playScript: true, aiReply: true,
  },
  off: {
    value: '2', name: '关闭模式',
    desc: '不改写文案，仅挨句读取，支持读取变量词',
    needScript: true, needGoods: false, maxChars: 30000,
    playScript: true, aiReply: false,
  },
  assistant: {
    value: '3', name: '助播模式',
    desc: '主播负责讲解，AI 负责欢迎、报时和互动回复',
    needScript: false, needGoods: true, maxChars: 0,
    playScript: false, aiReply: true,
  },
  fragment: {
    value: '4', name: '碎片化音频模式',
    desc: 'AI 话术与上传的主、辅音频按比例循环插播',
    needScript: true, needGoods: false, maxChars: 50000,
    playScript: true, aiReply: true, needAudio: true,
  },
  humanized: {
    value: '5', name: '全拟人模式',
    desc: '模拟真人语气、停顿与口癖，表达更自然',
    needScript: true, needGoods: false, maxChars: 50000,
    playScript: true, aiReply: true,
  },
  chatty: {
    value: '6', name: '唠星人模式',
    desc: '不再播报文案，频繁与观众互动',
    needScript: false, needGoods: false, maxChars: 0,
    playScript: false, aiReply: true, chatty: true,
  },
  remix: {
    value: '7', name: '碎音频二创模式',
    desc: '将历史音频片段切分后二次组合播放',
    needScript: false, needGoods: false, maxChars: 0,
    playScript: false, aiReply: true, needAudio: true,
  },
};

const MODE_BY_VALUE = Object.fromEntries(Object.entries(MODES).map(([k, v]) => [v.value, k]));

/** 输入 '4' / 'fragment' / '碎片化音频模式' 都能识别 */
function normalizeMode(v) {
  const s = String(v == null ? '' : v).trim();
  if (MODES[s]) return s;
  if (MODE_BY_VALUE[s]) return MODE_BY_VALUE[s];
  for (const [k, m] of Object.entries(MODES)) if (m.name === s) return k;
  return 'off';
}

/* ------------------------------------------------------------------ */
/* 默认参数                                                            */
/* ------------------------------------------------------------------ */

const DEFAULTS = {
  /** 主音频占比（%）：主音频播放时辅音频静音，交替可降重 */
  hostRatio: 30,
  /** 随机语速区间 */
  speedRange: [0.94, 1.08],
  /** 随机停顿区间（秒） */
  pauseRange: [0.8, 2.4],
  /** 主音频插播间隔（秒） */
  hostGapSec: 45,
  /** 辅音频插播间隔（秒） */
  auxGapSec: 25,
  /** AI 稿连续播放条数（之后考虑插一段碎音频） */
  scriptBurst: 2,
  /** 碎音频单条时长（秒），同行建议 6 小时素材切 20–60 秒 */
  chunkSec: 30,
  /** 音频 URL 5 分钟内失败几次就强制换签名 */
  failThreshold: 10,
  failWindowMs: 5 * 60 * 1000,
  /** 命中这些词就跳过该条碎音频 */
  skipWords: [],
};

function clamp(n, lo, hi) { return Math.min(hi, Math.max(lo, n)); }

function pickRange(range, rnd) {
  const a = Array.isArray(range) ? range : DEFAULTS.speedRange;
  const lo = Number(a[0]);
  const hi = Number(a[1]);
  const l = Number.isFinite(lo) ? lo : 0;
  const h = Number.isFinite(hi) && hi >= l ? hi : l;
  const r = typeof rnd === 'function' ? rnd() : Math.random();
  return l + (h - l) * clamp(r, 0, 0.999999);
}

function pickOne(arr, rnd) {
  if (!Array.isArray(arr) || !arr.length) return null;
  const r = typeof rnd === 'function' ? rnd() : Math.random();
  return arr[Math.floor(clamp(r, 0, 0.999999) * arr.length)];
}

/* ------------------------------------------------------------------ */
/* 碎音频切分                                                          */
/* ------------------------------------------------------------------ */

/**
 * 把一段长音频（例如 6 小时真人口播）切成短音频计划。
 * 刻意做 ±20% 的长度抖动：等长切片听起来会有节奏感，容易被判重。
 *
 * @param {number} totalMs 总时长
 * @param {number} chunkSec 目标单条秒数
 * @param {function} [rnd]
 * @returns {Array<{index:number,startMs:number,endMs:number,durMs:number}>}
 */
function chunkPlan(totalMs, chunkSec, rnd) {
  const total = Math.max(0, Math.round(Number(totalMs) || 0));
  const target = Math.max(5, Math.round(Number(chunkSec) || DEFAULTS.chunkSec)) * 1000;
  if (!total || !target) return [];
  const out = [];
  let cursor = 0;
  let i = 0;
  while (cursor < total - 1000) {
    const jitter = 0.8 + pickRange([0, 0.4], rnd);
    const dur = Math.min(total - cursor, Math.round(target * jitter));
    if (dur < 2000) break;
    out.push({ index: i++, startMs: cursor, endMs: cursor + dur, durMs: dur });
    cursor += dur;
    if (out.length >= 5000) break; // 护栏：避免异常输入撑爆
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 素材与脚本                                                          */
/* ------------------------------------------------------------------ */

/** 判断一条碎音频是否该跳过（过滤词命中 / 空地址 / 无效时长） */
function shouldSkipAudio(audio, cfg) {
  if (!audio) return true;
  if (!audio.url) return true;
  const dur = Number(audio.durMs || audio.duration || 0);
  if (dur > 0 && dur < 1500) return true; // 太短的碎片没意义
  const words = (cfg && cfg.skipWords) || [];
  const text = String(audio.text || '');
  for (const w of words) {
    const k = String(w || '').trim();
    if (k && text.includes(k)) return true;
  }
  return false;
}

function usable(list, cfg) {
  return (Array.isArray(list) ? list : []).filter((a) => !shouldSkipAudio(a, cfg));
}

/**
 * 从素材池取下一条。
 * 素材多于一条时，避免和上一条取到同一个 id —— 连续播同一段是"复读机感"的主要来源。
 * 池里只有一条时不做处理（没有别的可选，重复是必然的）。
 */
function nextFrom(list, idx, avoidId) {
  if (!list.length) return { item: null, index: 0 };
  const n = list.length;
  let i = ((Number(idx) || 0) % n + n) % n;
  if (n > 1 && avoidId && list[i] && String(list[i].id || '') === String(avoidId)) {
    i = (i + 1) % n;
  }
  return { item: list[i], index: (i + 1) % n };
}

/* ------------------------------------------------------------------ */
/* 初始状态                                                            */
/* ------------------------------------------------------------------ */

/**
 * 用任务配置生成编排状态。
 * @param {object} cfg
 * @param {string} [cfg.mode]        模式（0–7 或 key）
 * @param {Array}  [cfg.scripts]     AI 稿段落 [{text,durMs}]
 * @param {Array}  [cfg.hostAudios]  主碎音频 [{id,url,durMs,text}]
 * @param {Array}  [cfg.auxAudios]   辅碎音频
 * @param {Array}  [cfg.remixAudios] 二创音频
 */
function initState(cfg) {
  const c = Object.assign({}, DEFAULTS, cfg || {});
  const mode = normalizeMode(c.mode);
  // 注意：这里不能用 `Number(x) || default` —— 显式传 0 是合法值
  // （hostRatio=0 表示不播主音频、hostGapSec=0 表示不设间隔），会被 || 吃掉变成默认值。
  const numOr = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) && String(v) !== '' ? n : d;
  };
  return {
    mode,
    hostRatio: clamp(numOr(c.hostRatio, DEFAULTS.hostRatio), 0, 100),
    speedRange: Array.isArray(c.speedRange) ? c.speedRange : DEFAULTS.speedRange,
    pauseRange: Array.isArray(c.pauseRange) ? c.pauseRange : DEFAULTS.pauseRange,
    hostGapMs: Math.max(0, numOr(c.hostGapSec, DEFAULTS.hostGapSec)) * 1000,
    auxGapMs: Math.max(0, numOr(c.auxGapSec, DEFAULTS.auxGapSec)) * 1000,
    scriptBurst: Math.max(1, Math.round(numOr(c.scriptBurst, DEFAULTS.scriptBurst))),
    skipWords: Array.isArray(c.skipWords) ? c.skipWords : [],
    scripts: Array.isArray(c.scripts) ? c.scripts : [],
    hostAudios: Array.isArray(c.hostAudios) ? c.hostAudios : [],
    auxAudios: Array.isArray(c.auxAudios) ? c.auxAudios : [],
    remixAudios: Array.isArray(c.remixAudios) ? c.remixAudios : [],
    forced: Array.isArray(c.forced) ? c.forced.slice() : [],
    cursor: { script: 0, host: 0, aux: 0, remix: 0 },
    lastAltByKey: {},
    burstCount: 0,
    lastPlayAt: 0,
    lastHostAt: 0,
    lastAuxAt: 0,
    lastItemId: '',
    playedCount: 0,
    failTimes: [],
    forceRefreshUntil: 0,
  };
}

/* ------------------------------------------------------------------ */
/* 失败自愈（同行踩过的坑：OSS 签名 URL 过期）                          */
/* ------------------------------------------------------------------ */

/**
 * 记一次下载/播放失败。窗口内失败累计到阈值 → 之后一段时间强制先换签名。
 * @returns {{state:object, forceRefresh:boolean, tripped:boolean}}
 */
function recordFailure(state, now) {
  const s = Object.assign({}, state);
  const win = DEFAULTS.failWindowMs;
  const times = (state.failTimes || []).filter((t) => now - t < win);
  times.push(now);
  s.failTimes = times;
  const threshold = DEFAULTS.failThreshold;
  if (times.length >= threshold) {
    s.failTimes = [];
    s.forceRefreshUntil = now + win;
    return { state: s, forceRefresh: true, tripped: true };
  }
  return { state: s, forceRefresh: now < (state.forceRefreshUntil || 0), tripped: false };
}

function forceRefreshActive(state, now) {
  return now < Number(state.forceRefreshUntil || 0);
}

/* ------------------------------------------------------------------ */
/* 核心：下一步播什么                                                  */
/* ------------------------------------------------------------------ */

/**
 * @param {object} state initState 的产物
 * @param {number} now   当前毫秒时间戳
 * @param {object} [opts] { rnd }
 * @returns {{state:object, action:string, item:object|null, speed:number,
 *            pauseMs:number, reason:string}}
 *   action: forced | script | host | aux | remix | idle
 */
function planNext(state, now, opts) {
  const o = opts || {};
  const rnd = o.rnd || Math.random;
  const s = Object.assign({}, state);
  const mode = MODES[state.mode] || MODES.off;
  const speed = Number(pickRange(state.speedRange, rnd).toFixed(3));
  const pauseMs = Math.round(pickRange(state.pauseRange, rnd) * 1000);
  const mk = (action, item, reason, extra) => {
    // 统一在这里记住本轮播了哪条，供下一轮 nextFrom 做防连续重复
    s.lastItemId = item && item.id ? String(item.id) : '';
    return Object.assign({ state: s, action, item: item || null, speed, pauseMs, reason }, extra || {});
  };

  // 1) 强制插播优先：插话 / 报时 / 互动语
  if (state.forced && state.forced.length) {
    const q = state.forced.slice();
    const item = q.shift();
    s.forced = q;
    s.lastPlayAt = now;
    s.playedCount = (s.playedCount || 0) + 1;
    return mk('forced', item, '优先级插播：' + (item.kind || '即时'));
  }

  const elapsedSincePlay = now - (state.lastPlayAt || 0);

  // 2) 助播 / 唠星人：不播稿，只在有互动时说话
  if (!mode.playScript) {
    if (mode.needAudio) {
      const pool = usable(state.remixAudios, state);
      if (pool.length) {
        const { item, index } = nextFrom(pool, state.cursor.remix, state.lastItemId);
        s.cursor = Object.assign({}, s.cursor, { remix: index });
        s.lastPlayAt = now;
        s.playedCount = (s.playedCount || 0) + 1;
        return mk('remix', item, '二创碎音频轮播');
      }
    }
    return mk('idle', null, mode.name + '：没有可播内容，等待互动');
  }

  // 3) 碎片化模式：按主音频占比在「AI 稿」与「主/辅音频」之间轮转
  if (state.mode === 'fragment') {
    const hostPool = usable(state.hostAudios, state);
    const auxPool = usable(state.auxAudios, state);
    if (!hostPool.length && !auxPool.length) {
      // 没上传素材就退化成纯 AI 稿，不卡住直播
      return planScript();
    }
    const wantHost = pickRange([0, 100], rnd) < state.hostRatio;
    const primary = wantHost ? hostPool : auxPool;
    const gap = wantHost ? state.hostGapMs : state.auxGapMs;
    const lastAt = wantHost ? (state.lastHostAt || 0) : (state.lastAuxAt || 0);

    if (primary.length && (now - lastAt >= gap || elapsedSincePlay >= gap)) {
      const key = wantHost ? 'host' : 'aux';
      const { item, index } = nextFrom(primary, state.cursor[key], state.lastItemId);
      s.cursor = Object.assign({}, s.cursor, { [key]: index });
      s.lastPlayAt = now;
      if (wantHost) s.lastHostAt = now; else s.lastAuxAt = now;
      s.burstCount = 0;
      s.playedCount = (s.playedCount || 0) + 1;
      return mk(key, item, wantHost ? '主碎音频（辅静音）' : '辅碎音频');
    }
    return planScript();
  }

  // 4) 其它模式：AI 稿为主，连续播 scriptBurst 条后插一段碎音频（若有）
  // 支持「按段顺序轮播 + 段内变体池随机抽取」：每段可带 alts:string[]，避免连续两轮读同一句
  function planScript() {
    const list = usable(state.scripts.map((x) => Object.assign({ url: 'script://' }, x)), state);
    if (!list.length) return mk('idle', null, '没有可用话术');
    const { item, index } = nextFrom(list, state.cursor.script, state.lastItemId);
    s.cursor = Object.assign({}, s.cursor, { script: index });
    let pickedItem = item;
    if (item && Array.isArray(item.alts) && item.alts.length > 1) {
      const pool = item.alts.map((t) => String(t || '').trim()).filter(Boolean);
      if (pool.length > 1) {
        const prevMap = Object.assign({}, state.lastAltByKey || {});
        const key = String(item.key || item.id || index);
        const prevText = prevMap[key] || '';
        const candidates = pool.filter((t) => t !== prevText);
        const choices = candidates.length ? candidates : pool;
        const chosen = choices[Math.floor(rnd() * choices.length) % choices.length];
        prevMap[key] = chosen;
        s.lastAltByKey = prevMap;
        pickedItem = Object.assign({}, item, { text: chosen });
      }
    }
    s.lastPlayAt = now;
    s.burstCount = (state.burstCount || 0) + 1;
    s.playedCount = (s.playedCount || 0) + 1;
    return mk('script', pickedItem, 'AI 话术第 ' + (index + 1) + ' 段');
  }

  if (state.mode === 'off' || state.mode === 'semi' || state.mode === 'free' || state.mode === 'humanized') {
    const auxPool = usable(state.auxAudios, state);
    const burstDone = (state.burstCount || 0) >= state.scriptBurst;
    if (auxPool.length && burstDone && now - (state.lastAuxAt || 0) >= state.auxGapMs) {
      const { item, index } = nextFrom(auxPool, state.cursor.aux, state.lastItemId);
      s.cursor = Object.assign({}, s.cursor, { aux: index });
      s.lastPlayAt = now;
      s.lastAuxAt = now;
      s.burstCount = 0;
      s.playedCount = (s.playedCount || 0) + 1;
      return mk('aux', item, '话术间隙插入辅音频');
    }
    return planScript();
  }

  return planScript();
}

/**
 * 把一条「强制插播」放进队列。
 * 默认按到达顺序播（FIFO）——报时、欢迎语、关注语混在一起时先到先播才自然；
 * 只有需要「立刻顶掉当前队列」的即时插话才传 front=true 插到队首。
 */
function pushForced(state, item, front) {
  const q = Array.isArray(state.forced) ? state.forced.slice() : [];
  if (front === true) q.unshift(item); else q.push(item);
  return Object.assign({}, state, { forced: q });
}

/** 追加 AI 稿（改写结果回来时用） */
function appendScripts(state, scripts, front) {
  const list = (Array.isArray(scripts) ? scripts : []).slice();
  const cur = Array.isArray(state.scripts) ? state.scripts : [];
  return Object.assign({}, state, { scripts: front ? list.concat(cur) : cur.concat(list) });
}

/** 追加碎音频素材 */
function appendAudios(state, kind, audios) {
  const key = kind === 'host' ? 'hostAudios' : kind === 'remix' ? 'remixAudios' : 'auxAudios';
  const cur = Array.isArray(state[key]) ? state[key] : [];
  return Object.assign({}, state, { [key]: cur.concat((Array.isArray(audios) ? audios : []).slice()) });
}

/** 开播前自检：模式要求的东西有没有 */
function validate(state, extra) {
  const mode = MODES[state.mode] || MODES.off;
  const e = extra || {};
  const problems = [];
  if (mode.needScript && !usable(state.scripts.map((x) => Object.assign({ url: 'script://' }, x)), state).length) {
    problems.push(mode.name + '需要参考话术');
  }
  if (mode.needAudio && state.mode === 'fragment') {
    if (!usable(state.hostAudios, state).length) problems.push('碎片化模式需要选择「碎音频-主」');
  }
  if (mode.needAudio && state.mode === 'remix') {
    if (!usable(state.remixAudios, state).length) problems.push('二创模式需要选择二创碎音频');
  }
  if (mode.needGoods && !String(e.goods || '').trim()) {
    problems.push(mode.name + '需要填写商品描述');
  }
  return { ok: problems.length === 0, problems: problems, mode: mode.name };
}

/** 面板要显示的参数快照 */
function summary(state) {
  const mode = MODES[state.mode] || MODES.off;
  const pool = (l) => usable(l, state).length;
  return {
    mode: state.mode,
    modeName: mode.name,
    modeValue: mode.value,
    hostRatio: state.hostRatio,
    speedRange: state.speedRange,
    pauseRange: state.pauseRange,
    counts: {
      scripts: pool(state.scripts.map((x) => Object.assign({ url: 'script://' }, x))),
      host: pool(state.hostAudios),
      aux: pool(state.auxAudios),
      remix: pool(state.remixAudios),
      forced: (state.forced || []).length,
    },
    playedCount: state.playedCount || 0,
    forceRefresh: !!state.forceRefreshUntil,
  };
}

module.exports = {
  MODES,
  DEFAULTS,
  normalizeMode,
  chunkPlan,
  shouldSkipAudio,
  initState,
  planNext,
  pushForced,
  appendScripts,
  appendAudios,
  recordFailure,
  forceRefreshActive,
  validate,
  summary,
};
