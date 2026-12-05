'use strict';
/**
 * 智讯云播 · 登录与口令策略（纯函数，零 IO，可单独测试）
 * ------------------------------------------------------------
 * 为什么单独抽一个模块：
 *   口令强度、失败锁定、会话有效期这三件事到处都要用（登录、改密、
 *   平台重置密码、注册、平台超管建租户），散在 server.js 里必然漂移。
 *   抽出来以后所有入口调用同一个判断，测试也能脱离 HTTP 跑。
 *
 * 设计取向（重要）：
 *   - 只做「挡住明显找死」的规则，不追求 NIST 级别的复杂度评分。
 *     真正的风险是 admin/123456、域名+123、公司名+888 这类，
 *     而不是「密码里没有特殊符号」。
 *   - 命中弱口令一律返回可读的中文原因，前端能直接显示给用户。
 *   - 不记录、不落盘明文口令；本模块只做判断，不做存储。
 */

/** 默认策略：集中一处，改这里就全站生效 */
const POLICY = {
  minLength: 6,           // 租户侧账号（企业管理员 / 普通用户）：好记优先，允许纯数字
  adminMinLength: 12,     // 平台管理员（平台超管 / 超级管理员）：管钱管 Key，不降
  maxLength: 64,
  minClasses: 1,          // 租户侧不要求字符类别（1 = 任意非空即过类别关）
  adminMinClasses: 3,     // 平台管理员：大写 / 小写 / 数字 / 符号，至少占三类
  accountFailLimit: 8,    // 同账号连续失败次数
  accountLockMs: 15 * 60 * 1000,
  ipFailLimit: 10,        // 同 IP 失败次数（窗口内）
  ipWindowMs: 5 * 60 * 1000,
  sessionIdleMs: 30 * 86400000,   // 闲置多久失效（滑动）
  sessionMaxMs: 180 * 86400000,   // 绝对有效期（从签发算起，不可滑动续命）
  passwordMaxAgeDays: 180,        // 超过这个天数提示更换
  forbidPasswordReuse: true       // 改密时不许与旧口令相同
};

/** 管理员角色：口令要求更高 */
const ADMIN_ROLES = ['平台超管', '超级管理员', '企业管理员'];
const isAdminRole = (role) => ADMIN_ROLES.includes(String(role || ''));

/**
 * 平台管理员角色：口令策略最严（12 位 + 三类字符），管钱管 Key 不能降。
 * 企业管理员是租户自己的管理员，属租户侧，走 6 位普通策略。
 */
const PLATFORM_ADMIN_ROLES = ['平台超管', '超级管理员'];
const isPlatformAdminRole = (role) => PLATFORM_ADMIN_ROLES.includes(String(role || ''));

/**
 * 常见弱口令 + 本项目历史默认值。
 * 归一化后比对（去符号、转小写），所以 "Admin@123" 会命中 "admin123"。
 */
const COMMON_WEAK = new Set([
  '123456', '1234567', '12345678', '123456789', '1234567890',
  '111111', '1111111', '11111111', '000000', '00000000',
  '888888', '88888888', '666666', '66666666', '999999',
  '123456', '5201314', '147258369', '741852963',
  'password', 'password1', 'password123', 'passw0rd', 'p@ssw0rd',
  'admin', 'admin123', 'admin888', 'administrator', 'root', 'root123',
  'qwerty', 'qwerty123', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1qaz2wsx', '1q2w3e4r',
  'abc123', 'abcd1234', 'a123456', 'aa123456', 'woaini1314', 'woaini520',
  'iloveyou', 'letmein', 'welcome', 'monkey', 'dragon', 'sunshine',
  'test123', 'test1234', 'demo123', 'guest123', 'changeme',
  'omnigrowth', 'xiaomotui', 'zhibo123', 'live123',
  'zhang123', 'wang123', 'li123456', 'chen123456'
]);

/** 键盘上相邻键行的连续串，密码里出现 4 连即视为可猜 */
const KEYBOARD_ROWS = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm', '1234567890', '!@#$%^&*()'];

const norm = (s) => String(s == null ? '' : s).toLowerCase().normalize('NFKC');

/** 只留字母数字，用于和弱口令表做「原样」比对 */
const normKey = (s) => norm(s).replace(/[^a-z0-9]/g, '');

/**
 * 形近字还原：撞库字典就是这么做的。
 * 两个形态都要看，否则会误伤纯数字密码（123456 的 leet 形态是 l2easg）。
 */
const LEET = { '@': 'a', '4': 'a', '8': 'b', '3': 'e', '6': 'g', '0': 'o', '5': 's', '$': 's' };
const leetKey = (s) => norm(s)
  .replace(/[@4$80356]/g, (c) => LEET[c] || c)
  .replace(/[^a-z0-9]/g, '');

/** 弱口令表的形近字形态（P@ssw0rd 归一后等于 password） */
const COMMON_LEET = new Set(Array.from(COMMON_WEAK, (w) => leetKey(w)));

