'use strict';
/**
 * APP 升级提示 + 下载页回归测试（2026-12-06）
 * 覆盖：lib/app-version 归一/校验、公开接口 /api/app/version、平台配置接口
 * /api/platform/app-version（权限与校验）、下载页 /download 路由、qr-lite 回读校验。
 * 运行：node --test tests/app-version.test.js（临时拉起 server，数据在 /tmp）
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const av = require('../lib/app-version');
const QrLite = require('../public/js/qr-lite');

/* ---------------- lib/app-version 单元 ---------------- */

test('未配置时 enabled=false，公开视图不给 apkUrl', () => {
  const v = av.publicAppVersion({}, 'https://live.example.com');
  assert.equal(v.enabled, false);
  assert.equal(v.versionCode, 0);
  assert.equal(v.apkUrl, '');
});

test('配置后 enabled=true，空 apkUrl 走默认路径并拼域名', () => {
  const v = av.publicAppVersion({ appVersionCode: 3, appVersionName: '2.4.1' }, 'https://live.example.com/');
  assert.equal(v.enabled, true);
  assert.equal(v.apkUrl, 'https://live.example.com/download/zhixun-livecloud.apk');
  assert.equal(v.versionName, '2.4.1');
});

test('apkUrl：站内路径拼域名、完整 URL 原样保留', () => {
  assert.equal(av.resolveApkUrl('/download/a.apk', 'https://x.com'), 'https://x.com/download/a.apk');
  assert.equal(av.resolveApkUrl('https://cdn.example.com/a.apk', 'https://x.com'), 'https://cdn.example.com/a.apk');
});

test('校验：最低支持版本高于最新版被拒；非法 apkUrl 被拒', () => {
  assert.equal(av.validateAppVersionPatch({ appVersionCode: 2, appMinSupportedVersionCode: 5 }).ok, false);
  assert.equal(av.validateAppVersionPatch({ appApkUrl: 'ftp://x/a.apk' }).ok, false);
  const ok = av.validateAppVersionPatch({ appVersionCode: '4', appForceUpdate: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.patch.appVersionCode, 4);
  assert.equal(ok.patch.appForceUpdate, true);
});

/* ---------------- qr-lite 回读校验 ---------------- */

test('qr-lite：编码后可解回原文且 RS 校验为零（多版本）', () => {
  const { VERSIONS, rsDivisor, rsRemainder, formatBits } = QrLite._internal;
  const decode = (qr) => {
    const { version, size, modules: mod } = qr;
    const get = (x, y) => (mod[y][x] ? 1 : 0);
    let fb = 0;
    for (let i = 0; i <= 5; i++) fb |= get(8, i) << i;
    fb |= get(8, 7) << 6; fb |= get(8, 8) << 7; fb |= get(7, 8) << 8;
    for (let i = 9; i < 15; i++) fb |= get(14 - i, 8) << i;
    let mask = -1;
    for (let m = 0; m < 8; m++) if (formatBits(m) === fb) mask = m;
    assert.ok(mask >= 0, '格式信息应可解码');
    const fn = Array.from({ length: size }, () => new Array(size).fill(false));
    const mark = (x, y) => { if (x >= 0 && x < size && y >= 0 && y < size) fn[y][x] = true; };
    const finder = (cx, cy) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) mark(cx + dx, cy + dy); };
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    for (let i = 0; i < size; i++) { mark(i, 6); mark(6, i); }
    for (const cy of VERSIONS[version][2]) for (const cx of VERSIONS[version][2]) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) mark(cx + dx, cy + dy);
    }
    for (let i = 0; i <= 5; i++) mark(8, i);
    mark(8, 7); mark(8, 8); mark(7, 8);
    for (let i = 9; i < 15; i++) mark(14 - i, 8);
    for (let i = 0; i < 8; i++) mark(size - 1 - i, 8);
    for (let i = 8; i < 15; i++) mark(8, size - 15 + i);
    mark(8, size - 8);
    if (version >= 7) for (let i = 0; i < 18; i++) { mark(size - 11 + (i % 3), Math.floor(i / 3)); mark(Math.floor(i / 3), size - 11 + (i % 3)); }
    const MASKS = [
      (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0, (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];
    const bits = [];
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert;
        if (!fn[y][x]) bits.push((mod[y][x] !== MASKS[mask](y, x)) ? 1 : 0);
      }
    }
    const cw = [];
    for (let i = 0; i + 8 <= bits.length; i += 8) { let v = 0; for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j]; cw.push(v); }
    const [ecLen, groups] = VERSIONS[version];
    const blocks = [];
    for (const [count, per] of groups) for (let i = 0; i < count; i++) blocks.push({ data: [], ec: [], per });
    let p = 0;
    const maxData = Math.max(...blocks.map((b) => b.per));
    for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.per) b.data.push(cw[p++]);
    for (let i = 0; i < ecLen; i++) for (const b of blocks) b.ec.push(cw[p++]);
    const divisor = rsDivisor(ecLen);
    for (const b of blocks) {
      const rem = rsRemainder(Uint8Array.from([...b.data, ...b.ec]), divisor);
      assert.ok(rem.every((v) => v === 0), 'RS 校验应为零');
    }
    const dbits = [];
    for (const b of blocks.flatMap((x) => x.data)) for (let i = 7; i >= 0; i--) dbits.push((b >>> i) & 1);
    const read = (n) => { let v = 0; for (let i = 0; i < n; i++) v = (v << 1) | dbits.shift(); return v; };
    assert.equal(read(4), 4);
    const len = read(8);
    const payload = [];
    for (let i = 0; i < len; i++) payload.push(read(8));
    return Buffer.from(payload).toString('utf8');
  };
  for (const s of ['https://live.bfjzs.com/download', '智讯云播APP下载', 'x'.repeat(170)]) {
    assert.equal(decode(QrLite.encode(s)), s);
  }
  assert.equal(QrLite.encode('x'.repeat(200)), null, '超容量应返回 null');
  assert.ok(QrLite.toSvg('https://live.bfjzs.com/download').startsWith('<svg'));
});

