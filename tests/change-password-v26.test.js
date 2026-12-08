/**
 * 改密补齐回归：平台入口对应的后端行为、代入租户改平台账号、审计脱敏、眼睛按钮静态覆盖。
 * 运行：node --test tests/change-password-v26.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { redactAuditValue, redactAuditText } = require('../lib/audit-redact');

const ROOT = path.join(__dirname, '..');
const PORT = 19500 + (process.pid % 400);
const BASE = 'http://127.0.0.1:' + PORT;

const PW_ADMIN_1 = 'Zx9#Qw7!mK2$vL';
const PW_ADMIN_2 = 'Hg8@Rt5!pN3#wQ';
const PW_TENANT_INIT = 'Jk6%Ty4!uM9#sD';
const PW_TENANT_RESET = 'Vb5#Nm8!qW2@eR';
const PW_SUB_INIT = 'Cf7$Gh3!jK6#lZ';
const PW_SUB_RESET = 'Ds4%Fh9!kM7#xP';

let child = null;
let dataDir = '';
let adminToken = '';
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
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

async function login(username, password) {
  return req('/api/login', { method: 'POST', body: { username, password } });
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-change-pwd-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  const first = await login('admin', '123456');
  assert.equal(first.j.code, 200, JSON.stringify(first.j));
  adminToken = first.data.token;

  // 故意走通用动作接口：这里曾经把 old/new 明文写进审计。
  const changed = await req('/api/action/changeOwnPassword', {
    method: 'POST', token: adminToken,
    body: { oldPassword: '123456', newPassword: PW_ADMIN_1, confirmPassword: PW_ADMIN_1 },
  });
  assert.equal(changed.j.code, 200, JSON.stringify(changed.j));

  const created = await req('/api/platform/tenants', {
    method: 'POST', token: adminToken,
    body: {
      name: '改密回归企业', adminName: '商户管理员', adminUsername: 'pwdtenant1',
      adminPassword: PW_TENANT_INIT, plan: '试用', days: 14, demo: false,
    },
  });
  assert.equal(created.j.code, 200, JSON.stringify(created.j));
  tenantId = created.data.id;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('审计脱敏：敏感键递归替换，普通字段保留', () => {
  assert.deepEqual(
    redactAuditValue({ oldPassword: 'a', nested: { adminPassword: 'b', title: '保留' }, list: [{ token: 'c' }] }),
    { oldPassword: '******', nested: { adminPassword: '******', title: '保留' }, list: [{ token: '******' }] },
  );
  assert.equal(redactAuditText('{"newPassword":"secret","name":"x"}'), '{"newPassword":"******","name":"x"}');
  assert.equal(redactAuditText('password=secret, ok'), 'password=******, ok');
});

test('平台超管改密成功后旧密码失效、新密码可登录', async () => {
  const oldLogin = await login('admin', '123456');
  assert.notEqual(oldLogin.j.code, 200);
  const newLogin = await login('admin', PW_ADMIN_1);
  assert.equal(newLogin.j.code, 200, JSON.stringify(newLogin.j));
  adminToken = newLogin.data.token;
});

test('代入租户时改的是平台账号，不误改商户管理员', async () => {
  const entered = await req('/api/platform/tenants/' + tenantId + '/enter', {
    method: 'POST', token: adminToken, body: {},
  });
  assert.equal(entered.j.code, 200, JSON.stringify(entered.j));
  const impersonateToken = entered.data.token;

  const me = await req('/api/me', { token: impersonateToken });
  assert.equal(me.j.code, 200, JSON.stringify(me.j));
  assert.equal(me.data.user.username, 'admin');
  assert.equal(me.data.user.impersonate, true);
  assert.equal(me.data.isPlatform, true);

  const changed = await req('/api/change-password', {
    method: 'POST', token: impersonateToken,
    body: { oldPassword: PW_ADMIN_1, newPassword: PW_ADMIN_2 },
  });
  assert.equal(changed.j.code, 200, JSON.stringify(changed.j));

  const platformOld = await login('admin', PW_ADMIN_1);
  assert.notEqual(platformOld.j.code, 200, '平台旧密码应失效');
  const platformNew = await login('admin', PW_ADMIN_2);
  assert.equal(platformNew.j.code, 200, JSON.stringify(platformNew.j));
  adminToken = platformNew.data.token;

  const tenantLogin = await login('pwdtenant1', PW_TENANT_INIT);
  assert.equal(tenantLogin.j.code, 200, '商户初始密码不应被代入改密误改: ' + JSON.stringify(tenantLogin.j));
  assert.equal(tenantLogin.data.mustChangePassword, true);
});

test('改密、重置、建号的审计不含明文密码', async () => {
  const resetTenant = await req('/api/platform/tenants/' + tenantId + '/reset-admin', {
    method: 'POST', token: adminToken, body: { password: PW_TENANT_RESET },
  });
  assert.equal(resetTenant.j.code, 200, JSON.stringify(resetTenant.j));

  const sub = await req('/api/platform/admins', {
    method: 'POST', token: adminToken,
    body: { username: 'pwdops1', password: PW_SUB_INIT, name: '改密运维', role: '平台运维', grants: [] },
  });
  assert.equal(sub.j.code, 200, JSON.stringify(sub.j));
  const resetSub = await req('/api/platform/admins/reset-password', {
    method: 'POST', token: adminToken, body: { id: sub.data.id, password: PW_SUB_RESET },
  });
  assert.equal(resetSub.j.code, 200, JSON.stringify(resetSub.j));

  // 再走一次通用动作改密的失败路径不会写成功审计；成功路径已在 before 覆盖。
  const audit = await req('/api/audit?limit=500', { token: adminToken });
  assert.equal(audit.j.code, 200, JSON.stringify(audit.j));
  const text = JSON.stringify(audit.data.items || []);
  for (const secret of ['123456', PW_ADMIN_1, PW_ADMIN_2, PW_TENANT_INIT, PW_TENANT_RESET, PW_SUB_INIT, PW_SUB_RESET]) {
    assert.ok(!text.includes(secret), '审计不得包含明文密码 ' + secret);
  }
  assert.ok(text.includes('******'), '通用动作审计应保留脱敏占位');
});

test('前端：平台入口、二次确认与眼睛按钮覆盖 PC/H5', () => {
  const index = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const appCss = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  const h5Css = fs.readFileSync(path.join(ROOT, 'public/css/h5.css'), 'utf8');

  assert.match(index, /id="changePasswordBtn"[^>]*>修改密码</);
  assert.match(app, /function openChangePasswordModal\(\)/);
  assert.match(app, /F\('confirmPassword', '再输一次', 'password'/);
  assert.match(app, /两次输入的新密码不一致/);
  assert.match(app, /function enhancePasswordFields\(root\)/);
  assert.match(app, /input\[type="password"\]/);
  assert.match(app, /F\('password','初始密码','password'\)/);
  assert.match(app, /F\('password','新密码','password'\)/);
  assert.match(appCss, /\.password-eye/);

  assert.match(h5, /function enhancePasswordFields\(root\)/);
  assert.match(h5, /id="fcNew2" type="password"/);
  assert.match(h5, /id="cpNew2" type="password"/);
  assert.match(h5, /\$\('#fcNew'\)\.value !== \$\('#fcNew2'\)\.value/);
  assert.match(h5, /\$\('#cpNew'\)\.value !== \$\('#cpNew2'\)\.value/);
  assert.match(h5, /id="ntPass" type="password"/);
  assert.match(h5Css, /\.password-eye/);
});
