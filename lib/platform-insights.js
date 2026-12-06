'use strict';
/**
 * 智讯云播 · 平台运营聚合（纯函数，零 IO，可单独测试）
 * ------------------------------------------------------------
 * 为什么单独抽一层：
 *   平台大盘要回答的是「全站今天赚了多少、有几场在播、TTS 烧了多少字符、
 *   哪些客户快到期」——这些数字横跨所有租户。直接在 server.js 的每个接口里
 *   各写一遍 forEachTenant 汇总，口径必然漂移（订单按 paidAt 还是 createdAt？
 *   时长按 billedMs 还是 endedAt-startedAt？）。所以把「怎么算」放在这里，
 *   server.js 只负责「把每个租户的数据取出来」。
 *
 * 口径（与 lib/billing.js 完全一致，不另立一套）：
 *   1. 营收 = 订单 status==='paid' 且 paidAt 落在账期内，取 amountYuan。
 *   2. 待收 = 未支付订单，按 createdAt 落在账期内统计（回答「这个月谈成多少还没收」）。
 *   3. 场次/时长直接复用 billing.buildStatement 的规则：一次开播到关播，
 *      暂停不计时，不足 1 分钟按 1 分钟，进行中的场次不计入已结算合计。
 *   4. TTS 消耗 = 账本「合成字数」支出方向之和；成本按 lib/pricing 的
 *      厂商计费字符倍率折算（一个汉字计 2 字符）。
 *   5. 余额 = 账本收入 - 支出，不单独存字段（与 server.balanceOf 同一算法）。
 *
 * 所有函数都不读文件、不碰 DB，入参出参都是普通对象，测试里直接喂假数据即可。
 */

const billing = require('./billing');
const pricing = require('./pricing');

const DAY = 86400000;

/** 额度类型：与 server.js 的 balanceOf / charge 保持一致 */
const LEDGER_TYPES = ['直播时长', '合成字数', '算力', '点数', '余额'];

/** 平台调额度时，前端字段 → 账本类型 */
const GRANT_FIELDS = {
  hours: '直播时长',
  chars: '合成字数',
  compute: '算力',
  points: '点数',
  balance: '余额',
};

/** 可调整的套餐枚举（与租户开通弹窗一致，防止写进自由文本） */
const PLAN_CHOICES = ['试用', '标准', '专业', '旗舰', '企业', 'OEM'];

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(num(n) * 100) / 100;
const round1 = (n) => Math.round(num(n) * 10) / 10;

/** ISO → 毫秒（非法值返回 0，保证 inRange 判假） */
function msOf(iso) {
  const t = new Date(iso || 0).getTime();
  return Number.isFinite(t) ? t : 0;
}

/** 是否落在账期内（range 为 {startMs, endMs}；不传 = 不限） */
function inRange(iso, range) {
  if (!range) return true;
  const t = msOf(iso);
  return t >= range.startMs && t <= range.endMs;
}

/** 到期剩余天数（向上取整，今天到期 = 0；无到期日 = null） */
function daysLeftOf(iso, nowMs) {
  if (!iso) return null;
  const t = msOf(iso);
  if (!t) return null;
  return Math.ceil((t - num(nowMs || Date.now())) / DAY);
}

/** 余额表：由流水汇总，避免和账对不上 */
function balanceMap(ledgers) {
  const out = {};
  for (const type of LEDGER_TYPES) {
    let bal = 0;
    for (const l of (Array.isArray(ledgers) ? ledgers : [])) {
      if (String(l.type) !== type) continue;
      bal += (l.direction === '收入' ? 1 : -1) * num(l.amount);
    }
    out[type] = round2(bal);
  }
  return out;
}

/**
 * 单租户经营摘要。
 * @param {object} input
 * @param {object} input.tenant   租户行（store.listTenants 的一条）
 * @param {Array}  [input.users]  账号（只需要 role/status/createdAt）
 * @param {Array}  [input.orders] 订单
 * @param {Array}  [input.ledgers] 账本
 * @param {Array}  [input.tasks]  开播任务（只需要 status）
 * @param {Array}  [input.sessions] 场次记录
 * @param {object} [input.range]  账期 {startMs,endMs,from,to}
 * @param {number} [input.nowMs]
 */
