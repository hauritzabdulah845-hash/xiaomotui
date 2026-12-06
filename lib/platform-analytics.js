'use strict';
/**
 * 智讯云播 · 平台数据分析（P2，纯函数，零 IO）
 * ------------------------------------------------------------
 * 三个问题，三个口径：
 *   1. 留存：签下来的客户，后面还在用吗？
 *      → 按月分群（cohort = 开通月份），看每个群里当月、次月、第 N 月
 *        仍有业务动作的比例。业务动作 = 开播/播报流水/账变/下单任一，
 *        只看登录不算（登录可能只是点开看一眼）。
 *   2. 试用转化：给了 3 天试用，最后付钱的有多少？
 *      → 转化 = 套餐已不是「试用」**或**有过已支付订单（两者取其一，
 *        避免平台手工改套餐、或客户先付款后改套餐导致漏统计）。
 *        另给「平均转化天数」，用来判断试用期该给 3 天还是 7 天。
 *   3. 流失预警：谁快不用了？
 *      → 风险分由「多久没动作 / 使用量是否腰斩 / 是否已过期 / 是否从没付过钱」
 *        四项相加，每项都有可解释的原因文案，运营照着打电话即可。
 *        分数不写死成「客户必流失」，只说「该联系了」。
 *
 * 所有函数入参都是普通数组/对象，测试里直接喂假数据。
 */

const DAY = 86400000;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const round1 = (n) => Math.round(num(n) * 10) / 10;
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

const pad = (n) => String(n).padStart(2, '0');
/** 本地日历月：YYYY-MM */
function monthOf(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad(d.getMonth() + 1);
}
/** 本地日历日：YYYY-MM-DD */
function dayOf(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
/** 月份加偏移：'2026-01' + 1 → '2026-02' */
function addMonths(ym, n) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(ym || ''));
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1 + Number(n || 0), 1);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1);
}
/** 两个 ISO 日期相差天数（向下取整，可为负） */
function daysBetween(aIso, bIso) {
  // 注意：new Date('') 是 Invalid Date，但写成 (aIso || 0) 会把空串吃掉变成 1970-01-01，
  // 于是「从未有过动作」会被算成 2 万天。这里必须显式判空。
  if (!aIso || !bIso) return null;
  const a = new Date(aIso).getTime();
  const b = new Date(bIso).getTime();
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.floor((b - a) / DAY);
}

/**
 * 把某租户的业务事件摊平成「活跃日集合 + 强度序列」。
 * @param {object} e
 * @param {Array} [e.events]  [{ at }] 任意业务事件（开播、播报、账变、订单）
 * @param {string} [e.createdAt] 租户开通时间
 * @param {number} [e.windowDays] 只关心最近多少天（默认 90）
 * @param {number} [e.nowMs]
 */
function activityProfile(e) {
  const o = e || {};
  const nowMs = num(o.nowMs) || Date.now();
  const windowDays = Math.max(1, num(o.windowDays) || 90);
  const startMs = nowMs - windowDays * DAY;
  const days = new Map();          // 'YYYY-MM-DD' → 次数
  let lastAt = '';
  let total = 0;
  for (const ev of (Array.isArray(o.events) ? o.events : [])) {
    const at = ev && ev.at;
    const t = new Date(at || 0).getTime();
    if (!Number.isFinite(t) || t <= 0) continue;
    total++;
    if (!lastAt || String(at) > String(lastAt)) lastAt = String(at);
    if (t < startMs || t > nowMs) continue;
    const k = dayOf(at);
    days.set(k, (days.get(k) || 0) + 1);
  }
  // 开通当天也算一次「动作」：租户被开通本身就是一次交付行为
  if (o.createdAt) {
    const t = new Date(o.createdAt).getTime();
    if (Number.isFinite(t) && (!lastAt || String(o.createdAt) > String(lastAt))) lastAt = String(o.createdAt);
  }
  const recent14 = [...days.entries()].filter(([k]) => {
    const t = new Date(k + 'T00:00:00').getTime();
    return t >= nowMs - 14 * DAY && t <= nowMs;
  }).reduce((s, [, v]) => s + v, 0);
  const prev14 = [...days.entries()].filter(([k]) => {
    const t = new Date(k + 'T00:00:00').getTime();
    return t >= nowMs - 28 * DAY && t < nowMs - 14 * DAY;
  }).reduce((s, [, v]) => s + v, 0);
  return {
    totalEvents: total,
    activeDays: days.size,
    activeDaysWindow: days,
    lastAt,
    daysSinceLast: lastAt ? daysBetween(lastAt, new Date(nowMs).toISOString()) : null,
    recent14,
    prev14,
    trendRate: prev14 > 0 ? Math.round(((recent14 - prev14) / prev14) * 1000) / 10 : (recent14 > 0 ? 100 : 0),
  };
}

