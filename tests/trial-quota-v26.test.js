/**
 * 试用额度收紧（2026-12-08 用户确认）：
 * 新用户试用 = 14 天 + 2 小时直播时长 + 3 万合成字数 + 50 算力（只够克隆 1 个音色）
 * + 100 点数 + 1 个开箱已激活的试用直播位。只影响新开通租户，存量额度不动。
 *
 * 同时钉住两个开通路径的演示数据行为：
 * - H5 平台超管开通新企业：默认干净开通，不再硬编码 demo:true 带假流水
 * - PC 平台开通：选「带演示数据（用于演示）」时判断必须为 true（以前判断以「演示」开头永远 false）
 *
 * 运行：node --test tests/trial-quota-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const brand = require('../lib/brand');
const pricing = require('../lib/pricing');

test('试用默认值：2 小时 / 3 万字 / 50 算力 / 100 点数 / 14 天', () => {
  assert.deepEqual(brand.DEFAULT_TRIAL, {
    days: 14, liveHours: 2, ttsChars: 30000, compute: 50, points: 100,
  });
  assert.deepEqual(brand.defaultBrand().trial, brand.DEFAULT_TRIAL);
});

test('试用账本：四项赠送数值与口径一致，事由均为试用赠送', () => {
  let n = 0;
  const ledgers = brand.trialLedgersFor(brand.defaultBrand(), () => 'id-' + (++n), '2026-12-08T00:00:00.000Z');
  const byType = {};
  for (const l of ledgers) {
    assert.equal(l.direction, '收入');
    assert.equal(l.bizType, '赠送');
    assert.match(l.reason, /^新用户试用赠送/);
    byType[l.type] = l.amount;
  }
  assert.deepEqual(byType, { '直播时长': 2, '合成字数': 30000, '算力': 50, '点数': 100 });
});

test('pricing 试用版与品牌试用口径一致（2 小时 / 3 万字 / 1 音色 / 1 席位）', () => {
  const trial = pricing.PLANS.find((p) => p.id === 'trial');
  assert.ok(trial, '应有试用版套餐定义');
  assert.equal(trial.hours, brand.DEFAULT_TRIAL.liveHours);
  assert.equal(trial.chars, brand.DEFAULT_TRIAL.ttsChars);
  assert.equal(trial.voices, 1);
  assert.equal(trial.seats, 1);
});

test('H5 开通新企业：默认干净开通，不传 demo，按钮不再写带演示数据', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const start = h5.indexOf('function openCreateTenantSheet(');
  assert.ok(start >= 0, 'h5.js 应有 openCreateTenantSheet');
  const seg = h5.slice(start, h5.indexOf('底部导航与 PC 侧边演示控制台事件绑定', start));
  assert.ok(seg.includes('/api/platform/tenants'), '开通应走平台租户接口');
  assert.ok(!/demo\s*:/.test(seg), 'H5 开通不应再传 demo（干净开通，不带演示假流水）');
  assert.ok(!seg.includes('带演示数据'), '按钮文案不应再写带演示数据');
  assert.ok(seg.includes('立即开通'), '按钮应为立即开通');
});

test('PC 开通：演示数据判断修对，默认仍是空数据（正式使用）', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.ok(app.includes("demo: '空数据（正式使用）'"), 'PC 开通默认应为空数据（正式使用）');
  assert.ok(
    app.includes("String(v.demo).indexOf('带演示数据') === 0"),
    '选「带演示数据（用于演示）」时 demo 判断应为 true'
  );
  assert.ok(
    !app.includes("String(v.demo).indexOf('演示') === 0"),
    '旧判断以「演示」开头永远 false，不应再出现'
  );
});

test('品牌保存不再把试用算力写死 500（保留品牌原配置，新品牌默认 50）', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.ok(!app.includes('compute: 500, points: 100'), '不应再硬编码试用算力 500');
  assert.ok(app.includes('compute: tr.compute != null ? tr.compute : 50'), '应保留品牌原试用算力配置');
});

test('服务端试用直播位：开箱已激活且已落章，激活不二次发放', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const start = server.indexOf('base.liveSeats = [');
  assert.ok(start >= 0, 'blankTenantData 应预置直播位');
  const seg = server.slice(start, start + 900);
  assert.ok(seg.includes("status: '已激活'"), '试用直播位开箱应为已激活');
  assert.ok(seg.includes('settledAt: now()'), '试用直播位应已落章，activateSeat 走幂等不二次发放');
  assert.ok(seg.includes('hours: trialHours'), '试用席位配额应与试用时长一致');
});
