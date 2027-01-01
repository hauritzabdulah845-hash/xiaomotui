/**
 * 报价与成本模型（纯函数）
 * ─────────────────────────────────────────────────────────────
 * 为什么把定价写进代码而不是只写在文档里：
 *
 *  「899 一个月卖得动吗」这种问题，靠拍脑袋答不了。真正决定价格的只有一个数：
 *  **每直播小时的边际成本**。它由 TTS 合成单价 × 每小时字数决定，二者都会变
 *  （模型换代、厂商降价、话术密度不同）。写死一个「毛利 70%」的话术，
 *  换个模型就错，而且没人会发现。
 *
 *  所以这里只放**能算的**东西：字数折算、成本、毛利、超量补价、套餐推荐。
 *  品牌溢价、渠道折扣这些算不出来的，放在 docs/报价与套餐设计.md 里由人来定。
 *
 * 数据来源（2026-12 核对，改动请同步 docs）：
 *   阿里云百炼 CosyVoice：
 *     声音复刻      免费
 *     cosyvoice-v2        2.00 元/万字符
 *     cosyvoice-v3-flash  1.00 元/万字符
 *     cosyvoice-v3.5-flash 0.80 元/万字符
 *     每个 UID 最多 1000 个音色，1 年未使用下线
 *
 * ⚠️ 计费口径（2026-12 补核）：百炼按「计费字符」收费，一个汉字计 2 个字符
 * （字母/数字/标点各计 1）。播报文本以汉字为主，故成本折算必须乘 HANZI_BILLABLE，
 * 否则每直播小时成本会低估近一半。商家侧「合成字数」账仍按文本实际字数扣（好理解），
 * 厂商多收的这一倍由套餐定价吸收 —— 改单价/额度前先看 docs/报价与套餐设计.md。
 */
'use strict';

/* ------------------------------------------------------------------ */
/* 常量：成本与折算                                                    */
/* ------------------------------------------------------------------ */

/**
 * 中文播报字数折算。
 * 4 字/秒是普通话正常语速（约 240 字/分钟）——与 lib/tts.js 的
 * CN_CHARS_PER_SEC 保持一致，改一处必须改另一处，否则报价和实际账单会错位。
 */
const CN_CHARS_PER_SEC = 4;

/**
 * 占空比：直播不是 100% 在说话。
 * 含段间停顿、静默、互动等待，实测大约 0.8–0.9，取 0.85 偏保守（宁可高估成本）。
 */
const DUTY = 0.85;

/** 每直播小时消耗的字符数（默认模型口径） */
function charsPerHour(opts) {
  const o = opts || {};
  const charsPerSec = Number(o.charsPerSec) || CN_CHARS_PER_SEC;
  const duty = Number.isFinite(Number(o.duty)) ? Number(o.duty) : DUTY;
  return Math.round(charsPerSec * 3600 * duty);
}

/**
 * 厂商计费字符倍率：百炼一个汉字计 2 个字符。播报文本以汉字为主，
 * 保守按全汉字折算（宁可高估成本）。只影响成本侧，不影响商家字数账。
 */
const HANZI_BILLABLE = 2;

/** TTS 模型单价表（元/万字符） */
const TTS_RATES = {
  'cosyvoice-v2': 2.0,
  'cosyvoice-v3-flash': 1.0,
  'cosyvoice-v3.5-flash': 0.8,
  'cosyvoice-v3.5-plus': 1.5,
};

/** 默认给客户报成本时用的模型（真实上线建议 flash 系列，效果好且便宜） */
const DEFAULT_MODEL = 'cosyvoice-v3-flash'; // 系统音色合成模型（v3.5-flash 不支持系统音色）；只影响成本口径，不改售价
const SYSTEM_MODEL = DEFAULT_MODEL;
const CLONE_MODEL = 'cosyvoice-v3.5-flash'; // 克隆目标/克隆音色合成模型

/** 双模型分流的混合单价：cloneShare=克隆音色合成字符占比（0..1），其余为系统音色 */
function blendedRate(cloneShare) {
  const share = Math.min(1, Math.max(0, Number(cloneShare) || 0));
  return TTS_RATES[SYSTEM_MODEL] * (1 - share) + TTS_RATES[CLONE_MODEL] * share;
}