/**
 * 按月留存矩阵。
 * @param {Array} rows [{ id, name, plan, createdAt, activeMonths:['2026-10',...] }]
 *        activeMonths 是该租户「有业务动作」的月份集合（去重）
 * @param {object} [opts] { months:6, nowMs }
 * @returns {{ cohorts:Array, overall:Object }}
 */
function retention(rows, opts) {
  const o = opts || {};
  const months = Math.max(1, Math.min(12, num(o.months) || 6));
  const nowMs = num(o.nowMs) || Date.now();
  const currentYm = monthOf(new Date(nowMs).toISOString());
  const list = Array.isArray(rows) ? rows : [];

  const cohorts = new Map();       // cohortYm → { size, activesByOffset:[Set] }
  for (const r of list) {
    const cohort = monthOf(r.createdAt);
    if (!cohort) continue;
    const c = cohorts.get(cohort) || { cohort, size: 0, actives: Array.from({ length: months }, () => new Set()) };
    c.size++;
    const activeSet = new Set(Array.isArray(r.activeMonths) ? r.activeMonths : []);
    // 开通当月的活跃视作必然（交付即使用）：没记录也按 1 处理，避免「首月留存 0%」的假象
    activeSet.add(cohort);
    for (let i = 0; i < months; i++) {
      const ym = addMonths(cohort, i);
      if (ym > currentYm) break;              // 还没到的月份不统计，避免分母灌水
      if (activeSet.has(ym)) c.actives[i].add(r.id);
    }
    cohorts.set(cohort, c);
  }

  const out = [...cohorts.values()]
    .sort((a, b) => a.cohort.localeCompare(b.cohort))
    .map((c) => {
      const cells = c.actives.map((set, i) => {
        const ym = addMonths(c.cohort, i);
        const future = ym > currentYm;
        return {
          offset: i, month: ym, active: future ? null : set.size,
          // 留存率分母是「该群总人数」，不是「上月还活着的人」——后者会掩盖流失
          rate: future ? null : pct(set.size, c.size),
        };
      });
      return {
        cohort: c.cohort, size: c.size, cells,
        m1: cells[1] && cells[1].rate != null ? cells[1].rate : null,
        m3: cells[3] && cells[3].rate != null ? cells[3].rate : null,
      };
    });

  // 总留存：各偏移上「所有已到期群的活跃数 / 总人数」
  const overallCells = Array.from({ length: months }, (_, i) => {
    let active = 0;
    let base = 0;
    for (const c of out) {
      const cell = c.cells[i];
      if (!cell || cell.rate == null) continue;
      active += cell.active;
      base += c.size;
    }
    return { offset: i, active, base, rate: pct(active, base) };
  });

  return {
    months,
    cohorts: out,
    overall: {
      tenants: list.length,
      cohorts: out.length,
      cells: overallCells,
      // 没有可比较的群时给 null（前端显示「—」），不要用 0% 误导成「全流失」
      m1: overallCells[1] && overallCells[1].base > 0 ? overallCells[1].rate : null,
      m3: overallCells[3] && overallCells[3].base > 0 ? overallCells[3].rate : null,
    },
  };
}

