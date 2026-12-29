'use strict';
/* 审查修复 PR2：试用/服务到期可登录自救（只禁开播）+ PC 首登强制改密页可见。
 * 基于 PR1 本地成品；合并顺序 PR1 -> PR2（PR2 需 rebase 到 PR1 合并后的 main）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 19600 + (process.pid % 300);
const BASE = 'http://127.0.0.1:' + PORT;
const PW_ADMIN = 'Zx9#Qw7!mK2$vL';
const PW_TENANT_INIT = 'Jk6%Ty4!uM9#sD';
const PW_TENANT_NEW = 'Vb5#Nm8!qW2@eR';

let child = null;
let dataDir = '';
let adminToken = '';
let tenantId = '';
let tenantToken = '';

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

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-expired-login-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) break; } catch (e) { /* not up */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  const first = await login('admin', '123456');
  assert.equal(first.j.code, 200, JSON.stringify(first.j));
  await req('/api/change-password', { method: 'POST', token: first.data.token, body: { oldPassword: '123456', newPassword: PW_ADMIN } });
  adminToken = (await login('admin', PW_ADMIN)).data.token;

  const created = await req('/api/platform/tenants', {
    method: 'POST', token: adminToken,
    body: { name: '到期自救测试店', adminName: '店主', adminUsername: 'expiredshop1', adminPassword: PW_TENANT_INIT, plan: '试用', days: 14, demo: false },
  });
  assert.equal(created.j.code, 200, JSON.stringify(created.j));
  tenantId = created.data.id;
});
test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('首登强制改密：初始口令可登录且 mustChangePassword=true，bootstrap 被 4031 拦、改密接口放行', async () => {
  const l = await login('expiredshop1', PW_TENANT_INIT);
  assert.equal(l.j.code, 200, JSON.stringify(l.j));
  assert.equal(l.data.mustChangePassword, true);
  tenantToken = l.data.token;
  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(boot.j.code, 4031, '未改密 bootstrap 应被闸门拦（前端须先显示改密页而非先 reload）');
  const me = await req('/api/me', { token: tenantToken });
  assert.equal(me.j.code, 200);
  assert.equal(me.data.user.pwdMustChange, true);
  const ch = await req('/api/change-password', { method: 'POST', token: tenantToken, body: { oldPassword: PW_TENANT_INIT, newPassword: PW_TENANT_NEW } });
  assert.equal(ch.j.code, 200, JSON.stringify(ch.j));
  tenantToken = (await login('expiredshop1', PW_TENANT_NEW)).data.token;
  assert.ok(tenantToken);
});

test('试用到期：可登录（不再 402）、bootstrap 可看、开播被拦并引导兑换/联系开通', async () => {
  const grant = await req('/api/platform/grant', {
    method: 'POST', token: adminToken,
    body: { tenantId, addDays: -30, reason: 'PR2 测试造过期' },
  });
  assert.equal(grant.j.code, 200, JSON.stringify(grant.j));

  const l = await login('expiredshop1', PW_TENANT_NEW);
  assert.equal(l.j.code, 200, '过期商家必须能登录自救，实际: ' + JSON.stringify(l.j));
  assert.equal(l.data.tenant.expired, true);
  assert.equal(l.data.tenant.trialExpired, true);
  tenantToken = l.data.token;

  const me = await req('/api/me', { token: tenantToken });
  assert.equal(me.data.tenant.expired, true);
  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(boot.j.code, 200, '过期后应能进系统查看/兑换');
  const tasks = boot.data.liveTasks || [];
  assert.ok(tasks.length, '种子任务应存在');
  const start = await req('/api/action/startLiveTask', { method: 'POST', token: tenantToken, body: { id: tasks[0].id } });
  assert.notEqual(start.j.code, 200, '过期必须禁开播');
  assert.match(start.j.msg || '', /到期/);
  assert.match(start.j.msg || '', /兑换卡密|联系平台开通/);
});

