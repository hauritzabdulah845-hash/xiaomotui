'use strict';
/**
 * 壳内「可热更签名脚本」上传通道回归测试
 * 覆盖：/api/shell/sign-script 的鉴权（登录可读、非管理员不可写）、
 * 参数校验（过短 / 非法平台 / 超 4MB）、落盘与热更版本、未配置 404。
 * 运行：node --test tests/sign-script-upload.test.js（临时拉起 server，数据在系统临时目录）
 */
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
let tenantAdminToken = '';
let readonlyToken = '';

function scriptOf(marker) {
  // 至少 100 字节，且符合壳内契约（window.__ZX_SIGN__.prepare）
  return [
    '(function () {',
    '  window.__ZX_SIGN__ = {',
    '    version: ' + JSON.stringify(marker) + ',',
    '    prepare: async function (ctx) {',
    '      return { url: "wss://live.douyin.com/webcast/im/push/v2/?room_id=" + ctx.roomId };',
    '    }',
    '  };',
    '})();',
  ].join('\n');
}

async function req(p, { method = 'GET', token = '', body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let j = {};
  try { j = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  return { status: r.status, j, data: j.data, text };
}

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch (e) { /* 未就绪 */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-sign-script-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  // 平台超管：首次登录强制改密后才能访问业务接口
  const login = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
  assert.equal(login.j.code, 200, '平台超管登录失败: ' + JSON.stringify(login.j));
  const chg = await req('/api/change-password', {
    method: 'POST',
    token: login.data.token,
    body: { oldPassword: '123456', newPassword: 'Adm!n2026xYz9' },
  });
  assert.equal(chg.j.code, 200, '改密失败: ' + JSON.stringify(chg.j));
  const relogin = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'Adm!n2026xYz9' } });
  adminToken = relogin.data.token;
  assert.ok(adminToken, '管理员重新登录失败');

  // 普通租户管理员：可建用户，本身也是管理员（企业管理员）
  const reg = await req('/api/register', {
    method: 'POST',
    body: { companyName: '签名脚本测试企业', username: 'signscripttenant', password: 'Zx9!qW7#mK2$v' },
  });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantAdminToken = reg.data.token;
  assert.ok(tenantAdminToken, '租户登录态缺失');

  // 租户内再建一个「普通用户」：首登强制改密，改完才是非管理员登录态
  const mk = await req('/api/action/createUser', {
    method: 'POST',
    token: tenantAdminToken,
    body: { username: 'signreadonly', password: 'Rd!9mQ2#vT7', name: '只读账号', role: '普通用户' },
  });
  assert.equal(mk.j.code, 200, '建普通用户失败: ' + JSON.stringify(mk.j));
  const roLogin = await req('/api/login', { method: 'POST', body: { username: 'signreadonly', password: 'Rd!9mQ2#vT7' } });
  assert.equal(roLogin.j.code, 200, '普通用户登录失败: ' + JSON.stringify(roLogin.j));
  const roChg = await req('/api/change-password', {
    method: 'POST',
    token: roLogin.data.token,
    body: { oldPassword: 'Rd!9mQ2#vT7', newPassword: 'Rd!9mQ2#vT8' },
  });
  assert.equal(roChg.j.code, 200, '普通用户改密失败: ' + JSON.stringify(roChg.j));
  const roRelogin = await req('/api/login', { method: 'POST', body: { username: 'signreadonly', password: 'Rd!9mQ2#vT8' } });
  readonlyToken = roRelogin.data.token;
  assert.ok(readonlyToken, '普通用户重新登录失败');
});

test.after(async () => {
  if (child) {
    child.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 300));
  }
  if (dataDir) {
    // Windows 下 server 刚被杀时文件句柄可能短暂占用，清理失败不影响测试结论
    for (let i = 0; i < 5; i++) {
      try {
        fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
        break;
      } catch (e) {
        await new Promise((r) => setTimeout(r, 300));
      }
    }
  }
});

test('未登录拉取签名脚本 → 401', async () => {
  const r = await req('/api/shell/sign-script?platform=douyin');
  assert.equal(r.status, 401);
});