/** 除 TTS 之外的边际成本（元/直播小时）：服务器、带宽、存储、备份摊销 */
const INFRA_PER_HOUR = 0.15;

/* ------------------------------------------------------------------ */
/* 套餐                                                                */
/* ------------------------------------------------------------------ */

/**
 * 套餐定义。字段与系统里的 ledgers（直播时长 / 合成字数）直接对应，
 * 不需要另建一套「配额」概念 —— 客户充的就是这两种账。
 *
 * price     月费（元）
 * hours     含直播时长（小时）
 * chars     含合成字数（字符，界面按「万字」展示）
 * voices    可复刻音色数
 * seats     可开通席位数（一个席位 = 一场同时开播）
 * note      销售一句话卖点
 */
const PLANS = [
  {
    id: 'trial',
    name: '试用版',
    price: 0,
    days: 14,
    hours: 2,
    chars: 30000,
    voices: 1,
    seats: 1,
    note: '自助注册即开，14 天全功能，够跑 1 场完整试播',
  },
  {
    id: 'standard',
    name: '标准版',
    price: 399,
    days: 30,
    hours: 100,
    chars: 1250000,
    voices: 2,
    seats: 1,
    note: '单店单主播，每天播 3 小时左右',
  },
  {
    id: 'pro',
    name: '专业版',
    price: 899,
    days: 30,
    hours: 300,
    chars: 3700000,
    voices: 5,
    seats: 3,
    note: '多品类/多门店，3 个席位可同时开播',
  },
  {
    id: 'flagship',
    name: '旗舰版',
    price: 1999,
    days: 30,
    hours: 800,
    chars: 9850000,
    voices: 15,
    seats: 8,
    note: '代运营/连锁总部，含专属音色库与优先支持',
  },
  {
    id: 'oem',
    name: '贴牌（OEM）',
    price: 0,          // 一单一议，见文档里的价格带
    days: 365,
    hours: 0,
    chars: 0,
    voices: 0,
    seats: 0,
    note: '独立域名/独立品牌交付，按年 + 一次性实施费',
  },
];

/**
 * 试用版成本封顶（元）。销售场景里试用是「获客成本」，不是「亏钱」，
 * 但必须记账 —— 否则 100 个试用号各跑满 2 小时，月底才发现烧了几百块。
 * 这里的数字用于「试用成本预算」，不用于毛利判定。
 */
const TRIAL_BUDGET = 100;

/** 超量补价（元）：客户跑超套餐后按这个续费，比套餐内的单位价略贵（引导升级） */
const OVERAGE = {
  perHour: 3.0,        // 元/小时
  per10kChars: 3.5,    // 元/万字符
};

/**
 * 套餐自洽检查 —— 上线前必须为 true。
 *
 * 为什么需要它：如果某档「含 100 小时」但「含字数」只有 110 万，而折算下来
 * 100 小时要 122.4 万字符，那客户**按其套餐宣称的时长播满**就会撞字数上限，
 * 等于我们卖了一个自相矛盾的套餐。改额度时很容易算漏这一步，用断言钉住。
 */
function checkPlans() {
  const bad = [];
  const cph = charsPerHour();
  for (const p of PLANS) {
    if (!p.hours) continue;
    const need = Math.round(p.hours * cph);
    if (p.chars < need) bad.push({ id: p.id, hours: p.hours, need, chars: p.chars });
  }
  return { ok: bad.length === 0, bad, charsPerHour: cph };
}

function planById(id) {
  return PLANS.find((x) => x.id === id) || null;
}

/** 套餐内单位成本（元/小时、元/万字符），用来判断「哪档最划算」 */
function unitPrice(plan) {
  const p = plan || {};
  if (!p.price) return null;
  return {
    perHour: p.hours > 0 ? Math.round((p.price / p.hours) * 100) / 100 : null,
    per10kChars: p.chars > 0 ? Math.round((p.price / (p.chars / 10000)) * 100) / 100 : null,
  };
}

/* ------------------------------------------------------------------ */
/* 成本与毛利                                                          */
/* ------------------------------------------------------------------ */

