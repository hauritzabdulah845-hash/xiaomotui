/**
 * H5 v2.5 极简升级与算力直购永久直播位回归测试（2026-12-07）
 *
 * 覆盖：
 *  1. lib/brand.js: supportQrUrl 默认平台微信二维码、safeUrl 过滤非法协议、publicBrandView 下发
 *  2. lib/schema.js: liveSeats.fields.permanent 为 bool
 *  3. 集成：bootstrap.__ctx.seatPrice === 500
 *  4. 集成：purchaseLiveSeat 单个/批量扣算力、自动顺延命名、永久激活字段、流水写入、activateSeat 幂等
 *  5. 集成：余额不足与非法 count（0/-1/11/NaN）拒绝且不产生半成品席位
 *  6. 静态：3 Tab 底部栏、浅色默认主题、深色切换、qr-lite 加载、双 Tab 声音克隆、吸顶倍速试听器、
 *          客户专员/推荐注册/设置/免责声明、openBalanceDetail 修复（解包 + 无内联 onclick + esc）
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 20100 + (process.pid % 200);
const brandLib = require(path.join(ROOT, 'lib/brand.js'));
const schemaLib = require(path.join(ROOT, 'lib/schema.js'));

/* -------------------- 1. 单元测试 -------------------- */

test('品牌 supportQrUrl：默认平台微信二维码、相对路径与 https 可存、非法协议落默认图', () => {
  const d = brandLib.defaultBrand();
  assert.equal(d.supportQrUrl, '/img/support-qr.png');

  const bRel = brandLib.normalizeBrand({ supportQrUrl: '/img/support-qr.png' }, d);
  assert.equal(bRel.supportQrUrl, '/img/support-qr.png');

  const bHttps = brandLib.normalizeBrand({ supportQrUrl: 'https://cdn.example.com/qr.webp' }, d);
  assert.equal(bHttps.supportQrUrl, 'https://cdn.example.com/qr.webp');

  const bBad = brandLib.normalizeBrand({ supportQrUrl: 'javascript:alert(1)' }, d);
  assert.equal(bBad.supportQrUrl, '/img/support-qr.png');

  const pub = brandLib.publicBrandView(bHttps);
  assert.equal(pub.supportQrUrl, 'https://cdn.example.com/qr.webp');
});

test('schema：liveSeats 包含 permanent: bool', () => {
  const fields = schemaLib.schemaOf('liveSeats').fields;
  assert.equal(fields.permanent, 'bool');
});

/* -------------------- 2. 静态回归 -------------------- */

test('H5 v2.5 静态：app.html 默认浅色、3 大 Tab、主题切换与 qr-lite 引入', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/app.html'), 'utf8');
  assert.match(html, /<html[^>]*data-theme="light"/, '默认应为浅色主题');
  assert.match(html, /src="\/js\/qr-lite\.js"/, '应加载本地无依赖 qr-lite.js');
  assert.match(html, /data-theme-pick="light"/, 'PC 演示台应带浅色主题按钮');
  assert.match(html, /data-theme-pick="dark"/, 'PC 演示台应带深色主题按钮');

  const tabbarMatch = html.match(/<nav[^>]*id="tabbar"[\s\S]*?<\/nav>/);
  assert.ok(tabbarMatch, '应存在 #tabbar');
  const tabs = [...tabbarMatch[0].matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(tabs, ['home', 'live', 'mine'], '底部导航应收敛为 首页/AI直播/我的 3 个 Tab');
});

