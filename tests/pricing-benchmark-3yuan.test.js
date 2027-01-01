'use strict';
/**
 * 定价基准回归（老板口径：月租 ¥150 不含时长，直播时长 ¥3/小时另购）：
 * 1. 纯函数：时长档统一 ¥3/小时，月租包 ¥150/0 小时/0 字，字数与时长自洽，
 *    saleSafety（10% 毛利下限）放行；旧四档（19.9/99/269/899）只在默认品牌未改动时自动迁移，
 *    OEM 自定义套餐不覆盖。
 * 2. 集成：真实 server —— 套餐目录 purchasable、手动关播按分钟扣到账面、余额耗尽自动关播并部分结算、
 *    rewriteScript 空原文不扣算力、余额求和无浮点尾巴。
 *
 * 运行：node --test tests/pricing-benchmark-3yuan.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const brandLib = require('../lib/brand');
const pricing = require('../lib/pricing');

const oldFullPackages = () => brandLib.DEFAULT_PACKAGES.map((p) => {
  const old = brandLib.LEGACY_DEFAULT_PACKAGES.find((x) => x.id === p.id);
  return Object.assign({}, p, { priceYuan: old.priceYuan, liveHours: old.liveHours });
});

/* -------------------- 纯函数口径 -------------------- */

test('租金不含时长：月/季/年租金档 0 小时/0 字，体验时长档 priceYuan = liveHours × 3', () => {
  assert.equal(brandLib.DEFAULT_PACKAGES.length, 4);
  for (const p of brandLib.DEFAULT_PACKAGES) {
    if (p.id === 'pkg_trial_plus') {
      assert.equal(p.priceYuan, p.liveHours * 3, p.id + ' 应为 ¥3/小时');
    } else {
      assert.equal(p.liveHours, 0, p.id + ' 租金档不含直播时长');
      assert.equal(p.ttsChars, 0, p.id + ' 租金档不含字数');
    }
  }
  const month = brandLib.DEFAULT_PACKAGES.find((p) => p.id === 'pkg_month_std');
  assert.equal(month.priceYuan, 150, '月租 ¥150');
  assert.equal(month.liveHours, 0, '月租不含直播时长（2027-01-01 老板确认）');
  assert.equal(month.ttsChars, 0, '字数随时长，月租不含字数');
  assert.equal(month.days, 30);
  assert.equal(month.compute, 200, '月租随赠算力 200（2027-01-01 由 800 改，防攒下 500 算力永久直播位）');
});

test('字数自洽：每档含字数 ≥ 时长 × 12240 字/小时，播满不先撞字数上限', () => {
  assert.equal(pricing.charsPerHour(), 12240);
  for (const p of brandLib.DEFAULT_PACKAGES) {
    assert.ok(p.ttsChars >= Math.round(p.liveHours * pricing.charsPerHour()),
      p.id + ' 字数应覆盖时长折算字数：' + p.ttsChars);
  }
});

test('售卖审核：四档全部通过 saleSafety（月租档 0 时长 0 字、成本 0）', () => {
  for (const p of brandLib.DEFAULT_PACKAGES) {
    const s = pricing.saleSafety(p);
    assert.equal(s.ok, true, p.id + ' 应可售：' + JSON.stringify(s));
  }
  const month = brandLib.DEFAULT_PACKAGES.find((p) => p.id === 'pkg_month_std');
  const s = pricing.saleSafety(month);
  assert.equal(s.cost, 0, '月租不含时长/字数，最坏成本为 0');
  assert.ok(s.minimumPrice <= 150, '最低售价应不高于 ¥150：' + s.minimumPrice);
  assert.equal(s.minMargin, 0.1);
  // 明显亏本价仍然拦得住
  assert.equal(pricing.saleSafety({ priceYuan: 100, liveHours: 50, ttsChars: 612000 }).ok, false);
});

test('超量价与基准一致：¥3/小时', () => {
  assert.equal(pricing.OVERAGE.perHour, 3);
});

