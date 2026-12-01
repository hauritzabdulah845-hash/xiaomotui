'use strict';
/**
 * 关键词秒回复规则引擎。
 *
 * 原来的匹配是 `normalized.includes(keyword)` 一把梭，有三个现实问题：
 *   1. 顺序 = 谁先建谁优先，运营想调优先级只能删了重建；
 *   2. 只能包含匹配，"多少钱" 会命中 "这个多少钱都不值"，也没法写 `^\\d+元?$` 这种；
 *   3. 同一条规则没有最小触发间隔，观众刷同一句话就连回 N 遍。
 *
 * 这里按参考系统（直播配置中心 keywords.php）的口径补齐三件事：
 *   · matchType：包含 / 精确 / 前缀 / 正则
 *   · priority：数字越大越优先，多条同时命中时用它决定用哪条
 *   · minIntervalSeconds：同一条规则的最小触发间隔（按 scope 隔离，scope 里带租户与房间）
 *
 * 设计约束：
 *   - 纯函数 + 进程内 Map，不碰 DB，方便测试；
 *   - 正则一律 try/catch，写错了只让这条规则失效并回报，不能让整个弹幕链路 500；
 *   - 正则长度与嵌套量词做基本防护，避免一条规则把事件循环卡死（Node 没有正则超时）。
 */

const MATCH_TYPES = ['包含', '精确', '前缀', '正则'];
/** 特异性：优先级相同时用来决定谁先命中（精确 > 前缀 > 正则 > 包含）。 */
const SPECIFICITY = { 精确: 4, 前缀: 3, 正则: 2, 包含: 1 };

const REGEX_MAX_LENGTH = 120;
/** 嵌套量词是 ReDoS 的典型形态：(a+)+ / (.*)* / (\w+){2,} */
const REGEX_NESTED_QUANTIFIER = /\([^)]*[+*][^)]*\)\s*[+*{]/;

const GATE = new Map();
const GATE_MAX = 5000;

/** 规则归一：老数据只有 keyword/reply 也能用。 */
function normalizeRule(raw, index) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const keyword = String(r.keyword == null ? (r.word || '') : r.keyword).trim();
  const matchType = MATCH_TYPES.includes(String(r.matchType)) ? String(r.matchType) : '包含';
  const priority = Number.isFinite(Number(r.priority)) ? Math.trunc(Number(r.priority)) : 0;
  const minIntervalSeconds = Number.isFinite(Number(r.minIntervalSeconds))
    ? Math.max(0, Math.trunc(Number(r.minIntervalSeconds)))
    : 0;
  const enabled = r.enabled === undefined ? true : r.enabled !== '停用' && r.enabled !== false;
  return {
    id: String(r.id || ('rule-' + index)),
    index,
    keyword,
    matchType,
    priority,
    minIntervalSeconds,
    reply: String(r.reply == null ? '' : r.reply),
    voiceReply: r.voiceReply === true || r.voiceReply === '是',
    enabled,
    raw: r,
  };
}

/** 编译成可执行规则；正则写坏的规则单独挑出来回报。 */
function compileRules(list) {
  const rules = [];
  const invalid = [];
  (Array.isArray(list) ? list : []).forEach((item, i) => {
    const rule = normalizeRule(item, i);
    if (!rule.enabled) return;
    if (!rule.keyword) {
      invalid.push({ id: rule.id, keyword: '', error: '关键词为空' });
      return;
    }
    if (rule.matchType === '正则') {
      if (rule.keyword.length > REGEX_MAX_LENGTH) {
        invalid.push({ id: rule.id, keyword: rule.keyword, error: '正则超过 ' + REGEX_MAX_LENGTH + ' 字符' });
        return;
      }
      if (REGEX_NESTED_QUANTIFIER.test(rule.keyword)) {
        invalid.push({ id: rule.id, keyword: rule.keyword, error: '正则含嵌套量词，可能造成回溯爆炸' });
        return;
      }
      try {
        rule.re = new RegExp(rule.keyword, 'iu');
      } catch (e) {
        invalid.push({ id: rule.id, keyword: rule.keyword, error: '正则不合法：' + e.message });
        return;
      }
    }
    rules.push(rule);
  });

  // 优先级降序 → 特异性降序 → 创建顺序升序
  rules.sort((a, b) => (b.priority - a.priority) || (SPECIFICITY[b.matchType] - SPECIFICITY[a.matchType]) || (a.index - b.index));
  return { rules, invalid };
}

/** 单条规则是否命中（text 必须是已归一化的文本）。 */
function test(rule, text) {
  const t = String(text == null ? '' : text);
  const k = rule.keyword.toLowerCase();
  switch (rule.matchType) {
    case '精确': return t.trim().toLowerCase() === k;
    case '前缀': return t.trim().toLowerCase().startsWith(k);
    case '正则': return rule.re ? rule.re.test(t) : false;
    default: return t.toLowerCase().includes(k);
  }
}