function tenantDigest(input) {
  const o = input || {};
  const t = o.tenant || {};
  const nowMs = num(o.nowMs) || Date.now();
  const range = o.range || null;
  const users = Array.isArray(o.users) ? o.users : [];
  const orders = Array.isArray(o.orders) ? o.orders : [];
  const ledgers = Array.isArray(o.ledgers) ? o.ledgers : [];
  const tasks = Array.isArray(o.tasks) ? o.tasks : [];
  const sessions = Array.isArray(o.sessions) ? o.sessions : [];

  const daysLeft = daysLeftOf(t.trialEndsAt, nowMs);
  const paid = orders.filter((x) => x && x.status === 'paid');
  const pending = orders.filter((x) => x && x.status !== 'paid');

  const paidInRange = paid.filter((x) => inRange(x.paidAt || x.createdAt, range));
  const pendingInRange = pending.filter((x) => inRange(x.createdAt, range));

  const paidAmount = round2(paidInRange.reduce((s, x) => s + num(x.amountYuan), 0));
  const pendingAmount = round2(pendingInRange.reduce((s, x) => s + num(x.amountYuan), 0));

  /** 渠道分布：线下/模拟/支付宝/Webhook 各收了多少 */
  const channels = {};
  for (const x of paidInRange) {
    const k = String(x.channel || 'unknown');
    const c = channels[k] || (channels[k] = { channel: k, orders: 0, amount: 0 });
    c.orders++;
    c.amount = round2(c.amount + num(x.amountYuan));
  }

  /** TTS 消耗：只算「支出」方向的合成字数，赠送/购买不算消耗 */
  const ttsEntries = ledgers.filter((l) => l && String(l.type) === '合成字数'
    && l.direction === '支出' && inRange(l.createdAt, range));
  const ttsChars = Math.round(ttsEntries.reduce((s, l) => s + num(l.amount), 0));

  /** 收入类流水（充值/兑换/赠送/调整），用于账单页解释「额度从哪来」 */
  const incomeByType = {};
  for (const l of ledgers) {
    if (!l || l.direction !== '收入' || !inRange(l.createdAt, range)) continue;
    const k = String(l.type || '其他');
    incomeByType[k] = round2((incomeByType[k] || 0) + num(l.amount));
  }

  /** 场次：口径复用 billing，进行中的场次不计入已结算 */
  const relSessions = sessions.filter((s) => inRange(s.startedAt || s.createdAt, range));
  let liveMinutes = 0;
  const settled = [];
  for (const s of relSessions) {
    if (!s || !s.startedAt) continue;
    if (!s.endedAt) continue;                       // 进行中，留给「开播中」指标
    const ms = s.billedMs != null
      ? num(s.billedMs)
      : Math.max(0, msOf(s.endedAt) - msOf(s.startedAt));
    const b = billing.billable(ms);
    liveMinutes += b.minutes;
    settled.push({ at: s.startedAt, minutes: b.minutes, task: s.task || s.taskName || '' });
  }

  const liveNow = tasks.filter((x) => x && x.status === '直播中').length;

  // 成本：TTS 按厂商计费字符折算 + 直播小时摊销，口径来自 lib/pricing
  const cost = pricing.costOf({ hours: liveMinutes / 60, chars: ttsChars });

  /** 事件流：交给 aggregate 拼时间序列 */
  const events = {
    revenue: paidInRange.map((x) => ({ at: x.paidAt || x.createdAt, amount: num(x.amountYuan) })),
    tts: ttsEntries.map((l) => ({ at: l.createdAt, chars: num(l.amount) })),
    minutes: settled.map((x) => ({ at: x.at, minutes: x.minutes })),
    orders: paidInRange.map((x) => ({ at: x.paidAt || x.createdAt, amount: num(x.amountYuan) })),
  };

  const recentOrders = orders.slice()
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
    .slice(0, 5)
    .map((x) => ({
      orderNo: x.orderNo, title: x.title, amountYuan: num(x.amountYuan),
      status: x.status, channel: x.channel || '', createdAt: x.createdAt || '', paidAt: x.paidAt || '',
    }));

  return {
    id: String(t.id || ''),
    name: String(t.name || ''),
    plan: String(t.plan || ''),
    status: String(t.status || ''),
    brandId: String(t.brandId || ''),
    trialEndsAt: t.trialEndsAt || '',
    expireAt: t.expireAt || '',
    createdAt: t.createdAt || '',
    daysLeft,
    expiringSoon: daysLeft != null && daysLeft > 0 && daysLeft <= 7,
    expired: daysLeft != null && daysLeft <= 0,
    userCount: users.length,
    newUsers: users.filter((u) => u && inRange(u.createdAt, range)).length,
    adminCount: users.filter((u) => u && /管理员|超管/.test(String(u.role || ''))).length,
    taskCount: tasks.length,
    liveNow,
    balances: balanceMap(ledgers),
    paidOrders: paidInRange.length,
    pendingOrders: pendingInRange.length,
    paidAmount,
    pendingAmount,
    paidTotalAllTime: round2(paid.reduce((s, x) => s + num(x.amountYuan), 0)),
    ttsChars,
    liveMinutes,
    liveHours: round2(liveMinutes / 60),
    sessionCount: relSessions.length,
    settledSessions: settled.length,
    channels: Object.keys(channels).map((k) => channels[k]).sort((a, b) => b.amount - a.amount),
    incomeByType,
    cost,
    events,
    recentOrders,
  };
}

