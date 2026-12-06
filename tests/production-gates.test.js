/**
 * 正式使用就绪 · 三道生产闸门回归测试（2026-12-05）
 * 1) 沙箱模拟核销默认禁止：租户点「模拟付款」被拒；平台管理员在 OEM 页显式开启后可用，开关变更记审计。
 * 2) 自助注册平台开关默认关：POST /api/register 拒绝、/api/brand 标 allowSelfRegister=false；
 *    开启后恢复试用开通，开关变更记审计；平台人工开户不受影响。
 * 3) 重置演示数据仅平台超管：租户管理员调用 403；平台超管（impersonate 进入租户）可执行；
 *    前端 PC/H5 按钮均按 isPlatform 门控（静态断言）。
 * 运行：node --test tests/production-gates.test.js（临时拉起 server，数据在 /tmp，不带 ZX_ALLOW_SELF_REGISTER）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 19960 + (process.pid % 15);
const BASE = 'http://127.0.0.1:' + PORT;

let child = null;
let dataDir = '';
let adminToken = '';
let tenantToken = '';
let tenantId = '';

async function req(p, { method = 'GET', token = '', body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch (e) { /* not up yet */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

async function loginFresh(username, initialPassword, newPassword) {
  const login = await req('/api/login', { method: 'POST', body: { username, password: initialPassword } });
  assert.equal(login.j.code, 200, username + ' 登录失败: ' + JSON.stringify(login.j));
  if (login.data && login.data.mustChangePassword) {
    const chg = await req('/api/change-password', { method: 'POST', token: login.data.token, body: { oldPassword: initialPassword, newPassword } });
    assert.equal(chg.j.code, 200, username + ' 改密失败: ' + JSON.stringify(chg.j));
    const relogin = await req('/api/login', { method: 'POST', body: { username, password: newPassword } });
    assert.equal(relogin.j.code, 200, username + ' 改密后重登失败');
    return relogin.data.token;
  }
  return login.data.token;
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-prod-gates-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  adminToken = await loginFresh('admin', '123456', 'Adm!n2026xYz9');
  assert.ok(adminToken);

  // 人工模式开户：平台建租户（自助注册关时仍可用）
  const created = await req('/api/platform/tenants', {
    method: 'POST', token: adminToken,
    body: { name: '生产闸门回归测试企业', adminUsername: 'gateadmin1', adminPassword: 'Gate!2026xYz9', plan: '标准' },
  });
  assert.equal(created.j.code, 200, '平台开户失败: ' + JSON.stringify(created.j));
  tenantId = created.data.id;
  assert.ok(tenantId);

  tenantToken = await loginFresh('gateadmin1', 'Gate!2026xYz9', 'Gate!2026xYz9b');
  assert.ok(tenantToken);
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('自助注册默认关：register 拒绝、brand 标 false、开关 GET 为 false', async () => {
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '闸门自助企业', username: 'gatejoin1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.status, 403, '默认应拒绝自助注册: ' + JSON.stringify(reg.j));
  assert.match(String(reg.j.msg || ''), /关闭自助注册/);

  const brand = await req('/api/brand');
  assert.equal(brand.data.allowSelfRegister, false, '登录页据此隐藏免费开通入口');

  const hk = await req('/api/platform/hosted-keys', { token: adminToken });
  assert.equal(hk.data.allowSelfRegister, false, '开关默认应为关');
});

test('注册入口口径一致：未登录/已登录 brand、/api/me、bootstrap、登录体都带同一个开关', async () => {
  // 回归背景：以前只有「未登录 GET /api/brand」挂 allowSelfRegister，
  // 已登录 brand / /api/me / bootstrap.__ctx.brand / 登录返回体都是裸 publicBrandView()；
  // 前端又写 `!(BRAND.allowSelfRegister === false)`，字段缺失即视为「允许」，
  // 于是同一个 APP 的注册入口有时有、有时没有（取决于品牌快照来自哪个接口）。
  const anon = await req('/api/brand');
  assert.equal(anon.data.allowSelfRegister, false);
  assert.equal(anon.data.maintenance, false);

  const authedBrand = await req('/api/brand', { token: adminToken });
  assert.equal(authedBrand.data.allowSelfRegister, false, '已登录 brand 必须同口径');

  const me = await req('/api/me', { token: adminToken });
  assert.equal(me.data.brand.allowSelfRegister, false, '/api/me 的 brand 必须带开关');

  const boot = await req('/api/bootstrap', { token: adminToken });
  assert.ok(boot.data.__ctx && boot.data.__ctx.brand, 'bootstrap 应含 __ctx.brand');
  assert.equal(boot.data.__ctx.brand.allowSelfRegister, false, 'bootstrap.__ctx.brand 必须带开关');

  const bootBrand = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(bootBrand.data.__ctx.brand.allowSelfRegister, false, '租户视角也必须同口径');

  const relogin = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'Adm!n2026xYz9' } });
  assert.equal(relogin.j.code, 200);
  assert.equal(relogin.data.brand.allowSelfRegister, false, '登录返回体应直接带品牌与开关，前端无需再赌一次请求');
});