/* ---------------- HTTP 集成 ---------------- */

const ROOT = path.join(__dirname, '..');
const PORT = 19800 + (process.pid % 80);
const BASE = 'http://127.0.0.1:' + PORT;
let child = null;
let dataDir = '';
let adminToken = '';
let tenantToken = '';

async function req(p, { method = 'GET', token = '', body, headers = {}, base = BASE } = {}) {
  const r = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let j = {};
  try { j = JSON.parse(text); } catch (e) { /* 非 JSON */ }
  return { status: r.status, j, data: j.data, text };
}

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return; } catch (e) { /* 未就绪 */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-app-version-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1', ZX_APP_PUBLISH_TOKEN: 'test-publish-token-0123456789abcdef' },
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
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '版本发布测试企业', username: 'appvertenant1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('公开接口：未配置时 enabled=false（无需登录）', async () => {
  const r = await req('/api/app/version');
  assert.equal(r.j.code, 200);
  assert.equal(r.data.enabled, false);
  assert.equal(r.data.apkUrl, '');
});

test('租户无权改版本配置（403）', async () => {
  const r = await req('/api/platform/app-version', { method: 'POST', token: tenantToken, body: { appVersionCode: 9 } });
  assert.equal(r.status, 403);
});

test('平台保存版本后公开接口生效，apkUrl 拼为绝对地址', async () => {
  const save = await req('/api/platform/app-version', {
    method: 'POST', token: adminToken,
    body: { appVersionCode: 2, appVersionName: '2.4.1', appApkUrl: '', appChangelog: '修复麦克风提示\n新增升级检查', appForceUpdate: false, appMinSupportedVersionCode: 0 },
  });
  assert.equal(save.j.code, 200, JSON.stringify(save.j));
  const r = await req('/api/app/version');
  assert.equal(r.data.enabled, true);
  assert.equal(r.data.versionCode, 2);
  assert.equal(r.data.versionName, '2.4.1');
  assert.equal(r.data.apkUrl, BASE + '/download/zhixun-livecloud.apk');
  assert.ok(r.data.changelog.includes('升级检查'));
  const back = await req('/api/platform/app-version', { token: adminToken });
  assert.equal(back.data.enabled, true);
  assert.equal(back.data.appApkUrl, '');
  assert.ok(back.data.downloadPageUrl.endsWith('/download'));
});