/**
 * 一次使用的成本估算。
 * @param {object} p
 * @param {number} p.hours 直播小时
 * @param {number} [p.chars] 实际合成字符（不传则按 hours 折算）
 * @param {string} [p.model] TTS 模型 id
 */
function costOf(p) {
  const o = p || {};
  const hours = Math.max(0, Number(o.hours) || 0);
  const hasSplit = o.cloneShare != null;
  const model = hasSplit ? 'split:' + SYSTEM_MODEL + '+' + CLONE_MODEL : (o.model || DEFAULT_MODEL);
  const rate = hasSplit ? blendedRate(o.cloneShare) : TTS_RATES[model];
  if (rate == null) throw new Error('未知 TTS 模型：' + model);
  const chars = o.chars != null ? Math.max(0, Number(o.chars) || 0) : Math.round(hours * charsPerHour());
  const billableChars = Math.round(chars * HANZI_BILLABLE);
  const ttsCost = (billableChars / 10000) * rate;
  const infraCost = hours * INFRA_PER_HOUR;
  const total = ttsCost + infraCost;
  return {
    hours,
    chars,
    billableChars,
    model,
    rate,
    ttsCost: round2(ttsCost),
    infraCost: round2(infraCost),
    totalCost: round2(total),
    /** 每直播小时成本 —— 定价的基本单位 */
    perHour: hours > 0 ? round2(total / hours) : round2(rate * charsPerHour() * HANZI_BILLABLE / 10000 + INFRA_PER_HOUR),
  };
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

/**
 * 一个套餐在最坏情况（用满额度）下的毛利。
 * 「最坏情况」是给老板看的：客户把套餐榨干时我们还赚不赚。
 */
function planMargin(plan, opts) {
  const p = typeof plan === 'string' ? planById(plan) : plan;
  if (!p) return null;
  if (!p.price) return { planId: p.id, name: p.name, priced: false, reason: '价格一单一议' };

  const model = (opts && opts.model) || DEFAULT_MODEL;
  const cloneShare = opts && opts.cloneShare;
  // 取「时长折算字数」与「套餐含字数」的较大者作为成本基数：
  // 客户可能靠时长用完，也可能靠字数用完，对成本不利的那个才是真实上限。
  const byHours = Math.round(p.hours * charsPerHour());
  const charsCost = Math.max(byHours, p.chars);
  const cost = costOf({ hours: p.hours, chars: charsCost, model, cloneShare });

  const gross = p.price - cost.totalCost;
  return {
    planId: p.id,
    name: p.name,
    priced: true,
    price: p.price,
    model: cost.model,
    cloneShare: cloneShare == null ? null : Math.min(1, Math.max(0, Number(cloneShare) || 0)),
    worstChars: charsCost,
    cost: cost.totalCost,
    ttsCost: cost.ttsCost,
    infraCost: cost.infraCost,
    gross: round2(gross),
    grossRate: p.price > 0 ? Math.round((gross / p.price) * 1000) / 10 : 0,
    unit: unitPrice(p),
  };
}

/** 所有定价套餐的毛利表（按从低到高排） */
function marginTable(opts) {
  return PLANS.filter((p) => p.price > 0).map((p) => planMargin(p, opts));
}

/** 在线售卖闸门：既校验字数额度，也按直播时长折算可能的合成量；不计缓存收益和未知渠道成本。
 * 售卖审核最低毛利率（SALE_MIN_MARGIN）：按最坏情况（时长与字数都用满）核算。老板确认的 ¥3/小时、
 * 时长档 ¥3/小时（如 50 小时 ¥150）最坏成本 ¥129.90、毛利率约 13.4%，故门槛取 10%——
 * （月租 ¥150 不含时长，另行收取，不在此核算）
 * 低于 10% 不放行发码/购买，高于 10%（但低于 25%）按已确认的 ¥3/小时口径正常售卖。 */
const SALE_MIN_MARGIN = 0.1;

function saleSafety(pkg, opts = {}) {
  const price = Number(pkg && pkg.priceYuan);
  const hours = Number(pkg && pkg.liveHours);
  const chars = Number(pkg && pkg.ttsChars);
  const minMargin = opts.minMargin == null ? SALE_MIN_MARGIN : Number(opts.minMargin);
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(hours) || hours < 0 || !Number.isFinite(chars) || chars < 0 || !Number.isFinite(minMargin) || minMargin < 0 || minMargin >= 1) return { ok: false, reason: '套餐价格或额度无效' };
  const worstChars = Math.max(chars, Math.round(hours * charsPerHour()));
  const cost = costOf({ hours, chars: worstChars, model: opts.model || DEFAULT_MODEL });
  const minimumPrice = Math.ceil(cost.totalCost / (1 - minMargin) * 100) / 100;
  return { ok: price >= minimumPrice, price, minimumPrice, cost: cost.totalCost, worstChars, minMargin, reason: price >= minimumPrice ? '' : '套餐用满额度时低于最低毛利要求' };
}