function gateKey(scope, ruleId) {
  return String(scope || 'local') + '|' + ruleId;
}

/**
 * 命中判定 + 同规则最小间隔。
 *
 * @param {string} text 已归一化文本
 * @param {Array} list 规则数组（原始记录即可）
 * @param {{scope?:string, nowMs?:number, dryRun?:boolean}} opts
 *   dryRun=true 时不写入冷却时间戳（用于"逐条试匹配再挑最优"，避免给没选中的规则误扣冷却）
 * @returns {{hit:object|null, gated:Array, invalid:Array}}
 *   hit：最终生效的规则；gated：命中但被间隔拦下的规则（附带还需等待毫秒）。
 */
function matchRules(text, list, opts = {}) {
  const { rules, invalid } = compileRules(list);
  const scope = opts.scope || 'local';
  const now = Number(opts.nowMs) || Date.now();
  const dryRun = opts.dryRun === true;
  const gated = [];

  for (const rule of rules) {
    if (!test(rule, text)) continue;
    if (rule.minIntervalSeconds > 0) {
      const key = gateKey(scope, rule.id);
      const prev = GATE.get(key) || 0;
      const gap = rule.minIntervalSeconds * 1000;
      if (prev && now - prev < gap) {
        gated.push({ id: rule.id, keyword: rule.keyword, waitMs: gap - (now - prev) });
        continue; // 这条被拦，继续看下一条命中的规则
      }
      if (!dryRun) {
        GATE.set(key, now);
        if (GATE.size > GATE_MAX) GATE.clear();
      }
    }
    return { hit: rule, gated, invalid };
  }
  return { hit: null, gated, invalid };
}

/** 选定某条规则后真正消耗它的冷却时间戳（配合 dryRun 使用）。 */
function commitHit(rule, scope, nowMs) {
  if (!rule || !(rule.minIntervalSeconds > 0)) return;
  GATE.set(gateKey(scope, rule.id), Number(nowMs) || Date.now());
  if (GATE.size > GATE_MAX) GATE.clear();
}

/** 比较两条规则谁更优：优先级降序 → 特异性降序。返回正数表示 a 更优。 */
function compareRules(a, b) {
  if (!a) return -1;
  if (!b) return 1;
  const p = (Number(a.priority) || 0) - (Number(b.priority) || 0);
  if (p !== 0) return p;
  return (SPECIFICITY[a.matchType] || 0) - (SPECIFICITY[b.matchType] || 0);
}

/** 规则体检：给后台一个"保存前先看哪里错了"的入口。 */
function auditRules(list) {
  const { rules, invalid } = compileRules(list);
  const issues = invalid.map(x => ({ level: 'error', id: x.id, text: (x.keyword || '(空)') + '：' + x.error }));

  const byKeyword = new Map();
  for (const r of rules) {
    const k = r.matchType + '|' + r.keyword.toLowerCase();
    if (byKeyword.has(k)) {
      const prev = byKeyword.get(k);
      issues.push({ level: 'warn', id: r.id, text: '与规则「' + prev.keyword + '」重复（' + r.matchType + '）：' + r.keyword });
    }
    byKeyword.set(k, r);
  }

  const byPriority = new Map();
  for (const r of rules) {
    if (!byPriority.has(r.priority)) byPriority.set(r.priority, []);
    byPriority.get(r.priority).push(r);
  }
  for (const [priority, group] of byPriority) {
    if (group.length > 1) {
      issues.push({
        level: 'info',
        id: '',
        text: '优先级 ' + priority + ' 有 ' + group.length + ' 条规则（' + group.map(r => r.keyword).join('、') + '），同时命中时按特异性决定（精确 > 前缀 > 正则 > 包含）',
      });
    }
  }

  const noReply = rules.filter(r => !r.reply.trim());
  noReply.forEach(r => issues.push({ level: 'warn', id: r.id, text: '规则「' + r.keyword + '」没有回复内容，命中后什么也不发' }));

  return {
    total: (Array.isArray(list) ? list : []).length,
    active: rules.length,
    disabled: (Array.isArray(list) ? list : []).length - rules.length - invalid.length,
    invalid: invalid.length,
    issues,
    summary: issues.length ? '发现 ' + issues.length + ' 条问题' : '规则检查通过'
  };
}

function resetGates() { GATE.clear(); }

module.exports = { MATCH_TYPES, SPECIFICITY, normalizeRule, compileRules, matchRules, commitHit, compareRules, auditRules, test, resetGates };
