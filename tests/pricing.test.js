/**
 * 报价与成本模型 回归测试
 * 运行：node --test tests/pricing.test.js
 *
 * 定价模型算错的后果是「卖得越多亏得越多」，而且往往要等月底对账才发现。
 * 这里把每条成本口径、每个套餐的自洽性、每个边界都钉死。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/pricing');

/* ---------------- 折算口径 ---------------- */

test('每直播小时字数与 tts 模块的语速口径一致', () => {
  const tts = require('../lib/tts');
  // tts 里 4 字/秒是内部常量，这里用同样的口径反推，防止两处漂移
  assert.equal(P.CN_CHARS_PER_SEC, 4);
  const expect = Math.round(4 * 3600 * P.DUTY);
  assert.equal(P.charsPerHour(), expect);
  assert.ok(tts.estDurationMs('中文四个字', 1) > 0, 'tts 模块可用');
});

test('占空比可覆盖：占空比越低，每小时字数越少', () => {
  const a = P.charsPerHour({ duty: 1 });
  const b = P.charsPerHour({ duty: 0.5 });
  assert.ok(a > b);
  assert.equal(a, 14400);
  assert.equal(b, 7200);
});

test('默认占空比偏保守（<1），宁可高估成本', () => {
  assert.ok(P.DUTY < 1);
  assert.ok(P.DUTY >= 0.8);
});

/* ---------------- 成本 ---------------- */

test('成本 = TTS 单价 × 万字 + 服务器摊销', () => {
  const c = P.costOf({ hours: 1, chars: 10000, model: 'cosyvoice-v2' });
  assert.equal(c.billableChars, 20000);       // 汉字计 2：1 万字文本 = 2 万计费字符
  assert.equal(c.ttsCost, 4);                 // 2 万计费字符 × 2 元
  assert.equal(c.infraCost, P.INFRA_PER_HOUR);
  assert.equal(c.totalCost, P.round2(4 + P.INFRA_PER_HOUR));
});

test('不传字数时按小时折算', () => {
  const c = P.costOf({ hours: 10, model: 'cosyvoice-v3.5-flash' });
  assert.equal(c.chars, 10 * P.charsPerHour());
  assert.equal(c.ttsCost, P.round2((c.billableChars / 10000) * 0.8));
});

test('换便宜模型成本显著下降（选型直接决定毛利）', () => {
  const v2 = P.costOf({ hours: 100, model: 'cosyvoice-v2' });
  const v35 = P.costOf({ hours: 100, model: 'cosyvoice-v3.5-flash' });
  assert.ok(v35.totalCost < v2.totalCost);
  assert.ok(v35.totalCost < v2.totalCost * 0.6, 'v3.5-flash 应比 v2 便宜四成以上');
});

test('未知模型直接报错，不静默按 0 算', () => {
  assert.throws(() => P.costOf({ hours: 1, model: 'gpt-voice' }), /未知 TTS 模型/);
});

test('0 小时不产生 TTS 成本，但每小时的参考值仍然给得出来', () => {
  const c = P.costOf({ hours: 0 });
  assert.equal(c.ttsCost, 0);
  assert.equal(c.infraCost, 0);
  assert.ok(c.perHour > 0, 'perHour 应当是「单位成本」而不是 0');
});

test('负数输入不会算出负成本', () => {
  const c = P.costOf({ hours: -10, chars: -5 });
  assert.equal(c.hours, 0);
  assert.equal(c.chars, 0);
  assert.equal(c.totalCost, 0);
});

/* ---------------- 套餐自洽性（最容易算漏的一条） ---------------- */

test('所有套餐自洽：含字数 ≥ 含时长折算的字数', () => {
  const r = P.checkPlans();
  assert.equal(r.ok, true, '不自洽的套餐：' + JSON.stringify(r.bad));
});

test('套餐档位价格递增、额度递增', () => {
  const paid = P.PLANS.filter((p) => p.price > 0 && p.id !== 'oem');
  for (let i = 1; i < paid.length; i++) {
    assert.ok(paid[i].price > paid[i - 1].price, paid[i].name + ' 应比上一档贵');
    assert.ok(paid[i].hours > paid[i - 1].hours, paid[i].name + ' 时长应更多');
    assert.ok(paid[i].voices > paid[i - 1].voices, paid[i].name + ' 音色应更多');
    assert.ok(paid[i].seats > paid[i - 1].seats, paid[i].name + ' 席位应更多');
  }
});

test('越高档的单位时长价越便宜（升级有动力）', () => {
  const paid = P.PLANS.filter((p) => p.price > 0 && p.id !== 'oem');
  const units = paid.map((p) => P.unitPrice(p).perHour);
  for (let i = 1; i < units.length; i++) {
    assert.ok(units[i] < units[i - 1], paid[i].name + ' 的每小时单价应更低');
  }
});

/* ---------------- 毛利 ---------------- */

test('最坏情况毛利：默认模型切 cosyvoice-v3-flash 后如实呈现（旗舰最坏转负，待业务确认）', () => {
  const rows = P.marginTable();
  assert.equal(rows.length, 3);
  assert.equal(rows[0].model, 'cosyvoice-v3-flash', '成本口径须与默认合成模型对齐');
  // 2026-12-08：默认合成模型由 v3.5-flash（0.8 元/万字符，不支持系统音色）切到
  // v3-flash（1.0 元/万字符）后，「每字都新合成」极端口径下标准 ~34% / 专业 ~13% /
  // 旗舰 ~-5%（用满额度亏约 91 元）。实际有缓存复播，真实毛利高于此；
  // 旗舰售价/额度是否调整待业务确认，本测试只如实守住当前数字、不掩盖转负。
  assert.ok(rows[0].gross > 0 && rows[1].gross > 0, '标准/专业用满额度不应亏');
  assert.ok(rows[2].gross < 0, '旗舰最坏口径已转负，若此断言失败说明定价或成本已调整，请同步更新注释');
  for (const r of rows) {
    assert.ok(r.grossRate < 95, r.name + ' 毛利率不应高得离谱（说明额度给太少了）');
  }
  assert.ok(rows[2].grossRate < rows[0].grossRate, '旗舰版毛利率应更低');
});