test('存量迁移：默认品牌旧四档未改动 → 自动迁到新定价；改过/ OEM 套餐不覆盖', () => {
  const migrated = brandLib.effectivePackages({
    id: 'brand_default', code: 'default', packages: oldFullPackages(),
  });
  assert.deepEqual(migrated.map((p) => [p.priceYuan, p.liveHours]),
    brandLib.DEFAULT_PACKAGES.map((p) => [p.priceYuan, p.liveHours]));

  const customized = oldFullPackages().map((p, i) => (i === 1 ? Object.assign({}, p, { priceYuan: 88 }) : p));
  const kept = brandLib.effectivePackages({ id: 'brand_default', code: 'default', packages: customized });
  assert.equal(kept[1].priceYuan, 88, '默认品牌自己改过价（88）必须保留');
  assert.equal(kept[1].liveHours, 120);

  const oemSameOld = brandLib.effectivePackages({ id: 'brand_oem1', code: 'oem1', packages: oldFullPackages() });
  assert.deepEqual(oemSameOld.map((p) => p.priceYuan), [19.9, 99, 269, 899], 'OEM 品牌套餐绝不自动改价');

  const view = brandLib.publicBrandView({ id: 'brand_default', code: 'default', name: '智讯云播', packages: oldFullPackages() });
  assert.equal(view.packages[1].priceYuan, 150, 'publicBrandView 同样迁移，下发口径一致');
});

test('存量迁移：上一版默认四档（月度包赠 800 算力）未改动 → 迁到赠 200；改过算力不覆盖', () => {
  const previous = brandLib.DEFAULT_PACKAGES.map((p) => {
    const prev = brandLib.PREVIOUS_DEFAULT_PACKAGES.find((x) => x.id === p.id);
    return Object.assign({}, p, prev);
  });
  assert.equal(previous[1].compute, 800);
  const migrated = brandLib.effectivePackages({
    id: 'brand_default', code: 'default', packages: previous,
  });
  assert.equal(migrated[1].compute, 200, '存量月度包 800 算力应自动迁到 200');
  assert.deepEqual(migrated.map((p) => p.compute), [200, 200, 2500, 10000]);

  const customized = previous.map((p, i) => (i === 1 ? Object.assign({}, p, { compute: 500 }) : p));
  const kept = brandLib.effectivePackages({ id: 'brand_default', code: 'default', packages: customized });
  assert.equal(kept[1].compute, 500, '人工改过的算力必须保留');
});

test('存量迁移：上一版默认四档（月度包含 50 小时、赠 200）未改动 → 迁到月租 0 时长', () => {
  const previous2 = brandLib.DEFAULT_PACKAGES.map((p) => {
    const prev = brandLib.PREVIOUS2_DEFAULT_PACKAGES.find((x) => x.id === p.id);
    return Object.assign({}, p, prev);
  });
  assert.equal(previous2[1].liveHours, 50);
  const migrated = brandLib.effectivePackages({
    id: 'brand_default', code: 'default', packages: previous2,
  });
  assert.equal(migrated[1].priceYuan, 150);
  assert.equal(migrated[1].liveHours, 0, '存量含 50 小时的月度包应自动迁到月租不含时长');
  assert.equal(migrated[1].ttsChars, 0);
  assert.equal(migrated[1].compute, 200);
});

test('存量迁移：上一版默认四档（季/年含时长）未改动 → 迁到租金不含时长', () => {
  const previous3 = brandLib.DEFAULT_PACKAGES.map((p) => {
    const prev = brandLib.PREVIOUS3_DEFAULT_PACKAGES.find((x) => x.id === p.id);
    return Object.assign({}, p, prev);
  });
  assert.equal(previous3[2].liveHours, 150);
  assert.equal(previous3[3].liveHours, 600);
  const migrated = brandLib.effectivePackages({
    id: 'brand_default', code: 'default', packages: previous3,
  });
  assert.deepEqual(migrated.map((p) => p.liveHours), [20, 0, 0, 0]);
  assert.deepEqual(migrated.map((p) => p.priceYuan), [60, 150, 450, 1800]);
});