/**
 * 试用转化。
 * @param {Array} rows [{ id, name, plan, createdAt, trialEndsAt, convertedAt, paidTotal, paidOrders }]
 *   convertedAt：平台侧算好的「首次付费时间」（没有付费则空）
 * @param {object} [opts] { months:6, nowMs }
 */
function trialConversion(rows, opts) {
  const o = opts || {};
  const months = Math.max(1, Math.min(12, num(o.months) || 6));
  const nowMs = num(o.nowMs) || Date.now();
  const list = (Array.isArray(rows) ? rows : [])
    // 只统计「以试用身份进来的租户」：有 trialEndsAt 或当前仍是试用
    .filter((r) => r && (r.trialEndsAt || r.plan === '试用'));

  const byCohort = new Map();
  const items = [];
  let converted = 0;
  let daysSum = 0;
  let daysN = 0;
  for (const r of list) {
    const cohort = monthOf(r.createdAt);
    const isConverted = !!r.convertedAt || (r.plan && r.plan !== '试用');
    const d = isConverted && r.convertedAt ? daysBetween(r.createdAt, r.convertedAt) : null;
    if (isConverted) {
      converted++;
      if (d != null && d >= 0) { daysSum += d; daysN++; }
    }
    const c = byCohort.get(cohort) || { cohort, total: 0, converted: 0 };
    c.total++;
    if (isConverted) c.converted++;
    byCohort.set(cohort, c);
    const daysLeft = r.trialEndsAt ? Math.ceil((new Date(r.trialEndsAt).getTime() - nowMs) / DAY) : null;
    items.push({
      id: r.id, name: r.name, plan: r.plan || '', createdAt: r.createdAt || '',
      trialEndsAt: r.trialEndsAt || '', daysLeft,
      converted: isConverted, convertedAt: r.convertedAt || '',
      daysToConvert: d,
      paidTotal: num(r.paidTotal), paidOrders: num(r.paidOrders),
      // 还差临门一脚的：试用还没到期、没转化、但已经用起来了
      atRiskOfExpiring: !isConverted && daysLeft != null && daysLeft <= 2,
    });
  }

  const cohorts = [...byCohort.values()]
    .sort((a, b) => a.cohort.localeCompare(b.cohort))
    .slice(-months)
    .map((c) => ({ cohort: c.cohort, total: c.total, converted: c.converted, rate: pct(c.converted, c.total) }));

  const trialActive = list.filter((r) => r.plan === '试用');
  return {
    totals: {
      trials: list.length,
      converted,
      rate: pct(converted, list.length),
      avgDaysToConvert: daysN ? round1(daysSum / daysN) : null,
      stillTrial: trialActive.length,
      expiringSoon: items.filter((x) => x.atRiskOfExpiring).length,
    },
    cohorts,
    items: items.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt))),
  };
}

/**
 * 流失预警打分。每一项都给原因，方便运营照着说。
 * @param {object} input
 * @param {Array}  input.rows [{ id,name,plan,status,createdAt,trialEndsAt,paidTotal,paidOrders,
 *                              lastAt,recent14,prev14,activeDays,users,liveNow }]
 * @param {number} [input.nowMs]
 * @returns {{ items:Array, summary:Object }}
 */