test('过期商家兑换时长卡后恢复：有效期延后、登录不再过期、开播不再被到期闸门拦', async () => {
  const gen = await req('/api/action/generateCardKeys', {
    method: 'POST', token: adminToken,
    body: { count: 1, product: '直播时长', quota: 10, batch: 'PR2测试' },
  });
  assert.equal(gen.j.code, 200, JSON.stringify(gen.j));
  const code = gen.data.items[0].code;

  const rd = await req('/api/action/redeemCard', { method: 'POST', token: tenantToken, body: { code } });
  assert.equal(rd.j.code, 200, JSON.stringify(rd.j));
  assert.equal(rd.data.restored, true, '兑换应恢复有效期: ' + JSON.stringify(rd.data));
  assert.ok(rd.data.validUntil && new Date(rd.data.validUntil) > new Date());
  assert.match(rd.data.content || '', /有效期已恢复/);

  const me = await req('/api/me', { token: tenantToken });
  assert.equal(me.data.tenant.expired, false);
  const boot = await req('/api/bootstrap', { token: tenantToken });
  const start = await req('/api/action/startLiveTask', { method: 'POST', token: tenantToken, body: { id: boot.data.liveTasks[0].id } });
  assert.equal(start.j.code, 200, '兑换恢复后应可开播: ' + JSON.stringify(start.j));
  await req('/api/action/stopLiveTask', { method: 'POST', token: tenantToken, body: { id: boot.data.liveTasks[0].id } });
});

test('正式套餐服务到期：同样可登录、禁开播，兑换字数卡恢复', async () => {
  const grant = await req('/api/platform/grant', {
    method: 'POST', token: adminToken,
    body: { tenantId, plan: '标准', addDays: -90, reason: 'PR2 测试造服务过期' },
  });
  assert.equal(grant.j.code, 200, JSON.stringify(grant.j));
  const l = await login('expiredshop1', PW_TENANT_NEW);
  assert.equal(l.j.code, 200, JSON.stringify(l.j));
  assert.equal(l.data.tenant.expired, true);
  assert.equal(l.data.tenant.serviceExpired, true);
  tenantToken = l.data.token;
  const boot = await req('/api/bootstrap', { token: tenantToken });
  const start = await req('/api/action/startLiveTask', { method: 'POST', token: tenantToken, body: { id: boot.data.liveTasks[0].id } });
  assert.notEqual(start.j.code, 200);
  assert.match(start.j.msg || '', /服务已到期/);
  const gen = await req('/api/action/generateCardKeys', {
    method: 'POST', token: adminToken,
    body: { count: 1, product: '合成字数', quota: 50000, batch: 'PR2测试' },
  });
  const rd = await req('/api/action/redeemCard', { method: 'POST', token: tenantToken, body: { code: gen.data.items[0].code } });
  assert.equal(rd.j.code, 200, JSON.stringify(rd.j));
  assert.equal(rd.data.restored, true);
  const me = await req('/api/me', { token: tenantToken });
  assert.equal(me.data.tenant.expired, false);
});

test('前端：PC 首登改密先于 reload 显示且 appRoot 可见；过期引导 PC+H5 都有兑换/联系开通', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(!server.includes("code: 402"), '登录不得再 402 锁门外');
  // enter(): mustChange 判断必须在 await reload() 之前
  const enterFn = app.slice(app.indexOf('async function enter(d)'), app.indexOf('/* ---------------- 强制改密'));
  assert.ok(enterFn.indexOf('MUST_CHANGE') < enterFn.indexOf('await reload()'), 'enter 须先判改密再 reload');
  assert.match(enterFn, /renderForceChange\(\)/);
  // 4031 兜底：显示 appRoot、清 loginRoot
  assert.match(app, /j\.code === 4031\) \{[^}]*appRoot[^}]*renderForceChange/);
  // 刷新恢复：/api/me pwdMustChange 先判
  assert.match(app, /me\.user && me\.user\.pwdMustChange/);
  // 过期引导
  assert.match(app, /已到期.*开播已暂停|开播已暂停/);
  assert.match(app, /expiredRedeemBtn|输入兑换码/);
  assert.match(h5, /开播已暂停/);
  assert.match(h5, /输入兑换码/);
  // 开播到期报错触发引导弹窗（不只 toast）
  assert.match(app, /QUOTA_ERR_RE = \/[^/]*到期/);
  assert.match(h5, /QUOTA_ERR_RE = \/[^/]*到期/);
});