test('存量迁移：normalizeBrand 保存旧四档（默认品牌）落库为新定价', () => {
  const saved = brandLib.normalizeBrand({
    id: 'brand_default', code: 'default', name: '智讯云播', packages: oldFullPackages(),
  });
  assert.equal(saved.packages[1].priceYuan, 150);
  assert.equal(saved.packages[1].liveHours, 0, '月租不含时长，迁移后 0 小时');

  const storedOld = Object.assign({}, brandLib.defaultBrand(), { packages: oldFullPackages() });
  const resaved = brandLib.normalizeBrand({}, storedOld);
  assert.equal(resaved.packages[1].priceYuan, 150, '存量旧记录再保存一次也应迁到新价');
});

/* -------------------- 集成：真实 server -------------------- */

const PORT = 20900 + (process.pid % 180);
const BASE = 'http://127.0.0.1:' + PORT;
const PW_ADMIN_NEW = 'Zx9#Qw7!mK2$vL';

let child = null;
let dataDir = '';
let tenantToken = '';
let adminToken = '';
let tenantId = '';
let taskId = '';

async function req(p, { method = 'GET', token = '', body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}
const login = (u, p) => req('/api/login', { method: 'POST', body: { username: u, password: p } });
const balances = async () => (await req('/api/me', { token: tenantToken })).data.balances;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-price3h-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1',
      ZX_ALLOW_SELF_REGISTER: '1', LIVE_SCHEDULE_TICK_MS: '3600000', // 关掉真实调度器，本文件用 runScheduleTick 手动推进
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  let up = false;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch (e) { /* not up */ }
    await sleep(250);
  }
  assert.ok(up, 'server 应启动');

  const reg = await req('/api/register', {
    method: 'POST',
    body: { companyName: '三元一小时测试企业', username: 'price3h1', password: 'Kx9!mP4#qL7$vR' },
  });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  tenantId = reg.data.tenant.id;
  assert.ok(tenantId);

  const first = await login('admin', '123456');
  assert.equal(first.j.code, 200, JSON.stringify(first.j));
  await req('/api/change-password', { method: 'POST', token: first.data.token, body: { oldPassword: '123456', newPassword: PW_ADMIN_NEW } });
  adminToken = (await login('admin', PW_ADMIN_NEW)).data.token;

  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(boot.j.code, 200, JSON.stringify(boot.j));
  assert.ok((boot.data.liveTasks || []).length, '注册应预置示例直播任务');
  taskId = boot.data.liveTasks[0].id;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成：套餐目录 ¥150 月租（0 时长）可售，四档 purchasable，时长档单价 ¥3/小时', async () => {
  const pay = await req('/api/pay/packages', { token: tenantToken });
  assert.equal(pay.j.code, 200, JSON.stringify(pay.j));
  assert.equal(pay.data.packages.length, 4);
  for (const p of pay.data.packages) {
    assert.equal(p.purchasable, true, p.id + ' 应可购买：' + JSON.stringify(p));
    if (p.id === 'pkg_trial_plus') {
      assert.equal(p.priceYuan, p.liveHours * 3, p.id + ' 单价应为 ¥3/小时');
    } else {
      assert.equal(p.liveHours, 0, p.id + ' 租金档不含时长');
    }
  }
  const month = pay.data.packages.find((p) => p.id === 'pkg_month_std');
  assert.equal(month.priceYuan, 150);
  assert.equal(month.liveHours, 0, '月租不含时长');
  assert.equal(month.ttsChars, 0);

  const brand = await req('/api/brand');
  assert.equal(brand.data.packages[1].priceYuan, 150, '公开品牌视图月租同样 ¥150');
});

test('集成：rewriteScript 空原文直接报错且不扣算力（校验在扣费之前）', async () => {
  const before = await balances();
  const r = await req('/api/action/rewriteScript', { method: 'POST', token: tenantToken, body: { content: '   ' } });
  assert.notEqual(r.j.code, 200);
  assert.match(r.j.msg || '', /请先粘贴/);
  const after = await balances();
  assert.equal(after['算力'], before['算力'], '空原文不应扣算力');
});