/** 账期内每一天的键（本地日历，含首尾） */
function dayKeys(range) {
  const out = [];
  if (!range) return out;
  const start = new Date(range.startMs);
  start.setHours(0, 0, 0, 0);
  for (let i = 0; i < 400; i++) {
    const d = new Date(start.getTime() + i * DAY);
    if (d.getTime() > range.endMs) break;
    out.push(billing.localDate(d));
  }
  return out;
}

/**
 * 多租户汇总：总额 + 按天序列 + 头部租户 + 到期预警。
 * @param {Array} digests tenantDigest 的返回值
 * @param {{range?:object, nowMs?:number}} [opts]
 */
function aggregate(digests, opts) {
  const list = Array.isArray(digests) ? digests : [];
  const o = opts || {};
  const range = o.range || null;
  const nowMs = num(o.nowMs) || Date.now();

  const keys = dayKeys(range);
  const seriesMap = {};
  for (const k of keys) seriesMap[k] = { date: k, revenue: 0, orders: 0, ttsChars: 0, minutes: 0 };
  const bump = (at, field, v) => {
    const k = billing.localDate(at);
    const row = seriesMap[k];
    if (!row) return;                 // 落在账期外（或账期跨年）直接忽略
    row[field] = round2(row[field] + num(v));
  };

  const totals = {
    tenants: list.length,
    activeTenants: 0,
    trialTenants: 0,
    paidTenants: 0,
    newTenants: 0,
    expiring7: 0,
    expired: 0,
    suspended: 0,
    users: 0,
    newUsers: 0,
    liveNow: 0,
    tasks: 0,
    paidOrders: 0,
    pendingOrders: 0,
    paidAmount: 0,
    pendingAmount: 0,
    ttsChars: 0,
    liveMinutes: 0,
    cost: 0,
    grossRate: 0,
  };
  const channelMap = new Map();
  const planMap = new Map();

  for (const d of list) {
    if (d.status === '正常') totals.activeTenants++; else totals.suspended++;
    if (d.plan === '试用') totals.trialTenants++; else totals.paidTenants++;
    if (inRange(d.createdAt, range)) totals.newTenants++;
    if (d.expiringSoon) totals.expiring7++;
    if (d.expired) totals.expired++;

    totals.users += num(d.userCount);
    totals.newUsers += num(d.newUsers);
    totals.liveNow += num(d.liveNow);
    totals.tasks += num(d.taskCount);
    totals.paidOrders += num(d.paidOrders);
    totals.pendingOrders += num(d.pendingOrders);
    totals.paidAmount += num(d.paidAmount);
    totals.pendingAmount += num(d.pendingAmount);
    totals.ttsChars += num(d.ttsChars);
    totals.liveMinutes += num(d.liveMinutes);
    totals.cost += num(d.cost && d.cost.totalCost);

    for (const c of d.channels) {
      const hit = channelMap.get(c.channel) || { channel: c.channel, orders: 0, amount: 0 };
      hit.orders += c.orders;
      hit.amount = round2(hit.amount + c.amount);
      channelMap.set(c.channel, hit);
    }
    const p = planMap.get(d.plan) || { plan: d.plan || '(未填)', tenants: 0 };
    p.tenants++;
    planMap.set(d.plan, p);

    for (const e of d.events.revenue) { bump(e.at, 'revenue', e.amount); bump(e.at, 'orders', 1); }
    for (const e of d.events.tts) bump(e.at, 'ttsChars', e.chars);
    for (const e of d.events.minutes) bump(e.at, 'minutes', e.minutes);
  }

  totals.paidAmount = round2(totals.paidAmount);
  totals.pendingAmount = round2(totals.pendingAmount);
  totals.cost = round2(totals.cost);
  totals.liveHours = round2(totals.liveMinutes / 60);
  totals.grossRate = totals.paidAmount > 0
    ? Math.round(((totals.paidAmount - totals.cost) / totals.paidAmount) * 1000) / 10
    : 0;
  totals.channels = Array.from(channelMap.values()).sort((a, b) => b.amount - a.amount);
  totals.plans = Array.from(planMap.values()).sort((a, b) => b.tenants - a.tenants);

  const topTenants = list.slice()
    .sort((a, b) => (b.paidAmount - a.paidAmount) || (b.ttsChars - a.ttsChars) || (b.liveMinutes - a.liveMinutes))
    .slice(0, 10)
    .map((d) => ({
      id: d.id, name: d.name, plan: d.plan, status: d.status,
      paidAmount: d.paidAmount, paidOrders: d.paidOrders,
      ttsChars: d.ttsChars, liveMinutes: d.liveMinutes, liveNow: d.liveNow,
      daysLeft: d.daysLeft,
    }));

  const expiring = list.filter((d) => d.expiringSoon || d.expired)
    .sort((a, b) => num(a.daysLeft) - num(b.daysLeft))
    .map((d) => ({
      id: d.id, name: d.name, plan: d.plan, status: d.status,
      expireAt: d.trialEndsAt || d.expireAt || '', daysLeft: d.daysLeft,
      expired: d.expired, users: d.userCount, paidAmount: d.paidTotalAllTime,
    }));

  return {
    range: range ? { from: range.from, to: range.to } : null,
    generatedAt: new Date(nowMs).toISOString(),
    totals,
    series: keys.map((k) => seriesMap[k]),
    topTenants,
    expiring,
    digests: list,
  };
}