test('H5 v2.5 静态：h5.js 关键函数、双 Tab 克隆、试听器与存量 bug 修复', () => {
  const js = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  for (const sym of [
    'function applyH5Theme(',
    'function stopVoicePlayer(',
    'function playVoiceInPlayer(',
    'function openVoiceDisclaimerSheet(',
    'function openSwitchSeatSheet(',
    'function openBuySeatConfirmSheet(',
    'function openSeatManageSheet(',
    'function openWalletOverviewSheet(',
    'function openMoreToolsSheet(',
    'function openAccountSwitchSheet(',
    'function openSpecialistSheet(',
    'function openReferralSheet(',
    'function openBizHubSheet(',
    'function openSettingsSheet(',
    'function checkAppUpdateH5(',
    'function openUserAgreementSheet(',
    'function openPrivacyPolicySheet(',
    'function openHelpSheet(',
  ]) {
    assert.ok(js.includes(sym), 'h5.js 缺少 ' + sym);
  }
  assert.ok(js.includes('/api/action/purchaseLiveSeat'), '应接入 purchaseLiveSeat 后端动作');
  assert.ok(js.includes('/api/app/version'), '设置页应接入 /api/app/version 检查更新');
  assert.ok(js.includes('克隆新声音') && js.includes('替换已有声音'), '应提供双 Tab 声音克隆');
  assert.ok(js.includes('id="vpSpeed"') && js.includes('id="vpRange"') && js.includes('id="vpPlay"'), '音色库应含倍速与进度条播放器');
  assert.ok(js.includes('QrLite.toSvg'), '推荐注册/客户专员应使用本地 QrLite.toSvg');

  // 存量 bug 修复验证
  assert.ok(!js.includes('onclick="closeSheet()"'), '不应残留未暴露到全局的 inline onclick="closeSheet()"');
  const beforeHome = js.slice(0, js.indexOf('function renderHomeTab('));
  assert.ok(!beforeHome.includes('#heroDetailBtn'), '不应残留失效的启动期 #heroDetailBtn 绑定');
  assert.ok(!beforeHome.includes('[data-ledger-type]'), '不应残留失效的启动期 [data-ledger-type] 绑定');
  const balFn = js.slice(js.indexOf('function openBalanceDetail('), js.indexOf('function openRedeemSheet('));
  assert.ok(balFn.includes('Array.isArray(r.items)'), 'openBalanceDetail 应兼容 api() 已解包的 r.items');
  assert.ok(balFn.includes('esc(x.reason') && balFn.includes('esc(x.direction'), 'openBalanceDetail 应对流水字段做 HTML 转义');
});

test('H5 v2.5 静态：PC OEM 品牌弹窗同步支持 supportQrUrl 与直播位算力直购按钮', () => {
  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.match(appJs, /F\('supportQrUrl',/, 'openBrandModal 应包含 supportQrUrl 输入框');
  assert.match(appJs, /supportQrUrl: b\.supportQrUrl \|\| ''/, 'openBrandModal 应回填 supportQrUrl');
  assert.match(appJs, /supportQrUrl: v\.supportQrUrl/, 'openBrandModal 提交 payload 应包含 supportQrUrl');
  assert.match(appJs, /label:\s*'算力直购永久直播位'[\s\S]{0,80}customFn:\s*'openPurchaseLiveSeatModal'/, 'PC 直播位页应含「算力直购永久直播位」动作按钮');
  assert.ok(appJs.includes("act.customFn === 'openPurchaseLiveSeatModal'"), 'bindList 应分发 openPurchaseLiveSeatModal');
  assert.ok(appJs.includes('function openPurchaseLiveSeatModal()'), '应定义 openPurchaseLiveSeatModal');
  assert.ok(appJs.includes("api('/api/action/purchaseLiveSeat'"), '弹窗应调用 /api/action/purchaseLiveSeat');
});

test('H5 v2.5 静态：h5.css 含浅色主题与新组件样式', () => {
  const css = fs.readFileSync(path.join(ROOT, 'public/css/h5.css'), 'utf8');
  for (const sel of [
    'html[data-theme="light"]',
    '.tabbar-3',
    '.stat-trio',
    '.tool-duo',
    '.seat-shell',
    '.dashed-add-btn',
    '.mine-asset-grid',
    '.mine-menu-row',
    '.vc-player',
    '.vc-dual-tabs',
    '.qr-frame',
  ]) {
    assert.ok(css.includes(sel), 'h5.css 缺少样式 ' + sel);
  }
});

/* -------------------- 3. 集成测试：purchaseLiveSeat -------------------- */

function req(urlPath, { method = 'GET', token, body } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = 'Bearer ' + token;
    if (payload) headers['Content-Length'] = Buffer.byteLength(payload);
    const r = http.request({ hostname: '127.0.0.1', port: PORT, path: urlPath, method, headers }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => {
        try {
          const j = JSON.parse(raw);
          resolve({ status: res.statusCode, j, data: j.data });
        } catch (e) {
          resolve({ status: res.statusCode, j: { raw }, data: null });
        }
      });
    });
    r.on('error', reject);
    if (payload) r.write(payload);
    r.end();
  });
}