test('集成：手动关播按 1 分钟最小计费单位扣 0.02 小时，余额精确入账', async () => {
  const before = await balances();
  assert.equal(before['直播时长'], 2, '试用赠送 2 小时');
  const start = await req('/api/action/startLiveTask', { method: 'POST', token: tenantToken, body: { id: taskId } });
  assert.equal(start.j.code, 200, '开播失败: ' + JSON.stringify(start.j));
  await sleep(80);
  const stop = await req('/api/action/stopLiveTask', { method: 'POST', token: tenantToken, body: { id: taskId } });
  assert.equal(stop.j.code, 200, '关播失败: ' + JSON.stringify(stop.j));
  assert.equal(stop.data.balance, 1.98, '2 − 0.02（不足 1 分钟按 1 分钟）');
  assert.equal(stop.data.session.status, '已结算');
  assert.equal(stop.data.session.billedHours, 0.02);
  assert.equal(stop.data.session.unpaidHours, 0);
});

test('集成：余额耗尽自动关播，只扣到余额为 0，未付部分记部分结算', async () => {
  // 把账面余额压到 0.5 小时（当前 1.98，平台调 −1.48）
  const grant = await req('/api/platform/grant', {
    method: 'POST', token: adminToken,
    body: { tenantId, grants: { hours: -1.48 }, reason: '定价基准测试造低余额' },
  });
  assert.equal(grant.j.code, 200, JSON.stringify(grant.j));
  assert.equal((await balances())['直播时长'], 0.5);

  const start = await req('/api/action/startLiveTask', { method: 'POST', token: tenantToken, body: { id: taskId } });
  assert.equal(start.j.code, 200, '开播失败: ' + JSON.stringify(start.j));

  // 把时间快进 61 分钟再跑一次调度：已播 1.02 小时 > 余额 0.5，应自动关播并部分结算
  const tick = await req('/api/action/runScheduleTick', {
    method: 'POST', token: tenantToken,
    body: { at: new Date(Date.now() + 61 * 60000).toISOString() },
  });
  assert.equal(tick.j.code, 200, '调度失败: ' + JSON.stringify(tick.j));
  assert.ok(tick.data.count >= 1, '调度应至少执行 1 个动作（耗尽自动关播）');

  const boot = await req('/api/bootstrap', { token: tenantToken });
  const task = (boot.data.liveTasks || []).find((x) => x.id === taskId);
  assert.notEqual(task.status, '直播中', '余额耗尽后任务应已自动关播，实际: ' + task.status);
  const sess = (boot.data.liveSessions || [])[0];
  assert.ok(sess, '应生成场次记录');
  assert.equal(sess.status, '部分结算', '超出余额的部分必须明示，不能假装已结算');
  assert.equal(sess.hours, 1.02, '实际已播 61 分钟折 1.02 小时');
  assert.equal(sess.billedHours, 0.5, '只扣账面余额 0.5 小时');
  assert.equal(sess.unpaidHours, 0.52, '未付 0.52 小时须记录可查');
  assert.match(sess.note || '', /未扣/);

  assert.equal((await balances())['直播时长'], 0, '余额应扣到 0，不得为负、不得原样留回');

  const again = await req('/api/action/startLiveTask', { method: 'POST', token: tenantToken, body: { id: taskId } });
  assert.notEqual(again.j.code, 200, '余额为 0 应禁止再次开播');
  assert.match(again.j.msg || '', /余额为 0/);
});

test('集成：余额求和清洗浮点尾巴（0.1 × 3 = 精确 0.3）', async () => {
  for (let i = 0; i < 3; i++) {
    const g = await req('/api/platform/grant', {
      method: 'POST', token: adminToken,
      body: { tenantId, grants: { hours: 0.1 }, reason: '浮点尾巴测试' },
    });
    assert.equal(g.j.code, 200, JSON.stringify(g.j));
  }
  assert.equal((await balances())['直播时长'], 0.3, '不得出现 0.30000000000000004 之类尾巴');
});
