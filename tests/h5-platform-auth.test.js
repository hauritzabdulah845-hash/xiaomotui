/**
 * H5 平台授权（抖音 OAuth）回归测试（2026-12-04）
 * 覆盖：/api/douyin/status 配置状态与令牌不回显、auth-url?source=h5 链接拼接、
 * 回调按 state.source 分流（h5 → 302 回 /app 带结果参数；pc → 原弹窗 HTML 不破坏）、
 * 解绑（通用 DELETE /api/socialAccounts/:id）。
 * 运行：node --test tests/h5-platform-auth.test.js（临时拉起 server，数据在 /tmp，mock 模式不连抖音）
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
let tenantToken = '';

async function req(p, { method = 'GET', token = '', body, redirect } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: redirect || 'follow',
  });
  const text = await r.text();
  let j = {};
  try { j = JSON.parse(text); } catch (e) { /* HTML 响应 */ }
  return { status: r.status, j, data: j.data, text, headers: r.headers };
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-h5-auth-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  const reg = await req('/api/register', { method: 'POST', body: { companyName: 'H5平台授权测试企业', username: 'h5authtenant1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  assert.ok(tenantToken);
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('未配置时 status.configured=false 且 auth-url 报错（H5 据此给明确提示）', async () => {
  const st = await req('/api/douyin/status', { token: tenantToken });
  assert.equal(st.j.code, 200);
  assert.equal(st.data.configured, false);
  assert.deepEqual(st.data.accounts, []);

  const au = await req('/api/douyin/auth-url?source=h5', { token: tenantToken });
  assert.notEqual(au.j.code, 200, '未配置时不应生成授权链接');
  assert.match(au.j.msg || '', /ClientKey|回调地址/);
});

test('配置 mock 应用后 auth-url?source=h5 拼接正确', async () => {
  const cfg = await req('/api/douyin/config', {
    method: 'POST', token: tenantToken,
    body: {
      douyinClientKey: 'tt-test-client-key', douyinClientSecret: 'tt-test-secret',
      douyinRedirectUri: BASE + '/api/douyin/callback', douyinScope: 'user_info', douyinMock: true,
    },
  });
  assert.equal(cfg.j.code, 200, '保存配置失败: ' + JSON.stringify(cfg.j));

  const st = await req('/api/douyin/status', { token: tenantToken });
  assert.equal(st.data.configured, true);
  assert.equal(st.data.mock, true);

  const au = await req('/api/douyin/auth-url?source=h5', { token: tenantToken });
  assert.equal(au.j.code, 200);
  const url = new URL(au.data.url);
  assert.equal(url.origin + url.pathname, 'https://open.douyin.com/platform/oauth/connect');
  assert.equal(url.searchParams.get('client_key'), 'tt-test-client-key');
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('redirect_uri'), BASE + '/api/douyin/callback');
  assert.ok(url.searchParams.get('state'), '应带 state');
});

test('H5 回调：302 回 /app 带结果参数，账号落库且 status 不回显令牌', async () => {
  const au = await req('/api/douyin/auth-url?source=h5', { token: tenantToken });
  const state = new URL(au.data.url).searchParams.get('state');

  const cb = await req('/api/douyin/callback?code=mock-code-1&state=' + encodeURIComponent(state), { redirect: 'manual' });
  assert.equal(cb.status, 302, 'H5 回调应 302 跳回');
  const loc = cb.headers.get('location') || '';
  assert.ok(loc.startsWith('/app?'), '应跳回 /app，实际: ' + loc);
  const back = new URL(loc, BASE);
  assert.equal(back.searchParams.get('dyAuth'), '1');
  assert.equal(back.searchParams.get('dyOk'), '1');
  assert.match(back.searchParams.get('dyMsg') || '', /授权成功/);

  const st = await req('/api/douyin/status', { token: tenantToken });
  assert.equal(st.data.accounts.length, 1);
  const acc = st.data.accounts[0];
  assert.equal(acc.nickname, '演示抖音账号');
  assert.equal(acc.status, '已授权');
  assert.ok(acc.expiresAt, '应有令牌到期时间');
  assert.equal('accessToken' in acc, false, 'status 不应回显 accessToken');
  assert.equal('refreshToken' in acc, false, 'status 不应回显 refreshToken');
  assert.equal(JSON.stringify(st.data).includes('mock_act_'), false, '响应中不应出现令牌明文');
});

test('H5 回调失败（无 code）：302 回 /app 且 dyOk=0', async () => {
  const au = await req('/api/douyin/auth-url?source=h5', { token: tenantToken });
  const state = new URL(au.data.url).searchParams.get('state');
  const cb = await req('/api/douyin/callback?state=' + encodeURIComponent(state), { redirect: 'manual' });
  assert.equal(cb.status, 302);
  const back = new URL(cb.headers.get('location') || '', BASE);
  assert.equal(back.searchParams.get('dyOk'), '0');
  assert.ok(back.searchParams.get('dyMsg'), '失败应带原因');
});

test('PC 回调不破坏：默认 source 仍返回弹窗 HTML + postMessage', async () => {
  const au = await req('/api/douyin/auth-url', { token: tenantToken });
  const state = new URL(au.data.url).searchParams.get('state');
  const cb = await req('/api/douyin/callback?code=mock-code-2&state=' + encodeURIComponent(state), { redirect: 'manual' });
  assert.equal(cb.status, 200, 'PC 回调应返回 200 HTML');
  assert.match(cb.text, /douyin-auth-done/, 'PC 回调页应保留 postMessage');
  assert.match(cb.text, /授权已完成/);
});

test('解绑：DELETE /api/socialAccounts/:id 后 status 列表清空', async () => {
  const st = await req('/api/douyin/status', { token: tenantToken });
  assert.ok(st.data.accounts.length >= 1);
  for (const a of st.data.accounts) {
    const del = await req('/api/socialAccounts/' + a.id, { method: 'DELETE', token: tenantToken });
    assert.equal(del.j.code, 200, '解绑失败: ' + JSON.stringify(del.j));
  }
  const after = await req('/api/douyin/status', { token: tenantToken });
  assert.deepEqual(after.data.accounts, []);
});