test('校验：最低支持版本高于最新版返回 400 且不落库', async () => {
  const r = await req('/api/platform/app-version', {
    method: 'POST', token: adminToken,
    body: { appVersionCode: 2, appMinSupportedVersionCode: 9 },
  });
  assert.equal(r.status, 400);
  const after = await req('/api/app/version');
  assert.equal(after.data.minSupportedVersionCode, 0);
});

test('下载页 /download 可打开且含下载入口与二维码脚本', async () => {
  const r = await req('/download');
  assert.equal(r.status, 200);
  assert.ok(r.text.includes('下载 Android 版'));
  assert.ok(r.text.includes('/js/qr-lite.js'));
  assert.ok(r.text.includes('敬请期待'));
  const qr = await req('/js/qr-lite.js');
  assert.equal(qr.status, 200);
  assert.ok(qr.text.includes('QrLite'));
});

/* ---------------- CI 自动发布接口 ---------------- */

test('publish：无令牌/错令牌被拒（401）且不落库', async () => {
  const body = { versionCode: 105, versionName: '2.4.2' };
  const noToken = await req('/api/app/publish', { method: 'POST', body });
  assert.equal(noToken.status, 401);
  const badToken = await req('/api/app/publish', { method: 'POST', body, headers: { 'X-Publish-Token': 'wrong-token' } });
  assert.equal(badToken.status, 401);
  const after = await req('/api/app/version');
  assert.equal(after.data.versionCode, 2, '被拒的发布不应改动已发布版本');
});

test('publish：正确令牌发布成功，公开接口随即生效', async () => {
  const r = await req('/api/app/publish', {
    method: 'POST',
    headers: { 'X-Publish-Token': 'test-publish-token-0123456789abcdef' },
    body: { versionCode: 105, versionName: '2.4.2', apkUrl: '/download/zhixun-livecloud-2.4.2.apk', changelog: 'CI 自动发布测试', forceUpdate: false },
  });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.equal(r.data.versionCode, 105);
  const pub = await req('/api/app/version');
  assert.equal(pub.data.enabled, true);
  assert.equal(pub.data.versionCode, 105);
  assert.equal(pub.data.versionName, '2.4.2');
  assert.equal(pub.data.apkUrl, BASE + '/download/zhixun-livecloud-2.4.2.apk');
  assert.ok(pub.data.changelog.includes('自动发布'));
});

test('publish：versionCode 缺失/为 0 返回 400', async () => {
  const r = await req('/api/app/publish', {
    method: 'POST',
    headers: { 'X-Publish-Token': 'test-publish-token-0123456789abcdef' },
    body: { versionName: '2.4.3' },
  });
  assert.equal(r.status, 400);
});

test('publish：服务端未配置令牌时接口禁用（503）', async () => {
  const port2 = PORT + 500;
  const base2 = 'http://127.0.0.1:' + port2;
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-app-publish-off-'));
  const env2 = { ...process.env, DATA_DIR: dir2, PORT: String(port2), HOST: '127.0.0.1' };
  delete env2.ZX_APP_PUBLISH_TOKEN;
  const child2 = spawn(process.execPath, ['server.js'], { cwd: ROOT, env: env2, stdio: ['ignore', 'pipe', 'pipe'] });
  child2.stderr.on('data', () => {});
  try {
    for (let i = 0; i < 60; i++) {
      try { const h = await fetch(base2 + '/api/health'); if (h.ok) break; } catch (e) { /* 未就绪 */ }
      await new Promise((res) => setTimeout(res, 250));
    }
    const r = await req('/api/app/publish', {
      method: 'POST', base: base2,
      headers: { 'X-Publish-Token': 'anything' },
      body: { versionCode: 106, versionName: '2.4.3' },
    });
    assert.equal(r.status, 503);
  } finally {
    child2.kill('SIGKILL');
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});