/* ------------------------------------------------------------------ */
/* 报价单                                                              */
/* ------------------------------------------------------------------ */

/**
 * 按客户实际用量给出建议套餐与补价。
 * @param {object} q
 * @param {number} q.hours      每月需要播多少小时
 * @param {number} [q.chars]    每月预计合成字符（不传按时长折算）
 * @param {number} [q.voices]   需要几个音色
 * @param {number} [q.seats]    需要几个同时开播席位
 * @param {string} [q.model]
 */
function quote(q) {
  const o = q || {};
  const hours = Math.max(0, Number(o.hours) || 0);
  const chars = o.chars != null ? Math.max(0, Number(o.chars) || 0) : Math.round(hours * charsPerHour());
  const voices = Math.max(1, Number(o.voices) || 1);
  const seats = Math.max(1, Number(o.seats) || 1);
  const model = o.model || DEFAULT_MODEL;
  const cloneShare = o.cloneShare;

  // 逐档找第一个「三项都够」的套餐；试用版只对外免费，报价时跳过（不是可推荐的商务方案）
  let picked = null;
  for (const p of PLANS) {
    if (p.id === 'oem' || p.id === 'trial') continue;
    if (p.hours >= hours && p.chars >= chars && p.voices >= voices && p.seats >= seats) { picked = p; break; }
  }
  if (!picked) picked = PLANS.find((p) => p.id === 'flagship');

  // 旗舰也装不下 → 走定制（多席位/多场次），给出超量补价供销售折中
  const overflowHours = Math.max(0, hours - picked.hours);
  const overflowChars = Math.max(0, chars - picked.chars);
  const overageFee = round2(overflowHours * OVERAGE.perHour + (overflowChars / 10000) * OVERAGE.per10kChars);

  const cost = costOf({ hours, chars, model, cloneShare });
  const revenue = round2(picked.price + (picked.id === 'flagship' && (overflowHours || overflowChars) ? overageFee : 0));

  return {
    need: { hours, chars, voices, seats, model: cost.model, cloneShare: cloneShare == null ? null : Math.min(1, Math.max(0, Number(cloneShare) || 0)) },
    plan: { id: picked.id, name: picked.name, price: picked.price },
    fits: overflowHours === 0 && overflowChars === 0,
    overflow: { hours: overflowHours, chars: overflowChars, fee: overageFee },
    cost: cost.totalCost,
    revenue,
    gross: round2(revenue - cost.totalCost),
    grossRate: revenue > 0 ? Math.round(((revenue - cost.totalCost) / revenue) * 1000) / 10 : 0,
    /** 试用版没有收入，只有获客成本；商务报价永远从标准版起 */
    isPaid: picked.id !== 'trial',
    upgradeHint: overflowHours > 0 || overflowChars > 0
      ? '超出旗舰版额度，按超量价 +' + overageFee + ' 元，或走定制报价（多席位/私有部署）'
      : '',
  };
}

/** 人名币展示：元 → 「¥1,234」 */
function yuan(n) {
  const v = Math.round(Number(n) || 0);
  return '¥' + v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

module.exports = {
  CN_CHARS_PER_SEC, DUTY, INFRA_PER_HOUR, DEFAULT_MODEL, SYSTEM_MODEL, CLONE_MODEL, HANZI_BILLABLE, blendedRate,
  TTS_RATES, PLANS, OVERAGE, TRIAL_BUDGET,
  charsPerHour, planById, checkPlans, unitPrice, costOf, planMargin, marginTable, saleSafety, SALE_MIN_MARGIN, quote, yuan, round2,
};