test('未上传时管理员拉取 → 404', async () => {
  const r = await req('/api/shell/sign-script?platform=douyin', { token: adminToken });
  assert.equal(r.status, 404);
  assert.match(r.j.msg || '', /未配置/);
});

test('非管理员上传 → 403', async () => {
  const r = await req('/api/shell/sign-script', {
    method: 'POST',
    token: readonlyToken,
    body: { platform: 'douyin', script: scriptOf('tenant-try') },
  });
  assert.equal(r.status, 403);
});

test('脚本过短 / 平台标识非法 → 400', async () => {
  const short = await req('/api/shell/sign-script', {
    method: 'POST',
    token: adminToken,
    body: { platform: 'douyin', script: 'too short' },
  });
  assert.equal(short.status, 400);
  assert.match(short.j.msg || '', /过短/);

  const badPlatform = await req('/api/shell/sign-script', {
    method: 'POST',
    token: adminToken,
    body: { platform: '../evil', script: scriptOf('bad-platform') },
  });
  assert.equal(badPlatform.status, 400);
  assert.match(badPlatform.j.msg || '', /平台标识/);
});

test('脚本超过 4MB → 400', async () => {
  const huge = 'a'.repeat(4 * 1024 * 1024 + 1);
  const r = await req('/api/shell/sign-script', {
    method: 'POST',
    token: adminToken,
    body: { platform: 'douyin', script: huge },
  });
  assert.equal(r.status, 400);
  assert.match(r.j.msg || '', /过大/);
});

test('管理员上传成功：返回版本/哈希/字节数并落盘', async () => {
  const script = scriptOf('v1');
  const up = await req('/api/shell/sign-script', {
    method: 'POST',
    token: adminToken,
    body: { platform: 'douyin', script },
  });
  assert.equal(up.status, 200, JSON.stringify(up.j));
  assert.match(up.data.version, /^[0-9a-f]{12}$/);
  assert.match(up.data.sha256, /^[0-9a-f]{64}$/);
  assert.equal(up.data.bytes, Buffer.byteLength(script, 'utf8'));
  assert.equal(up.data.platform, 'douyin');

  // 落盘位置：<DATA_DIR>/shell-sign/douyin.js + meta.json
  const file = path.join(dataDir, 'shell-sign', 'douyin.js');
  const metaFile = path.join(dataDir, 'shell-sign', 'douyin.meta.json');
  assert.equal(fs.readFileSync(file, 'utf8'), script, '落盘脚本应与上传内容一致');
  const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
  assert.equal(meta.version, up.data.version);
  assert.equal(meta.sha256, up.data.sha256);
});

test('登录用户（非管理员）可读取已上传脚本', async () => {
  const r = await req('/api/shell/sign-script?platform=douyin', { token: readonlyToken });
  assert.equal(r.status, 200, JSON.stringify(r.j));
  assert.equal(r.data.platform, 'douyin');
  assert.equal(r.data.script, scriptOf('v1'));
});

test('覆盖上传后版本与哈希变化（热更生效）', async () => {
  const before = await req('/api/shell/sign-script?platform=douyin', { token: adminToken });
  const script2 = scriptOf('v2');
  const up = await req('/api/shell/sign-script', {
    method: 'POST',
    token: adminToken,
    body: { platform: 'douyin', script: script2 },
  });
  assert.equal(up.status, 200, JSON.stringify(up.j));
  assert.notEqual(up.data.sha256, before.data.sha256);
  assert.notEqual(up.data.version, before.data.version);

  const after = await req('/api/shell/sign-script?platform=douyin', { token: adminToken });
  assert.equal(after.data.sha256, up.data.sha256);
  assert.equal(after.data.script, script2);
});

test('未配置的平台 → 404', async () => {
  const r = await req('/api/shell/sign-script?platform=bilibili', { token: adminToken });
  assert.equal(r.status, 404);
});

test('无效登录态 → 401', async () => {
  const r = await req('/api/shell/sign-script?platform=douyin', { token: 'invalid-token' });
  assert.equal(r.status, 401);
});
