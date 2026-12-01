'use strict';
/**
 * 全域智营 · 对账口径（纯函数）
 * ------------------------------------------------------------
 * 为什么要有这个模块：
 *   「时长扣费」这类账目最怕两件事 —— 客户问「这一场为什么扣了 2 小时」
 *   和月底问「我这个月一共播了多久」。如果只能看流水（ledgers）里的一条
 *   「开播消耗（12 分钟）」，既无法按场次核对，也无法按天汇总。
 *
 * 口径（全项目统一，改这里就等于改所有报表）：
 *   1. 一场 = 一次开播到关播。暂停时间不计入（引擎 elapsedMs 已扣除）。
 *   2. 计费分钟 = round(实际毫秒 / 60000)，不足 1 分钟按 1 分钟（与 server 的
 *      stopLiveTask 完全一致 —— 这点必须对齐，否则报表和流水永远差几分钱）。
 *   3. 计费小时 = round(max(1, 分钟) / 60, 2) 保留两位。
 *   4. 进行中的场次按「截至 now」计算，标为 running，不计入已结算合计。
 *   5. 收入看 ledgers（充值/兑换），支出看 ledgers（开播消耗），余额 = 收入 - 支出，
 *      不单独存余额字段，避免和流水对不上。
 */

const DAY = 86400000;

/** 计费折算：毫秒 → { minutes, hours }，与 server.stopLiveTask 同一口径 */
function billable(ms) {
  const minutes = Math.max(1, Math.round(Number(ms || 0) / 60000));
  const hours = Math.round((minutes / 60) * 100) / 100;
  return { minutes, hours };
}

const pad = (n) => String(n).padStart(2, '0');
/** 本地时区的 YYYY-MM-DD（账期按人看日历，不按 UTC） */
function localDate(d) {
  const x = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(x.getTime())) return '';
  return x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
}

/** 解析账期：默认最近 30 天（含今天） */
function resolveRange(from, to, nowMs) {
  const now = Number(nowMs || Date.now());
  const toD = to ? new Date(String(to).slice(0, 10) + 'T23:59:59') : new Date(now);
  const fromD = from ? new Date(String(from).slice(0, 10) + 'T00:00:00') : new Date(toD.getTime() - 29 * DAY);
  const start = Number.isNaN(fromD.getTime()) ? new Date(now - 29 * DAY) : fromD;
  const end = Number.isNaN(toD.getTime()) ? new Date(now) : toD;
  return { from: localDate(start), to: localDate(end), startMs: start.getTime(), endMs: end.getTime() };
}

const inRange = (iso, r) => {
  const t = new Date(iso || 0).getTime();
  return Number.isFinite(t) && t >= r.startMs && t <= r.endMs;
};

/**
 * 生成对账单。
 * @param {{sessions?:Array, ledgers?:Array, cards?:Array, tasks?:Array, from?:string, to?:string, now?:number}} input
 */
