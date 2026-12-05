/**
 * 租户自配 TTS Key 平台开关回归测试（2026-12-04）
 * 平台统一扣分口径：开关默认关 → resolveTenantTtsSettings 忽略租户自配、强制走平台池，
 * /api/me 标 ttsTenantKeyLocked=true；开关开 → 恢复租户自配优先。开关变更记审计。
 * 运行：node --test tests/tenant-tts-key-switch.test.js（临时拉起 server，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 19980 + (process.pid % 15);
const BASE = 'http://127.0.0.1:' + PORT;

let child = null;
let dataDir = '';
let adminToken = '';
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

const POOL_BODY = {
  aiProvider: 'local', aiBaseUrl: '', aiModel: '', aiApiKey: '',
  ttsProvider: 'aliyun', ttsModel: 'cosyvoice-v3.5-flash', ttsBaseUrl: '',
  ttsApiKey: 'sk-pool-fake-key-for-test', ttsVoice: 'longxiaochun', voiceCloneTargetModel: 'cosyvoice-v2',
};

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-tts-switch-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  const login = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
  assert.equal(login.j.code, 200, '平台超管登录失败: ' + JSON.stringify(login.j));
  const chg = await req('/api/change-password', { method: 'POST', token: login.data.token, body: { oldPassword: '123456', newPassword: 'Adm!n2026xYz9' } });
  assert.equal(chg.j.code, 200, '改密失败: ' + JSON.stringify(chg.j));
  const relogin = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'Adm!n2026xYz9' } });
  adminToken = relogin.data.token;
  assert.ok(adminToken);

  const reg = await req('/api/register', { method: 'POST', body: { companyName: 'TTS开关回归测试企业', username: 'ttsswitch1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;

  // 平台池配好 TTS；租户自配一份自己的 TTS
  const pool = await req('/api/platform/hosted-keys', { method: 'POST', token: adminToken, body: POOL_BODY });
  assert.equal(pool.data.ttsReady, true, '平台池应配好: ' + JSON.stringify(pool.j));
  const own = await req('/api/saveSettings', { method: 'POST', token: tenantToken, body: { ttsProvider: 'aliyun', ttsModel: 'cosyvoice-v3-flash', ttsApiKey: 'sk-tenant-own-key-for-test', ttsVoice: 'longshu' } });
  assert.equal(own.j.code, 200, '租户自配保存失败: ' + JSON.stringify(own.j));
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('默认关：租户自配被忽略、强制走平台池，me 标 locked', async () => {
  const hk = await req('/api/platform/hosted-keys', { token: adminToken });
  assert.equal(hk.data.allowTenantTtsKey, false, '开关默认应为关');
  const me = await req('/api/me', { token: tenantToken });
  assert.equal(me.data.ttsSourceMode, 'platform', '关时应走平台池而非租户自配');
  assert.equal(me.data.ttsTenantKeyLocked, true, '关时应标 locked');
  // 已存的自配配置保留不删（bootstrap 里仍能看到自配 provider）
  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(boot.data.settings.ttsProvider, 'aliyun', '自配配置应保留');
});

test('开：恢复租户自配优先；关回去又走平台池；开关变更记审计', async () => {
  const on = await req('/api/platform/hosted-keys', { method: 'POST', token: adminToken, body: { ...POOL_BODY, allowTenantTtsKey: true } });
  assert.equal(on.j.code, 200, '开开关失败: ' + JSON.stringify(on.j));
  assert.equal(on.data.allowTenantTtsKey, true);
  const meOn = await req('/api/me', { token: tenantToken });
  assert.equal(meOn.data.ttsSourceMode, 'tenant', '开时应恢复租户自配优先');
  assert.equal(meOn.data.ttsTenantKeyLocked, false);

  const off = await req('/api/platform/hosted-keys', { method: 'POST', token: adminToken, body: { ...POOL_BODY, allowTenantTtsKey: false } });
  assert.equal(off.data.allowTenantTtsKey, false);
  const meOff = await req('/api/me', { token: tenantToken });
  assert.equal(meOff.data.ttsSourceMode, 'platform', '关回去应再走平台池');
  assert.equal(meOff.data.ttsTenantKeyLocked, true);

  const audit = await req('/api/audit?limit=200', { token: adminToken });
  const text = JSON.stringify(audit.data || []);
  assert.match(text, /租户自配TTS开关/, '开关变更应记审计');
});
