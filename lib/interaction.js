/**
 * 五类互动语（进场 / 关注 / 点赞 / 评论回复 / 报时）
 * ─────────────────────────────────────────────────────────────
 * 对照帮卖语音 1.7.7 的「欢迎语 / 关注语 / 点赞语 / 评论回复 / 报时」配置。
 * 关键点不是文案，而是 **节流**：真实直播间里进场/点赞是高频事件，
 * 不节流会让助播一直插嘴，比不播还糟。
 *
 * 纯函数，无 IO，可单独回归。
 */
'use strict';

const KINDS = {
  WELCOME: 'welcome',
  FOLLOW: 'follow',
  THUMB: 'thumb',
  REPLY: 'reply',
  CLOCK: 'clock',
};

const KIND_NAMES = {
  welcome: '进场欢迎',
  follow: '关注感谢',
  thumb: '点赞感谢',
  reply: '评论回复',
  clock: '整点报时',
};

/** 默认文案与节流参数（可被租户设置覆盖） */
const DEFAULT_CFG = {
  enabled: true,
  templates: {
    welcome: [
      '欢迎[昵称]来到直播间，先点个关注不迷路～',
      '[昵称]来了呀，刚进来的朋友先看看左上角福利',
      '欢迎[昵称]，有想问的直接打在公屏上',
    ],
    follow: [
      '谢谢[昵称]的关注，一会儿讲到重点我提醒你',
      '感谢[昵称]点关注，咱们接着往下说',
    ],
    thumb: [
      '谢谢[昵称]的点赞，咱们继续',
      '感谢[昵称]点赞，点个赞我讲得更有劲儿',
    ],
    reply: ['[昵称]这个问题问得好，'],
    clock: ['现在是[时间]，感谢大家还在直播间。'],
  },
  /** 同一类事件两次触发的最小间隔（ms） */
  minIntervalMs: { welcome: 8000, follow: 5000, thumb: 20000, reply: 2000, clock: 0 },
  /** 每分钟最多触发几次 */
  maxPerMinute: { welcome: 6, follow: 10, thumb: 3, reply: 20, clock: 2 },
  /** 昵称最长显示几个字 */
  nickMaxLen: 12,
};

/** 昵称清洗：只保留可显示字符，避免把控制字符/HTML 带进播报文案 */
function normalizeNick(raw, maxLen) {
  const n = Number(maxLen) || 12;
  let s = String(raw == null ? '' : raw)
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>"'`]/g, '')
    .trim();
  if (!s) s = '这位朋友';
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/** 确定性选词：同一 seed 永远选同一句，便于复盘与测试 */
function pickTemplate(list, seed) {
  const arr = Array.isArray(list) && list.length ? list : [''];
  const n = Math.abs(Math.floor(Number(seed) || 0));
  return String(arr[n % arr.length]);
}

/** 节流状态初始化：times 用滑动窗口记录最近 60 秒的触发时刻 */
function initState(cfg) {
  return {
    lastAt: {},       // kind -> 上次触发时间
    times: {},        // kind -> 最近 60 秒内的触发时刻数组
    fired: 0,         // 累计触发次数（作 seed）
  };
}

/**
 * 判断某类互动现在该不该播。
 * @returns {{fire:boolean, reason:string, state:object}}
 */
function shouldFire(state, kind, now, cfg) {
  const c = Object.assign({}, DEFAULT_CFG, cfg || {});
  const s = state || initState(cfg);
  const t = Number(now) || 0;
  const next = {
    lastAt: Object.assign({}, s.lastAt),
    times: Object.assign({}, s.times),
    fired: s.fired,
  };
  if (!c.enabled) return { fire: false, reason: '互动语已关闭', state: next };
  if (!KIND_NAMES[kind]) return { fire: false, reason: '未知互动类型：' + kind, state: next };

  // 「每分钟最多 N 次」按滑动 60 秒窗口算，不能用固定整点分桶：
  // 固定分桶会让 12:00:59 和 12:01:01 两次都算进各自窗口，一秒连播两次。
  const recent = (Array.isArray(next.times[kind]) ? next.times[kind] : [])
    .map(Number).filter(x => Number.isFinite(x) && t - x < 60000 && t - x >= 0);

  const minGap = Number(c.minIntervalMs && c.minIntervalMs[kind]) || 0;
  const cap = Number(c.maxPerMinute && c.maxPerMinute[kind]) || 0;
  const last = Number(next.lastAt[kind]) || 0;
  if (minGap && last && t - last < minGap) {
    return { fire: false, reason: '距上次' + KIND_NAMES[kind] + '不足 ' + Math.round(minGap / 1000) + 's', state: next };
  }
  if (cap && recent.length >= cap) {
    return { fire: false, reason: KIND_NAMES[kind] + '已达每分钟上限 ' + cap + ' 次', state: next };
  }
  recent.push(t);
  next.times[kind] = recent;
  next.lastAt[kind] = t;
  next.fired = (Number(next.fired) || 0) + 1;
  return { fire: true, reason: KIND_NAMES[kind] + '触发', state: next };
}

/** 渲染占位符：[昵称] [时间] [在线] [平台] */
function render(tpl, ctx) {
  const o = ctx || {};
  return String(tpl || '')
    .replace(/\[昵称\]/g, normalizeNick(o.nickname, o.nickMaxLen))
    .replace(/\[时间\]/g, String(o.time || ''))
    .replace(/\[在线\]/g, String(o.online == null ? '' : o.online))
    .replace(/\[平台\]/g, String(o.platform || ''));
}

/**
 * 一次事件 → 一条可插播的互动语。
 * @param {object} p { state, kind, now, cfg, ctx }
 * @returns {{item:object|null, reason:string, state:object}}
 */
function makeInteraction(p) {
  const q = p || {};
  const cfg = Object.assign({}, DEFAULT_CFG, q.cfg || {});
  const r = shouldFire(q.state, q.kind, q.now, cfg);
  if (!r.fire) return { item: null, reason: r.reason, state: r.state };
  const tpl = pickTemplate(cfg.templates[q.kind], r.state.fired);
  const text = render(tpl, Object.assign({ nickMaxLen: cfg.nickMaxLen }, q.ctx || {}));
  return {
    item: {
      kind: q.kind,
      text,
      priority: q.kind === KINDS.CLOCK ? 90 : (q.kind === KINDS.REPLY ? 70 : 50),
      source: '互动语',
    },
    reason: r.reason,
    state: r.state,
  };
}

/** 批量处理一串事件（供回放/测试） */
function processEvents(events, state, cfg) {
  let s = state || initState(cfg);
  const fired = [], skipped = [];
  for (const e of (events || [])) {
    const r = makeInteraction({ state: s, kind: e.kind, now: e.now, cfg, ctx: e.ctx });
    s = r.state;
    (r.item ? fired : skipped).push(r.item || { kind: e.kind, reason: r.reason });
  }
  return { state: s, fired, skipped };
}

function describe() {
  return {
    kinds: KINDS,
    kindNames: KIND_NAMES,
    placeholders: ['[昵称]', '[时间]', '[在线]', '[平台]'],
    defaults: DEFAULT_CFG,
    notes: [
      '节流按「同类最小间隔 + 每分钟上限」双重限制',
      '选词用累计触发次数作 seed，同一场直播可复现',
      '昵称会剥离控制字符与引号，防脏数据进播报文案',
    ],
  };
}

module.exports = {
  KINDS, KIND_NAMES, DEFAULT_CFG,
  normalizeNick, pickTemplate, initState, shouldFire, render,
  makeInteraction, processEvents, describe,
};