let child = null;
let dataDir = '';
let adminToken = '';
let tenant1Token = '';
let tenant2Token = '';
let tenant1Id = '';
let tenant2Id = '';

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

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await req('/api/health');
      if (r.status === 200) return;
    } catch (e) { /* retry */ }
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-v25-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  adminToken = await loginFresh('admin', '123456', 'Adm!n2026xYz9');

  const r1 = await req('/api/register', { method: 'POST', body: { companyName: '直播位直购企业A', username: 'seata1', password: 'Kx9!mP4#qL7$vR' } });
  assert.equal(r1.j.code, 200, '注册企业A失败: ' + JSON.stringify(r1.j));
  tenant1Token = r1.data.token;
  tenant1Id = r1.data.tenant.id;

  const r2 = await req('/api/register', { method: 'POST', body: { companyName: '直播位直购企业B', username: 'seatb1', password: 'Kx9!mP4#qL7$vR' } });
  assert.equal(r2.j.code, 200, '注册企业B失败: ' + JSON.stringify(r2.j));
  tenant2Token = r2.data.token;
  tenant2Id = r2.data.tenant.id;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成：bootstrap 下发 seatPrice=500 与 supportQrUrl 字段', async () => {
  const boot = await req('/api/bootstrap', { token: tenant1Token });
  assert.equal(boot.j.code, 200);
  assert.equal(boot.data.__ctx.seatPrice, 500);
  assert.ok('supportQrUrl' in boot.data.__ctx.brand);
  assert.equal(boot.data.__ctx.brand.supportQrUrl, '/img/support-qr.png');
  assert.equal(boot.data.__ctx.balances['算力'], 50, '试用新企业初始应有 50 算力（只够克隆 1 个音色）');
  assert.equal((boot.data.liveSeats || []).length, 1, '试用新企业应自带 1 个直播位');
  assert.equal(boot.data.liveSeats[0].status, '已激活', '试用直播位开箱已激活');
});

test('集成：purchaseLiveSeat 参数校验（0 / -1 / 11 / 非数字）拒绝且不扣费', async () => {
  const before = await req('/api/bootstrap', { token: tenant1Token });
  const seatsBefore = (before.data.liveSeats || []).length;
  for (const bad of [0, -2, 11, 'not-a-number']) {
    const r = await req('/api/action/purchaseLiveSeat', { method: 'POST', token: tenant1Token, body: { count: bad } });
    assert.notEqual(r.j.code, 200, '非法 count=' + bad + ' 应被拒绝');
  }
  const after = await req('/api/bootstrap', { token: tenant1Token });
  assert.equal(after.data.__ctx.balances['算力'], 50);
  assert.equal((after.data.liveSeats || []).length, seatsBefore);
});

test('集成：purchaseLiveSeat 扣 500 算力、永久激活、顺延命名、余额不足原子回滚、activateSeat 幂等', async () => {
  // 试用只送 50 算力，买直播位前先由平台调额度补到 1000（模拟充值后购买）
  const grant = await req('/api/platform/grant', { method: 'POST', token: adminToken, body: { tenantId: tenant1Id, grants: { compute: 950 }, reason: '回归测试补算力' } });
  assert.equal(grant.j.code, 200, '平台补算力失败: ' + JSON.stringify(grant.j));
  const b0 = await req('/api/bootstrap', { token: tenant1Token });
  const initSeats = b0.data.liveSeats || [];
  const initCount = initSeats.length;

  // 第 1 次买 1 个（1000 -> 500）
  const p1 = await req('/api/action/purchaseLiveSeat', { method: 'POST', token: tenant1Token, body: { count: 1 } });
  assert.equal(p1.j.code, 200, '首次直购失败: ' + JSON.stringify(p1.j));
  assert.equal(p1.data.cost, 500);
  assert.equal(p1.data.balance, 500);
  assert.equal(p1.data.seatPrice, 500);
  const s1 = p1.data.item;
  assert.equal(s1.status, '已激活');
  assert.equal(s1.expiry, '永久');
  assert.equal(s1.permanent, true);
  assert.ok(s1.settledAt, '应带 settledAt 防止重复激活入账');
  assert.match(s1.name, /^直播位\d+$/);

  // 对该永久直播位再调 activateSeat 应幂等不入账
  const react = await req('/api/action/activateSeat', { method: 'POST', token: tenant1Token, body: { id: s1.id } });
  assert.equal(react.j.code, 200);
  assert.equal(react.data.activated, false);
  assert.equal(react.data.grantedHours, 0);

  // 余额 500 时尝试买 2 个（需 1000）应失败，且席位数与算力均不变
  const pFail = await req('/api/action/purchaseLiveSeat', { method: 'POST', token: tenant1Token, body: { count: 2 } });
  assert.notEqual(pFail.j.code, 200, '算力不足应被拒绝');
  const mid = await req('/api/bootstrap', { token: tenant1Token });
  assert.equal(mid.data.__ctx.balances['算力'], 500, '失败后算力不应被扣');
  assert.equal((mid.data.liveSeats || []).length, initCount + 1, '失败后不应残留半成品席位');

  // 再买 1 个（500 -> 0），命名顺延 +1
  const n1 = Number(s1.name.replace('直播位', ''));
  const p2 = await req('/api/action/purchaseLiveSeat', { method: 'POST', token: tenant1Token, body: {} });
  assert.equal(p2.j.code, 200);
  assert.equal(p2.data.balance, 0);
  assert.equal(p2.data.item.name, '直播位' + (n1 + 1));

  // 检查算力账本流水已记录
  const led = await req('/api/ledgers?type=' + encodeURIComponent('算力') + '&limit=10', { token: tenant1Token });
  assert.equal(led.j.code, 200);
  const rows = led.data.items || [];
  assert.ok(rows.some((x) => x.signed === -500 && String(x.reason || '').includes(s1.name)), '应写入算力扣费流水');
});