function churnRisk(input) {
  const o = input || {};
  const nowMs = num(o.nowMs) || Date.now();
  const rows = Array.isArray(o.rows) ? o.rows : [];
  const items = [];
  let scanned = 0;
  for (const r of rows) {
    if (!r || !r.id) continue;
    if (r.status && r.status !== '正常') continue;      // 已停用的不叫流失，叫关闭
    scanned++;
    const reasons = [];
    let score = 0;
    const dsl = r.lastAt ? daysBetween(r.lastAt, new Date(nowMs).toISOString()) : null;
    const ageDays = r.createdAt ? daysBetween(r.createdAt, new Date(nowMs).toISOString()) : null;

    if (dsl == null) {
      // 「开通了但一次都没用过」比「用过又停了」更急：交付就没跑通，通常一天内就该回访
      score += 40;
      reasons.push('从未产生业务动作（开通即未启用）');
    } else if (dsl >= 30) {
      score += 45;
      reasons.push('已 ' + dsl + ' 天没有开播/扣费/下单');
    } else if (dsl >= 14) {
      score += 28;
      reasons.push('已 ' + dsl + ' 天没有业务动作');
    } else if (dsl >= 7) {
      score += 12;
      reasons.push('最近一周没有任何动作');
    }

    const trend = (num(r.prev14) > 0 && num(r.recent14) === 0)
      ? -100
      : (num(r.prev14) > 0 ? Math.round(((num(r.recent14) - num(r.prev14)) / num(r.prev14)) * 100) : (num(r.recent14) > 0 ? 100 : 0));
    if (trend <= -50) {
      score += 25;
      reasons.push(trend <= -100
        ? '近两周完全没有使用（此前两周有 ' + num(r.prev14) + ' 天活跃）'
        : ('近两周使用量比前两周下降 ' + Math.abs(trend) + '%'));
    }

    const daysLeft = r.trialEndsAt ? Math.ceil((new Date(r.trialEndsAt).getTime() - nowMs) / DAY) : null;
    if (daysLeft != null && daysLeft <= 0) {
      score += 15;
      reasons.push('服务已到期 ' + Math.abs(daysLeft) + ' 天');
    } else if (daysLeft != null && daysLeft <= 3) {
      score += 8;
      reasons.push(daysLeft + ' 天后到期');
    }

    if (num(r.paidTotal) === 0 && ageDays != null && ageDays >= 14) {
      score += 10;
      reasons.push('开通 ' + ageDays + ' 天仍未付过款');
    }
    if (num(r.users) === 0) {
      score += 10;
      reasons.push('租户里没有可用账号');
    }

    score = Math.min(100, score);
    const level = score >= 60 ? '高' : (score >= 35 ? '中' : (score >= 15 ? '低' : '正常'));
    if (level === '正常') continue;   // 健康客户不进预警列表
    items.push({
      id: r.id, name: r.name, plan: r.plan || '', status: r.status || '',
      score, level, reasons,
      daysSinceLast: dsl, daysLeft,
      paidTotal: num(r.paidTotal), paidOrders: num(r.paidOrders),
      users: num(r.users), activeDays: num(r.activeDays), liveNow: num(r.liveNow),
      suggestion: level === '高'
        ? (num(r.paidTotal) === 0 ? '电话回访：了解试用卡点，必要时补额度换首单' : '电话回访 + 主动续期/补时长，挽回续费')
        : (level === '中' ? '微信触达：发一条使用技巧或活动通知' : '观察即可，有活动时群发提醒'),
    });
  }
  items.sort((a, b) => b.score - a.score || String(a.name).localeCompare(String(b.name)));
  return {
    items,
    summary: {
      total: scanned,   // 只算仍在服务的租户，停用的不计入流失口径
      high: items.filter((x) => x.level === '高').length,
      mid: items.filter((x) => x.level === '中').length,
      low: items.filter((x) => x.level === '低').length,
      mrrAtRisk: Math.round(items.reduce((s, x) => s + x.paidTotal, 0) * 100) / 100,
      generatedAt: new Date(nowMs).toISOString(),
    },
  };
}

/** 日活租户序列（近 N 天，有业务动作的租户数） */
function dailyActive(rows, opts) {
  const o = opts || {};
  const days = Math.max(1, Math.min(180, num(o.days) || 30));
  const nowMs = num(o.nowMs) || Date.now();
  const series = [];
  const byDay = new Map();
  for (const r of (Array.isArray(rows) ? rows : [])) {
    for (const k of (r.activeDaysList || [])) byDay.set(k, (byDay.get(k) || 0) + 1);
  }
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(nowMs - i * DAY);
    const k = dayOf(d.toISOString());
    series.push({ date: k, tenants: byDay.get(k) || 0 });
  }
  return series;
}

module.exports = {
  DAY, monthOf, dayOf, addMonths, daysBetween,
  activityProfile, retention, trialConversion, churnRisk, dailyActive, pct,
};