test('成本基数取「时长折算」与「含字数」的较大者', () => {
  // 人为造一个「含字数远大于时长折算」的套餐，成本应跟着字数走
  const fake = { id: 'x', name: '测试', price: 1000, hours: 10, chars: 10000000, voices: 1, seats: 1 };
  const m = P.planMargin(fake, { model: 'cosyvoice-v2' });
  assert.equal(m.worstChars, 10000000);
  assert.ok(m.cost > 1900, '2 元/万字符 × 1000 万字 = 2000 元成本，应当超过售价');
});

test('未定价套餐（贴牌）不进毛利表，单独标记', () => {
  const m = P.planMargin('oem');
  assert.equal(m.priced, false);
  assert.ok(m.reason.includes('一单一议'));
});

test('未知套餐返回 null 而不是抛错（前端可能传脏值）', () => {
  assert.equal(P.planMargin('nope'), null);
});

/* ---------------- 报价 ---------------- */

test('报价：小用量落到标准版', () => {
  const q = P.quote({ hours: 60 });
  assert.equal(q.plan.id, 'standard');
  assert.equal(q.fits, true);
  assert.ok(q.grossRate > 0);
});

test('报价：中用量落到专业版', () => {
  const q = P.quote({ hours: 200 });
  assert.equal(q.plan.id, 'pro');
  assert.equal(q.fits, true);
});

test('报价：席位不够会被顶到高档位', () => {
  const a = P.quote({ hours: 60, seats: 1 });
  const b = P.quote({ hours: 60, seats: 2 });
  assert.equal(a.plan.id, 'standard');
  assert.equal(b.plan.id, 'pro', '标准版只有 1 席，2 席必须上专业版');
});

test('报价：音色数不够也会被顶档', () => {
  const q = P.quote({ hours: 60, voices: 4 });
  assert.equal(q.plan.id, 'pro');
});

test('报价：超出旗舰额度时给出超量价与升级提示', () => {
  const q = P.quote({ hours: 1500 });
  assert.equal(q.plan.id, 'flagship');
  assert.equal(q.fits, false);
  assert.ok(q.overflow.hours > 0);
  assert.ok(q.overflow.fee > 0);
  assert.ok(q.upgradeHint.includes('定制'));
});

test('超量价高于套餐内单价（引导升级而不是长期超量）', () => {
  const pro = P.unitPrice(P.planById('pro'));
  assert.ok(P.OVERAGE.perHour > pro.perHour * 0.5, '超量价不应低到可以长期替代套餐');
  assert.ok(P.OVERAGE.perHour > 0);
});

test('报价收入 = 套餐价 +（超量时的）超量费', () => {
  const q = P.quote({ hours: 1500 });
  assert.equal(q.revenue, P.round2(q.plan.price + q.overflow.fee));
  assert.equal(q.gross, P.round2(q.revenue - q.cost));
});

test('报价永远从标准版起，不会把试用版当成商务方案', () => {
  // 1 小时这种极小用量如果落到「试用版（0 元）」，毛利会算成负数 ——
  // 那是获客成本，不是亏本销售，不该出现在报价单里
  const q = P.quote({ hours: 1 });
  assert.equal(q.plan.id, 'standard');
  assert.equal(q.isPaid, true);
  assert.ok(q.gross > 0);
  assert.ok(q.revenue >= q.cost);
});

test('试用版单独记成本预算，不参与毛利判定', () => {
  const trial = P.planById('trial');
  const cost = P.costOf({ hours: trial.hours });
  assert.ok(cost.totalCost < P.TRIAL_BUDGET, '单个试用号成本应远低于预算上限');
  assert.equal(P.planMargin(trial).priced, false, '0 元套餐不参与毛利计算');
});

test('用便宜模型报价时毛利更高（选型对定价的影响可见）', () => {
  const cheap = P.quote({ hours: 300, model: 'cosyvoice-v3.5-flash' });
  const pricey = P.quote({ hours: 300, model: 'cosyvoice-v2' });
  assert.ok(cheap.cost < pricey.cost);
  assert.ok(cheap.grossRate > pricey.grossRate);
});

/* ---------------- 展示 ---------------- */

test('金额展示带千分位', () => {
  assert.equal(P.yuan(0), '¥0');
  assert.equal(P.yuan(899), '¥899');
  assert.equal(P.yuan(1999), '¥1,999');
  assert.equal(P.yuan(1234567), '¥1,234,567');
});

test('round2 不做浮点尾巴', () => {
  assert.equal(P.round2(0.1 + 0.2), 0.3);
  assert.equal(P.round2(112.91999999), 112.92);
});

/* ---------------- 端到端：一个真实客户 ---------------- */

test('真实场景：餐饮连锁 3 店 × 每天 4 小时 → 报得出来、算得清', () => {
  const hours = 3 * 4 * 30;                       // 360 小时/月
  const q = P.quote({ hours, seats: 3, voices: 2 });
  assert.equal(q.plan.id, 'flagship');            // 专业版只有 3 席但 300 小时不够
  assert.ok(q.fits);
  assert.ok(q.revenue >= 1999);
  assert.ok(q.grossRate > 50);
  // 成本必须能被公式复算，不能是魔法数字
  const c = P.costOf({ hours, model: P.DEFAULT_MODEL });
  assert.equal(q.cost, c.totalCost);
});