test('集成：purchaseLiveSeat 批量购买 count=2 一次扣 1000 并顺延命名', async () => {
  const grant = await req('/api/platform/grant', { method: 'POST', token: adminToken, body: { tenantId: tenant2Id, grants: { compute: 950 }, reason: '回归测试补算力' } });
  assert.equal(grant.j.code, 200, '平台补算力失败: ' + JSON.stringify(grant.j));
  const b0 = await req('/api/bootstrap', { token: tenant2Token });
  const initLen = (b0.data.liveSeats || []).length;
  const r = await req('/api/action/purchaseLiveSeat', { method: 'POST', token: tenant2Token, body: { count: 2, remark: '双机位测试' } });
  assert.equal(r.j.code, 200, '批量直购失败: ' + JSON.stringify(r.j));
  assert.equal(r.data.cost, 1000);
  assert.equal(r.data.balance, 0);
  assert.equal(r.data.items.length, 2);
  const [a, b] = r.data.items;
  assert.notEqual(a.name, b.name);
  assert.equal(Number(b.name.replace('直播位', '')), Number(a.name.replace('直播位', '')) + 1);
  assert.equal(a.permanent, true);
  assert.equal(b.permanent, true);
  assert.equal(a.remark, '双机位测试');

  const b1 = await req('/api/bootstrap', { token: tenant2Token });
  assert.equal((b1.data.liveSeats || []).length, initLen + 2);
});

test('集成：OEM 品牌接口保存与更新 supportQrUrl 并经 /api/brand 公开下发', async () => {
  const created = await req('/api/platform/brands', {
    method: 'POST',
    token: adminToken,
    body: {
      code: 'oemqrtest',
      name: '二维码测试品牌',
      supportContact: 'wx_support_01',
      supportQrUrl: 'https://cdn.example.com/wechat-qr.png',
    },
  });
  assert.equal(created.j.code, 200, '创建品牌失败: ' + JSON.stringify(created.j));
  const brandId = created.data.item ? created.data.item.id : created.data.id;
  assert.ok(brandId, '应返回品牌 id');

  const pub1 = await req('/api/brand?brand=oemqrtest');
  assert.equal(pub1.j.code, 200);
  assert.equal(pub1.data.supportQrUrl, 'https://cdn.example.com/wechat-qr.png');

  // PATCH 相对路径生效
  const patch1 = await req('/api/platform/brands/' + encodeURIComponent(brandId), {
    method: 'PATCH',
    token: adminToken,
    body: { supportQrUrl: '/img/kf-qr.webp' },
  });
  assert.equal(patch1.j.code, 200, '更新品牌失败: ' + JSON.stringify(patch1.j));
  const pub2 = await req('/api/brand?brand=oemqrtest');
  assert.equal(pub2.data.supportQrUrl, '/img/kf-qr.webp');

  // PATCH 非法协议被 safeUrl 过滤后落平台默认微信二维码
  const patchBad = await req('/api/platform/brands/' + encodeURIComponent(brandId), {
    method: 'PATCH',
    token: adminToken,
    body: { supportQrUrl: 'javascript:alert(1)' },
  });
  assert.equal(patchBad.j.code, 200);
  const pub3 = await req('/api/brand?brand=oemqrtest');
  assert.equal(pub3.data.supportQrUrl, '/img/support-qr.png');
});