function buildStatement(input = {}) {
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const ledgers = Array.isArray(input.ledgers) ? input.ledgers : [];
  const cards = Array.isArray(input.cards) ? input.cards : [];
  const tasks = Array.isArray(input.tasks) ? input.tasks : [];
  const now = Number(input.now || Date.now());
  const range = resolveRange(input.from, input.to, now);

  const rows = [];
  for (const s of sessions) {
    const startAt = s.startedAt || s.createdAt || '';
    if (!inRange(startAt, range)) continue;
    const running = !s.endedAt;
    const endMs = running ? now : new Date(s.endedAt).getTime();
    const startMs = new Date(startAt).getTime();
    const ms = Math.max(0, endMs - startMs);
    const b = running ? { minutes: null, hours: null } : billable(Number(s.billedMs != null ? s.billedMs : ms));
    rows.push({
      taskId: s.taskId || '',
      task: s.task || s.taskName || '(已删除任务)',
      platform: s.platform || '',
      startedAt: startAt,
      endedAt: s.endedAt || '',
      date: localDate(startAt),
      minutes: b.minutes,
      hours: b.hours,
      running,
      status: running ? '进行中' : (s.status || '已结算'),
      peakSegment: s.peakSegment || '',
      note: s.note || ''
    });
  }
  rows.sort((a, b) => String(a.startedAt).localeCompare(String(b.startedAt)));

  const settled = rows.filter(r => !r.running);
  const sumMin = settled.reduce((s, r) => s + (r.minutes || 0), 0);
  const sumHour = Math.round(settled.reduce((s, r) => s + (r.hours || 0), 0) * 100) / 100;

  /* 按天 / 按任务 / 按平台 */
  const group = (keyFn) => {
    const m = new Map();
    for (const r of rows) {
      const k = keyFn(r) || '(未填)';
      const o = m.get(k) || { key: k, sessions: 0, minutes: 0, hours: 0 };
      o.sessions++;
      o.minutes += r.minutes || 0;
      o.hours = Math.round((o.hours + (r.hours || 0)) * 100) / 100;
      m.set(k, o);
    }
    return Array.from(m.values());
  };
  const byDay = group(r => r.date).sort((a, b) => a.key.localeCompare(b.key));
  const byTask = group(r => r.task).sort((a, b) => b.minutes - a.minutes);
  const byPlatform = group(r => r.platform).sort((a, b) => b.minutes - a.minutes);

  /* 流水：只统计账期内、与直播时长相关的收支 */
  const relLedgers = ledgers.filter(l => inRange(l.createdAt, range));
  const ledgerOf = (type) => {
    const list = relLedgers.filter(l => String(l.type) === type);
    const income = list.filter(l => l.direction === '收入').reduce((s, l) => s + Number(l.amount || 0), 0);
    const expense = list.filter(l => l.direction === '支出').reduce((s, l) => s + Number(l.amount || 0), 0);
    return {
      type, count: list.length,
      income: Math.round(income * 100) / 100,
      expense: Math.round(expense * 100) / 100,
      net: Math.round((income - expense) * 100) / 100
    };
  };
  const ledgerSummary = ['直播时长', '合成字数', '算力', '点数', '余额'].map(ledgerOf).filter(x => x.count);

  /* 卡密：账期内发卡 / 核销 */
  const relCards = cards.filter(c => inRange(c.createdAt, range));
  const redeemed = relCards.filter(c => c.status === '已使用');
  const cardsByProduct = new Map();
  for (const c of relCards) {
    const k = c.product || '(未填)';
    const o = cardsByProduct.get(k) || { product: k, issued: 0, issuedQuota: 0, redeemed: 0, redeemedQuota: 0 };
    o.issued++;
    o.issuedQuota += Number(c.quota || 0);
    if (c.status === '已使用') { o.redeemed++; o.redeemedQuota += Number(c.quota || 0); }
    cardsByProduct.set(k, o);
  }

  /* 异常项：对账时最先要看的就是这几条 */
  const anomalies = [];
  for (const r of settled) {
    if (!r.minutes) anomalies.push({ level: 'warn', date: r.date, task: r.task, msg: '本场 0 分钟，可能是开播后立即关播' });
    if ((r.minutes || 0) > 8 * 60) anomalies.push({ level: 'info', date: r.date, task: r.task, msg: '本场超过 8 小时（' + r.minutes + ' 分钟），请确认是否忘记关播' });
  }
  const openLong = rows.filter(r => r.running && now - new Date(r.startedAt).getTime() > 12 * 3600000);
  for (const r of openLong) anomalies.push({ level: 'warn', date: r.date, task: r.task, msg: '仍在进行中且已超过 12 小时，建议手动关播结算' });

  const taskIds = new Set(rows.map(r => r.taskId).filter(Boolean));
  for (const id of taskIds) {
    if (!tasks.some(t => t.id === id)) anomalies.push({ level: 'info', date: range.to, task: id, msg: '任务已删除，但保留了历史场次记录' });
  }

  return {
    range: { from: range.from, to: range.to, days: Math.round((range.endMs - range.startMs) / DAY) + 1 },
    summary: {
      sessions: rows.length,
      settledSessions: settled.length,
      runningSessions: rows.length - settled.length,
      minutes: sumMin,
      hours: sumHour,
      avgMinutes: settled.length ? Math.round(sumMin / settled.length) : 0,
      tasks: new Set(rows.map(r => r.taskId).filter(Boolean)).size
    },
    byDay, byTask, byPlatform,
    sessions: rows,
    ledger: ledgerSummary,
    cards: {
      issued: relCards.length,
      issuedQuota: Math.round(relCards.reduce((s, c) => s + Number(c.quota || 0), 0) * 100) / 100,
      redeemed: redeemed.length,
      redeemedQuota: Math.round(redeemed.reduce((s, c) => s + Number(c.quota || 0), 0) * 100) / 100,
      byProduct: Array.from(cardsByProduct.values()),
      // 全库未核销（不受账期限制），用来回答「还有多少时长卖出去没用」
      unusedAll: cards.filter(c => c.status !== '已使用').length,
      unusedQuotaAll: Math.round(cards.filter(c => c.status !== '已使用').reduce((s, c) => s + Number(c.quota || 0), 0) * 100) / 100
    },
    anomalies,
    generatedAt: new Date(now).toISOString()
  };
}