/** 口令包含几类字符（大写/小写/数字/符号） */
function classCount(pwd) {
  const s = String(pwd || '');
  let n = 0;
  if (/[a-z]/.test(s)) n++;
  if (/[A-Z]/.test(s)) n++;
  if (/[0-9]/.test(s)) n++;
  if (/[^A-Za-z0-9]/.test(s)) n++;
  return n;
}

/** 连续递增/递减 ≥4 位，如 abcd / 4321 / xyz1 里的 abc */
function hasRun(pwd) {
  const s = norm(pwd);
  let run = 1;
  for (let i = 1; i < s.length; i++) {
    const d = s.charCodeAt(i) - s.charCodeAt(i - 1);
    if (d === 1 || d === -1) {
      run++;
      if (run >= 4) return true;
    } else run = 1;
  }
  return false;
}

/** 包含键盘行里的 4 连（qwer / asdf / 1234） */
function hasKeyboardRun(pwd) {
  const s = norm(pwd);
  for (const row of KEYBOARD_ROWS) {
    for (let i = 0; i + 4 <= row.length; i++) {
      if (s.includes(row.slice(i, i + 4))) return true;
    }
    const rev = row.split('').reverse().join('');
    for (let i = 0; i + 4 <= rev.length; i++) {
      if (s.includes(rev.slice(i, i + 4))) return true;
    }
  }
  return false;
}

/** 同字符 4 连（aaaa）或明显重复片段（abcabcabc） */
function hasRepeat(pwd) {
  const s = norm(pwd);
  if (/(.)\1{3,}/.test(s)) return true;
  // 反复出现同一片段：取前 1~8 位作单元，连续出现 3 次即判重
  for (let w = 1; w <= 8 && w < s.length; w++) {
    const unit = s.slice(0, w);
    if (unit && s.includes(unit.repeat(3))) return true;
  }
  return false;
}

/**
 * 口令强度分析。
 * @param {string} pwd
 * @param {{username?:string, role?:string, oldPassword?:string, minLength?:number, policy?:object}} opts
 * @returns {{ok:boolean, level:'weak'|'medium'|'strong', score:number, problems:Array<{code:string,msg:string}>, minLength:number}}
 */
function analyzePassword(pwd, opts = {}) {
  const policy = Object.assign({}, POLICY, opts.policy || {});
  const raw = String(pwd == null ? '' : pwd);
  const admin = isPlatformAdminRole(opts.role);
  const minLength = Number(opts.minLength) || (admin ? policy.adminMinLength : policy.minLength);
  const problems = [];
  const add = (code, msg) => problems.push({ code, msg });

  if (!raw) add('empty', '请填写密码');
  else {
    if (raw.length < minLength) add('tooShort', '密码至少 ' + minLength + ' 位' + (admin ? '（平台管理员账号要求更高）' : '，可用数字'));
    if (raw.length > policy.maxLength) add('tooLong', '密码不能超过 ' + policy.maxLength + ' 位');
    const needClasses = admin ? policy.adminMinClasses : policy.minClasses;
    if (classCount(raw) < needClasses) add('tooFewClasses', '密码需包含大写字母、小写字母、数字、符号中的至少 ' + needClasses + ' 类');

    const key = normKey(raw);
    const leet = leetKey(raw);
    if (COMMON_WEAK.has(key) || COMMON_LEET.has(leet)) {
      add('common', '这是常见弱口令，容易被撞库猜到，请换一个');
    }
    // 弱口令表的「前缀 + 几位数字」变体：admin2024、password888、p@ssw0rd99
    for (const w of COMMON_WEAK) {
      if (w.length < 6) continue;
      const lw = leetKey(w);
      const hit = (leet.length <= lw.length + 4 && leet.startsWith(lw) && leet !== lw)
        || (key.length <= w.length + 4 && key.startsWith(w) && key !== w);
      if (hit) {
        add('commonVariant', '「' + w + '+数字」这类组合在撞库字典里很常见，请换一个');
        break;
      }
    }
    if (hasKeyboardRun(raw)) add('keyboard', '密码里含有键盘连续键（如 qwer、1234），容易被猜');
    if (hasRun(raw)) add('sequence', '密码里含有连续字母或数字（如 abcd、4321），容易被猜');
    if (hasRepeat(raw)) add('repeat', '密码是重复字符或重复片段（如 aaaa、abcabc），容易被猜');

    const uname = normKey(opts.username);
    if (uname.length >= 4 && key.includes(uname)) add('containsUsername', '密码不能包含登录账号');
    if (uname.length >= 4 && key === uname) add('equalsUsername', '密码不能与登录账号相同');

    // 公司/品牌名（含拼音）也常被拿来做密码
    const brand = normKey(opts.brand);
    if (brand.length >= 4 && key.includes(brand)) add('containsBrand', '密码不能包含企业或品牌名称');

    if (policy.forbidPasswordReuse && opts.oldPassword && raw === String(opts.oldPassword)) {
      add('sameAsOld', '新密码不能与当前密码相同');
    }
  }

  // 评分只用于展示（0-100），真正的准入看 problems
  let score = 0;
  if (raw.length >= minLength) score += 30;
  if (raw.length >= minLength + 4) score += 15;
  score += classCount(raw) * 10;
  if (raw.length >= 16) score += 10;
  score -= problems.length * 12;
  score = Math.max(0, Math.min(100, score));

  const level = problems.length ? 'weak' : (score >= 70 ? 'strong' : 'medium');
  return { ok: problems.length === 0, level, score, problems, minLength, admin };
}