test('开自助注册：可注册试用、brand 标 true、记审计；关回去再拒绝', async () => {
  const on = await req('/api/platform/hosted-keys', { method: 'POST', token: adminToken, body: { allowSelfRegister: true } });
  assert.equal(on.j.code, 200, '开开关失败: ' + JSON.stringify(on.j));
  assert.equal(on.data.allowSelfRegister, true);

  const brand = await req('/api/brand');
  assert.equal(brand.data.allowSelfRegister, true);

  const me = await req('/api/me', { token: adminToken });
  assert.equal(me.data.brand.allowSelfRegister, true, '开关打开后登录态品牌也要同步为 true');

  const reg = await req('/api/register', { method: 'POST', body: { companyName: '闸门自助企业', username: 'gatejoin1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.j.code, 200, '开启后应可注册: ' + JSON.stringify(reg.j));
  assert.ok(reg.data.token, '注册成功应发 token');
  assert.equal(reg.data.brand.allowSelfRegister, true, '注册返回体给新租户的品牌也要带开关');

  const off = await req('/api/platform/hosted-keys', { method: 'POST', token: adminToken, body: { allowSelfRegister: false } });
  assert.equal(off.data.allowSelfRegister, false);
  const reg2 = await req('/api/register', { method: 'POST', body: { companyName: '闸门自助企业二', username: 'gatejoin2', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg2.status, 403, '关回去应再拒绝');

  const audit = await req('/api/audit?limit=200', { token: adminToken });
  assert.match(JSON.stringify(audit.data || []), /自助注册开关/, '开关变更应记审计');
});

test('前端开关判断是白名单：品牌缺失/字段缺失时不得冒出注册入口', () => {
  // 静态守住这次的根因：`!(BRAND.allowSelfRegister === false)` 这种「字段缺失即放行」
  // 的写法，会让注册入口在品牌没回来的一瞬间闪出来，用户看到的就是时有时无。
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  // 只看非注释行：注释里保留「以前的写法」做说明是允许的
  const codeOnly = (src) => src.split('\n').filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l)).join('\n');
  for (const [name, src] of [['app.js', app], ['h5.js', h5]]) {
    const code = codeOnly(src);
    assert.ok(!/allowSelfRegister\s*===\s*false/.test(code), name + ' 不应再用「=== false 才隐藏」的反向判断');
    assert.match(code, /allowSelfRegister\s*===\s*true/, name + ' 应改成只有明确 true 才显示');
    assert.match(code, /maintenance/, name + ' 判断里要带维护模式');
  }
});

test('模拟付款默认拒绝：mockAllowed=false，租户确认被 403 且订单不入账', async () => {
  const pkgs = await req('/api/pay/packages', { token: tenantToken });
  assert.equal(pkgs.j.code, 200, '拉套餐失败: ' + JSON.stringify(pkgs.j));
  assert.equal(pkgs.data.pay.mockAllowed, false, '默认不应允许模拟核销');
  const pkg = (pkgs.data.packages || [])[0];
  assert.ok(pkg && pkg.id, '应有可下单套餐');

  const ord = await req('/api/pay/orders', { method: 'POST', token: tenantToken, body: { packageId: pkg.id } });
  assert.equal(ord.j.code, 200, '下单失败: ' + JSON.stringify(ord.j));
  const orderNo = ord.data.order.orderNo;
  assert.equal(ord.data.pay.mockAllowed, false);

  const confirm = await req('/api/pay/mock/confirm', { method: 'POST', token: tenantToken, body: { orderNo } });
  assert.equal(confirm.status, 403, '默认应拒绝模拟付款: ' + JSON.stringify(confirm.j));
  assert.match(String(confirm.j.msg || ''), /未开启沙箱演示核销/);

  const orders = await req('/api/pay/orders', { token: tenantToken });
  const hit = (orders.data.items || []).find((o) => o.orderNo === orderNo);
  assert.ok(hit && hit.status !== 'paid', '被拒后订单不应入账');
});

test('开沙箱核销：模拟付款可用并入账、记审计；关回去再拒绝', async () => {
  const on = await req('/api/pay/config', { method: 'POST', token: adminToken, body: { payMockEnabled: true } });
  assert.equal(on.j.code, 200, '开沙箱核销失败: ' + JSON.stringify(on.j));
  const cfg = await req('/api/pay/config', { token: adminToken });
  assert.equal(cfg.data.payMockEnabled, true);
  assert.equal(cfg.data.mockAllowed, true);

  const pkgs = await req('/api/pay/packages', { token: tenantToken });
  const pkg = (pkgs.data.packages || [])[0];
  const ord = await req('/api/pay/orders', { method: 'POST', token: tenantToken, body: { packageId: pkg.id } });
  const orderNo = ord.data.order.orderNo;
  const confirm = await req('/api/pay/mock/confirm', { method: 'POST', token: tenantToken, body: { orderNo } });
  assert.equal(confirm.j.code, 200, '开启后模拟付款应可用: ' + JSON.stringify(confirm.j));
  const orders = await req('/api/pay/orders', { token: tenantToken });
  const hit = (orders.data.items || []).find((o) => o.orderNo === orderNo);
  assert.ok(hit && hit.status === 'paid', '开启后应入账');

  const off = await req('/api/pay/config', { method: 'POST', token: adminToken, body: { payMockEnabled: false } });
  assert.equal(off.j.code, 200);
  const ord2 = await req('/api/pay/orders', { method: 'POST', token: tenantToken, body: { packageId: pkg.id } });
  const confirm2 = await req('/api/pay/mock/confirm', { method: 'POST', token: tenantToken, body: { orderNo: ord2.data.order.orderNo } });
  assert.equal(confirm2.status, 403, '关回去应再拒绝');

  const audit = await req('/api/audit?limit=300', { token: adminToken });
  assert.match(JSON.stringify(audit.data || []), /沙箱模拟核销开关/, '开关变更应记审计');
});

test('重置演示数据：租户管理员 403，平台超管可执行；前端按钮按 isPlatform 门控', async () => {
  const denied = await req('/api/action/resetDemo', { method: 'POST', token: tenantToken, body: {} });
  assert.equal(denied.status, 403, '租户管理员不应能重置演示数据: ' + JSON.stringify(denied.j));
  assert.match(String(denied.j.msg || ''), /平台超管/);

  const enter = await req('/api/platform/tenants/' + tenantId + '/enter', { method: 'POST', token: adminToken, body: {} });
  assert.equal(enter.j.code, 200, '进入租户失败: ' + JSON.stringify(enter.j));
  const ok = await req('/api/action/resetDemo', { method: 'POST', token: enter.data.token, body: {} });
  assert.equal(ok.j.code, 200, '平台超管应可重置: ' + JSON.stringify(ok.j));

  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.match(appJs, /isPlatform\(\) \? '<button id="btnReset"/, 'PC 重置按钮应仅平台超管渲染');
  const h5Js = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.match(h5Js, /STATE\.ctx\.isPlatform\) \? `<button class="m-btn sm" id="mineResetDemoBtn"/, 'H5 重置按钮应仅平台超管渲染');
});