/** CSV 转义：逗号/引号/换行都要包起来 */
function csvCell(v) {
  const s = v == null ? '' : String(v);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const csvLine = (arr) => arr.map(csvCell).join(',');

/**
 * 对账单导出成 CSV（带 BOM，Excel 直接双击打开不乱码）。
 * 分三段：汇总 / 按日 / 场次明细，方便财务直接贴进表。
 */
function toCSV(st) {
  const lines = [];
  lines.push(csvLine(['对账期间', st.range.from + ' 至 ' + st.range.to, '生成时间', st.generatedAt]));
  lines.push('');
  lines.push(csvLine(['【汇总】']));
  lines.push(csvLine(['场次', '已结算', '进行中', '总分钟', '总小时', '平均分钟/场', '涉及任务']));
  lines.push(csvLine([st.summary.sessions, st.summary.settledSessions, st.summary.runningSessions,
    st.summary.minutes, st.summary.hours, st.summary.avgMinutes, st.summary.tasks]));
  lines.push('');
  lines.push(csvLine(['【按日】']));
  lines.push(csvLine(['日期', '场次', '分钟', '小时']));
  st.byDay.forEach(d => lines.push(csvLine([d.key, d.sessions, d.minutes, d.hours])));
  lines.push('');
  lines.push(csvLine(['【按任务】']));
  lines.push(csvLine(['任务', '场次', '分钟', '小时']));
  st.byTask.forEach(d => lines.push(csvLine([d.key, d.sessions, d.minutes, d.hours])));
  lines.push('');
  lines.push(csvLine(['【流水】']));
  lines.push(csvLine(['类型', '笔数', '收入', '支出', '净额']));
  st.ledger.forEach(l => lines.push(csvLine([l.type, l.count, l.income, l.expense, l.net])));
  lines.push('');
  lines.push(csvLine(['【卡密】']));
  lines.push(csvLine(['产品', '发卡数', '发卡面额', '已核销', '已核销面额']));
  st.cards.byProduct.forEach(c => lines.push(csvLine([c.product, c.issued, c.issuedQuota, c.redeemed, c.redeemedQuota])));
  lines.push('');
  lines.push(csvLine(['【场次明细】']));
  lines.push(csvLine(['日期', '任务', '平台', '开始', '结束', '分钟', '小时', '状态', '备注']));
  st.sessions.forEach(r => lines.push(csvLine([r.date, r.task, r.platform, r.startedAt, r.endedAt || '进行中',
    r.minutes == null ? '' : r.minutes, r.hours == null ? '' : r.hours, r.status, r.note])));
  if (st.anomalies.length) {
    lines.push('');
    lines.push(csvLine(['【异常】']));
    lines.push(csvLine(['级别', '日期', '任务', '说明']));
    st.anomalies.forEach(a => lines.push(csvLine([a.level, a.date, a.task, a.msg])));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

module.exports = { billable, buildStatement, toCSV, resolveRange, localDate, csvCell };