/** 便捷判断：只要布尔 */
const isStrong = (pwd, opts) => analyzePassword(pwd, opts).ok;

/** 把 problems 拼成一句话，接口直接回给前端 */
function explain(result) {
  if (!result || !result.problems || !result.problems.length) return '';
  return result.problems.map(p => p.msg).join('；');
}

/* ------------------------------------------------------------------ */
/* 失败锁定                                                            */
/* ------------------------------------------------------------------ */

/**
 * 账号级失败状态推进（纯函数）。
 * state = { count, firstAt, lockedUntil }
 * @returns {{state:object, locked:boolean, remainMs:number, justLocked:boolean}}
 */
function recordFailure(state, nowMs, policy = POLICY) {
  const base = state && typeof state === 'object' ? state : {};
  let count = Number(base.count || 0) + 1;
  let firstAt = Number(base.firstAt || nowMs);
  let lockedUntil = Number(base.lockedUntil || 0);
  // 上一轮锁定已到期：失败计数清零重来，否则到期后错一次就又锁满时长
  if (lockedUntil > 0 && lockedUntil <= nowMs) { count = 1; firstAt = nowMs; lockedUntil = 0; }
  let justLocked = false;
  if (count >= policy.accountFailLimit && lockedUntil <= nowMs) {
    lockedUntil = nowMs + policy.accountLockMs;
    justLocked = true;
  }
  return {
    state: { count, firstAt, lockedUntil },
    locked: lockedUntil > nowMs,
    remainMs: Math.max(0, lockedUntil - nowMs),
    justLocked
  };
}

/** 是否处于锁定期 */
function lockStatus(state, nowMs) {
  const until = Number((state && state.lockedUntil) || 0);
  const remainMs = Math.max(0, until - nowMs);
  return { locked: remainMs > 0, remainMs, retryAfterSeconds: Math.ceil(remainMs / 1000) };
}

/** 登录成功时清空失败状态 */
const clearFailures = () => ({ count: 0, firstAt: 0, lockedUntil: 0 });

/** 把剩余毫秒说成人话：还有 12 分钟 */
function humanRemain(ms) {
  const s = Math.ceil(Number(ms || 0) / 1000);
  if (s <= 60) return s + ' 秒';
  const m = Math.ceil(s / 60);
  if (m < 60) return m + ' 分钟';
  return Math.ceil(m / 60) + ' 小时';
}

/* ------------------------------------------------------------------ */
/* 会话                                                                */
/* ------------------------------------------------------------------ */

/**
 * 会话是否仍然有效。
 * 两个维度：闲置超时（滑动）与绝对有效期（不可续命）。
 * 绝对有效期存在的意义：token 被偷走后不会因为对方一直用而永久有效。
 * @param {{at:number, seenAt:number}} sess
 */
function sessionValid(sess, nowMs, policy = POLICY) {
  if (!sess) return { ok: false, reason: 'not-found' };
  const at = Number(sess.at || 0);
  const seenAt = Number(sess.seenAt || 0);
  if (!at || !seenAt) return { ok: false, reason: 'invalid' };
  if (nowMs - at > policy.sessionMaxMs) return { ok: false, reason: 'expired-absolute', maxMs: policy.sessionMaxMs };
  if (nowMs - seenAt > policy.sessionIdleMs) return { ok: false, reason: 'expired-idle', idleMs: policy.sessionIdleMs };
  return { ok: true, ageMs: nowMs - at };
}

/** 口令是否到了建议更换的时间 */
function passwordAgeDays(changedAt, nowMs) {
  if (!changedAt) return null;
  const t = new Date(changedAt).getTime();
  if (!Number.isFinite(t)) return null;
  return Math.floor((nowMs - t) / 86400000);
}
function passwordExpired(changedAt, nowMs, policy = POLICY) {
  const d = passwordAgeDays(changedAt, nowMs);
  return d != null && d >= policy.passwordMaxAgeDays;
}

module.exports = {
  POLICY, COMMON_WEAK, ADMIN_ROLES, isAdminRole, PLATFORM_ADMIN_ROLES, isPlatformAdminRole,
  analyzePassword, isStrong, explain, classCount, hasRun, hasKeyboardRun, hasRepeat,
  recordFailure, lockStatus, clearFailures, humanRemain,
  sessionValid, passwordAgeDays, passwordExpired,
  // 内部工具导出便于测试
  _normKey: normKey
};
