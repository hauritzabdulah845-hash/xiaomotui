/**
 * 平台托管密钥池回归测试（2026-12-04）：impersonate 上下文写错租户 bug
 * 根因：管理员「进入租户查看」时 dataTenant=被查看租户，hosted-keys/brands/pay 接口
 * 按当前上下文读写 → 密钥写进租户而非平台池 → 全站提示「未配置 TTS」。
 * 修复：平台接口强制 PLATFORM_TENANT 上下文读写。
 * 运行：node --test tests/platform-hosted-keys.test.js（临时拉起 server，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 19900 + (process.pid % 80);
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

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-hosted-keys-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  // 平台超管登录并改掉初始密码
  const login = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
  assert.equal(login.j.code, 200, '平台超管登录失败: ' + JSON.stringify(login.j));
  const chg = await req('/api/change-password', { method: 'POST', token: login.data.token, body: { oldPassword: '123456', newPassword: 'Adm!n2026xYz9' } });
  assert.equal(chg.j.code, 200, '改密失败: ' + JSON.stringify(chg.j));
  const relogin = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'Adm!n2026xYz9' } });
  adminToken = relogin.data.token;
  assert.ok(adminToken);

  // 注册普通租户
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '密钥池回归测试企业', username: 'hostedtenant1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  tenantId = reg.data.tenant.id;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

const SAVE_BODY = {
  aiProvider: 'local', aiBaseUrl: '', aiModel: '', aiApiKey: '',
  ttsProvider: 'aliyun', ttsModel: 'cosyvoice-v3.5-flash', ttsBaseUrl: '',
  ttsApiKey: 'sk-test-fake-key-0001', ttsVoice: 'longxiaochun', voiceCloneTargetModel: 'cosyvoice-v2',
};

test('正常平台上下文保存：平台池生效，普通租户走 platform 模式', async () => {
  const before = await req('/api/platform/hosted-keys', { token: adminToken });
  assert.equal(before.data.ttsReady, false);
  const post = await req('/api/platform/hosted-keys', { method: 'POST', token: adminToken, body: SAVE_BODY });
  assert.equal(post.data.ttsReady, true, '保存后 ttsReady 应为 true');
  const after = await req('/api/platform/hosted-keys', { token: adminToken });
  assert.equal(after.data.ttsReady, true);
  assert.equal(after.data.ttsApiKey, '******');
  const meta = await req('/api/me', { token: tenantToken });
  assert.equal(meta.data.ttsConfigured, true);
  assert.equal(meta.data.ttsSourceMode, 'platform');
});

test('回归：impersonate（进入租户查看）状态保存必须写进平台池而非该租户', async () => {
  const enter = await req('/api/platform/tenants/' + tenantId + '/enter', { method: 'POST', token: adminToken, body: {} });
  assert.equal(enter.j.code, 200, '进入租户失败: ' + JSON.stringify(enter.j));
  const impToken = enter.data.token;

  // impersonate 上下文读到的应是平台池（已配好），不是被查看租户的空配置
  const g = await req('/api/platform/hosted-keys', { token: impToken });
  assert.equal(g.data.ttsReady, true, 'impersonate 上下文 GET 应读平台池');
  assert.equal(g.data.ttsApiKey, '******');

  // 在 impersonate 状态改模型并保存 → 平台上下文应看到新模型
  const post = await req('/api/platform/hosted-keys', { method: 'POST', token: impToken, body: { ...SAVE_BODY, ttsModel: 'cosyvoice-v3-flash' } });
  assert.equal(post.data.ttsReady, true);
  const plat = await req('/api/platform/hosted-keys', { token: adminToken });
  assert.equal(plat.data.ttsModel, 'cosyvoice-v3-flash', 'impersonate 保存应写入平台池');

  // 被查看租户自己的 settings 不应被写入平台密钥（它仍走 platform 兜底，不是 tenant 自配）
  const meta = await req('/api/me', { token: tenantToken });
  assert.equal(meta.data.ttsSourceMode, 'platform', '租户不应因 impersonate 保存变成 tenant 模式');
});

test('回归：impersonate 状态下 brands / pay 配置同样写平台', async () => {
  const enter = await req('/api/platform/tenants/' + tenantId + '/enter', { method: 'POST', token: adminToken, body: {} });
  const impToken = enter.data.token;

  const br = await req('/api/platform/brands', { method: 'POST', token: impToken, body: { name: '回归测试品牌', code: 'regressionbrand1', domain: '' } });
  assert.equal(br.j.code, 200, '建品牌失败: ' + JSON.stringify(br.j));
  const list = await req('/api/platform/brands', { token: adminToken });
  assert.ok(list.data.items.some((x) => x.code === 'regressionbrand1'), '品牌应写在平台');

  const pay = await req('/api/pay/config', { method: 'POST', token: impToken, body: { payProvider: 'mock', payAppId: 'regression-app-001', payPublicKey: '', payPrivateKey: '', payWebhookSecret: '', payNotifyUrl: '', payMockEnabled: true } });
  assert.equal(pay.j.code, 200, '保存支付配置失败: ' + JSON.stringify(pay.j));
  const payGet = await req('/api/pay/config', { token: adminToken });
  assert.equal(payGet.data.payAppId, 'regression-app-001', '支付配置应写在平台');
});