/* ------------------------------------------------------------------ */
/* 全站订单                                                            */
/* ------------------------------------------------------------------ */

/**
 * 跨租户订单行：给「全站订单」页用。
 * @param {Array<{tenant:object, orders:Array}>} entries
 * @param {{status?:string, q?:string, tenantId?:string, range?:object, limit?:number}} [filters]
 */
function collectOrders(entries, filters) {
  const f = filters || {};
  const out = [];
  for (const e of (Array.isArray(entries) ? entries : [])) {
    const t = e.tenant || {};
    for (const x of (Array.isArray(e.orders) ? e.orders : [])) {
      if (!x) continue;
      out.push({
        id: x.id || '', orderNo: x.orderNo || '', title: x.title || '',
        amountYuan: num(x.amountYuan), amountCents: num(x.amountCents),
        status: x.status === 'paid' ? 'paid' : (x.status || 'pending'),
        channel: x.channel || '', packageId: x.packageId || '',
        tradeNo: x.tradeNo || '',
        grant: x.grant || {},
        createdAt: x.createdAt || '', paidAt: x.paidAt || '',
        username: x.username || '', userId: x.userId || '',
        tenantId: t.id || x.tenantId || '', tenantName: t.name || '',
        tenantPlan: t.plan || '', tenantStatus: t.status || '',
      });
    }
  }

  const q = String(f.q || '').trim().toLowerCase();
  const filtered = out.filter((x) => {
    if (f.tenantId && x.tenantId !== f.tenantId) return false;
    if (f.status && f.status !== 'all') {
      if (f.status === 'paid' && x.status !== 'paid') return false;
      if (f.status === 'pending' && x.status === 'paid') return false;
    }
    if (!inRange(x.createdAt, f.range)) return false;
    if (q) {
      const hay = [x.orderNo, x.title, x.tenantName, x.username, x.channel, x.tradeNo]
        .join(' ').toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  filtered.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));

  const summary = {
    count: filtered.length,
    paid: filtered.filter((x) => x.status === 'paid').length,
    pending: filtered.filter((x) => x.status !== 'paid').length,
    paidAmount: round2(filtered.filter((x) => x.status === 'paid').reduce((s, x) => s + x.amountYuan, 0)),
    pendingAmount: round2(filtered.filter((x) => x.status !== 'paid').reduce((s, x) => s + x.amountYuan, 0)),
  };
  const limit = Math.min(Math.max(1, num(f.limit) || 300), 2000);
  return { items: filtered.slice(0, limit), summary, total: filtered.length };
}

/** 全站订单 CSV（账期、租户、金额、状态、渠道） */
function ordersCSV(items) {
  const lines = [];
  lines.push(['订单号', '租户', '套餐/标题', '金额(元)', '状态', '渠道', '创建时间', '支付时间', '交易号', '下单人'].map(billing.csvCell).join(','));
  for (const x of (Array.isArray(items) ? items : [])) {
    lines.push([
      x.orderNo, x.tenantName, x.title, x.amountYuan.toFixed(2),
      x.status === 'paid' ? '已支付' : '待支付', x.channel,
      String(x.createdAt).replace('T', ' ').slice(0, 19),
      String(x.paidAt || '').replace('T', ' ').slice(0, 19),
      x.tradeNo || '', x.username || '',
    ].map(billing.csvCell).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

/* ------------------------------------------------------------------ */
/* 全站账单                                                            */
/* ------------------------------------------------------------------ */

/**
 * 合并多个租户的对账单（口径以 billing.buildStatement 为准，这里只做加总）。
 * @param {Array<{tenant:object, statement:object}>} entries
 */
function mergeStatements(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const byTenant = [];
  const ledgerMap = new Map();
  const dayMap = new Map();
  const anomalies = [];
  let sessions = 0;
  let settledSessions = 0;
  let runningSessions = 0;
  let minutes = 0;
  let cardsIssued = 0;
  let cardsRedeemed = 0;
  let range = null;

  for (const e of list) {
    const t = e.tenant || {};
    const st = e.statement || {};
    if (!range && st.range) range = st.range;
    const s = st.summary || {};
    sessions += num(s.sessions);
    settledSessions += num(s.settledSessions);
    runningSessions += num(s.runningSessions);
    minutes += num(s.minutes);
    cardsIssued += num(st.cards && st.cards.issued);
    cardsRedeemed += num(st.cards && st.cards.redeemed);

    byTenant.push({
      id: t.id || '', name: t.name || '', plan: t.plan || '', status: t.status || '',
      sessions: num(s.sessions), settled: num(s.settledSessions), running: num(s.runningSessions),
      minutes: num(s.minutes), hours: round2(num(s.hours)),
      cardsIssued: num(st.cards && st.cards.issued),
      cardsRedeemed: num(st.cards && st.cards.redeemed),
    });

    for (const l of (st.ledger || [])) {
      const hit = ledgerMap.get(l.type) || { type: l.type, count: 0, income: 0, expense: 0, net: 0 };
      hit.count += num(l.count);
      hit.income = round2(hit.income + num(l.income));
      hit.expense = round2(hit.expense + num(l.expense));
      hit.net = round2(hit.income - hit.expense);
      ledgerMap.set(l.type, hit);
    }
    for (const d of (st.byDay || [])) {
      const hit = dayMap.get(d.key) || { key: d.key, sessions: 0, minutes: 0, hours: 0 };
      hit.sessions += num(d.sessions);
      hit.minutes += num(d.minutes);
      hit.hours = round2(hit.hours + num(d.hours));
      dayMap.set(d.key, hit);
    }
    for (const a of (st.anomalies || [])) {
      anomalies.push({ level: a.level, date: a.date, tenant: t.name || '', task: a.task, msg: a.msg });
    }
  }

  byTenant.sort((a, b) => b.minutes - a.minutes);
  const ledger = Array.from(ledgerMap.values());
  return {
    range,
    totals: {
      tenants: list.length,
      sessions,
      settledSessions,
      runningSessions,
      minutes,
      hours: round2(minutes / 60),
      avgMinutes: settledSessions ? Math.round(minutes / settledSessions) : 0,
      cardsIssued,
      cardsRedeemed,
      income: round2(ledger.reduce((s, l) => s + l.income, 0)),
      expense: round2(ledger.reduce((s, l) => s + l.expense, 0)),
    },
    byTenant,
    byDay: Array.from(dayMap.values()).sort((a, b) => a.key.localeCompare(b.key)),
    ledger,
    anomalies: anomalies.slice(0, 200),
    generatedAt: new Date().toISOString(),
  };
}

/** 全站账单 CSV：租户汇总 → 按日 → 流水 → 异常 */
function statementCSV(merged) {
  const m = merged || {};
  const lines = [];
  const row = (arr) => lines.push(arr.map(billing.csvCell).join(','));
  row(['全站对账单', m.range ? (m.range.from + ' 至 ' + m.range.to) : '', '生成时间', m.generatedAt || '']);
  lines.push('');
  row(['【总览】']);
  row(['租户数', '场次', '已结算', '进行中', '总分钟', '总小时', '平均分钟/场', '流水收入', '流水支出']);
  row([m.totals.tenants, m.totals.sessions, m.totals.settledSessions, m.totals.runningSessions,
    m.totals.minutes, m.totals.hours, m.totals.avgMinutes, m.totals.income, m.totals.expense]);
  lines.push('');
  row(['【按租户】']);
  row(['租户', '套餐', '场次', '已结算', '进行中', '分钟', '小时', '发卡', '核销']);
  for (const t of (m.byTenant || [])) {
    row([t.name, t.plan, t.sessions, t.settled, t.running, t.minutes, t.hours, t.cardsIssued, t.cardsRedeemed]);
  }
  lines.push('');
  row(['【按日】']);
  row(['日期', '场次', '分钟', '小时']);
  for (const d of (m.byDay || [])) row([d.key, d.sessions, d.minutes, d.hours]);
  lines.push('');
  row(['【流水】']);
  row(['类型', '笔数', '收入', '支出', '净额']);
  for (const l of (m.ledger || [])) row([l.type, l.count, l.income, l.expense, l.net]);
  if ((m.anomalies || []).length) {
    lines.push('');
    row(['【异常】']);
    row(['级别', '日期', '租户', '任务', '说明']);
    for (const a of m.anomalies) row([a.level, a.date, a.tenant, a.task, a.msg]);
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

/* ------------------------------------------------------------------ */
/* 审计                                                                */
/* ------------------------------------------------------------------ */

/** 审计日志 CSV（平台导出用，字段与页面表格一致） */
function auditCSV(rows) {
  const lines = [];
  lines.push(['时间', '租户', '操作人', '角色', '模块', '操作', '对象', '详情', 'IP'].map(billing.csvCell).join(','));
  for (const a of (Array.isArray(rows) ? rows : [])) {
    lines.push([
      String(a.at || '').replace('T', ' ').slice(0, 19),
      a.tenantName || a.tenantId || '', a.username || '', a.role || '',
      a.module || '', a.action || '', a.target || '', a.detail || '', a.ip || '',
    ].map(billing.csvCell).join(','));
  }
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

/* ------------------------------------------------------------------ */
/* 提醒                                                                */
/* ------------------------------------------------------------------ */

/**
 * 平台侧待办提醒：都是「今天不处理，明天客户就骂人」的项。
 * @param {object} p
 * @param {object} p.totals      aggregate 的 totals
 * @param {Array}  p.expiring    aggregate 的 expiring
 * @param {object} p.hosted      {ttsReady, aiReady}
 * @param {Array}  p.orders      全站订单（用于找超时未支付）
 * @param {number} [p.nowMs]
 */
function buildAlerts(p) {
  const o = p || {};
  const totals = o.totals || {};
  const out = [];
  if (o.hosted && !o.hosted.ttsReady) {
    out.push({ level: 'fail', key: 'tts', msg: '平台 TTS 密钥池未就绪：所有租户的试听与语音合成都将无声', to: 'oem' });
  }
  const expired = (o.expiring || []).filter((x) => x.expired && x.status === '正常');
  if (expired.length) {
    out.push({ level: 'warn', key: 'expired', msg: expired.length + ' 个租户已到期但仍为「正常」状态，客户登录会被拦截', to: 'tenants' });
  }
  const soon = (o.expiring || []).filter((x) => !x.expired && x.daysLeft != null && x.daysLeft <= 3);
  if (soon.length) {
    out.push({ level: 'warn', key: 'soon', msg: soon.length + ' 个租户将在 3 天内到期，建议今天联系续费', to: 'tenants' });
  }
  const stale = (o.orders || []).filter((x) => x.status !== 'paid'
    && num(o.nowMs || Date.now()) - msOf(x.createdAt) > DAY);
  if (stale.length) {
    out.push({ level: 'info', key: 'unpaid', msg: stale.length + ' 笔订单超过 24 小时未支付（合计 ¥' + round2(stale.reduce((s, x) => s + num(x.amountYuan), 0)) + '）', to: 'porders' });
  }
  if (!totals.tenants) out.push({ level: 'info', key: 'empty', msg: '还没有开通任何租户', to: 'tenants' });
  return out;
}

module.exports = {
  DAY, LEDGER_TYPES, GRANT_FIELDS, PLAN_CHOICES,
  balanceMap, daysLeftOf, inRange, dayKeys,
  tenantDigest, aggregate,
  collectOrders, ordersCSV,
  mergeStatements, statementCSV,
  auditCSV, buildAlerts,
  round2,
};
