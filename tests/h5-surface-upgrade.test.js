/**
 * H5 表面层升级回归测试（2026-12-05）：对标小魔推 APP 的 6 条表面升级 + hero 人物图
 * 覆盖：品牌 heroImageUrl 归一/公开视图 / 声音槽位三格数据（套餐含+已购/已用/剩余）/
 *       购买槽位后三格数据联动 / H5 与 PC 关键文案与入口静态断言
 * 运行：node --test tests/h5-surface-upgrade.test.js（集成部分临时拉起 server，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const brandLib = require('../lib/brand');
const pricing = require('../lib/pricing');

const ROOT = path.join(__dirname, '..');
const PORT = 19900 + (process.pid % 80) + 40;
const BASE = 'http://127.0.0.1:' + PORT;

/* ---------------- 单元：品牌 heroImageUrl ---------------- */

test('品牌 heroImageUrl：默认空、相对路径与 https 可存、非法值清空', () => {
  assert.equal(brandLib.defaultBrand().heroImageUrl, '');
  const rel = brandLib.normalizeBrand({ heroImageUrl: '/img/hero-host.webp' }, null);
  assert.equal(rel.heroImageUrl, '/img/hero-host.webp');
  const abs = brandLib.normalizeBrand({ heroImageUrl: 'https://cdn.example.com/hero.jpg' }, null);
  assert.equal(abs.heroImageUrl, 'https://cdn.example.com/hero.jpg');
  const bad = brandLib.normalizeBrand({ heroImageUrl: 'javascript:alert(1)' }, null);
  assert.equal(bad.heroImageUrl, '');
});

test('品牌 heroImageUrl：publicBrandView 下发，未设置时为空串（前端走默认图）', () => {
  const view = brandLib.publicBrandView(brandLib.normalizeBrand({ heroImageUrl: '/img/a.webp' }, null));
  assert.equal(view.heroImageUrl, '/img/a.webp');
  assert.equal(brandLib.publicBrandView(null).heroImageUrl, '');
});

test('套餐可复刻音色数口径存在（槽位三格「套餐含」数据源）', () => {
  const byId = Object.fromEntries(pricing.PLANS.map((p) => [p.id, p.voices]));
  assert.equal(byId.trial, 1);
  assert.equal(byId.standard, 2);
  assert.equal(byId.pro, 5);
  assert.equal(byId.flagship, 15);
});

/* ---------------- 静态：H5 / PC 关键入口与文案 ---------------- */

test('H5 首页：hero 横幅 + 5 核心入口 + 直播规范入口存在', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.match(h5, /hero-banner/);
  assert.match(h5, /\/img\/hero-host\.webp/, '默认 hero 图路径应存在');
  for (const k of ['paste-link', 'ai-script', 'rewrite', 'voice-clone', 'live-hub']) {
    assert.match(h5, new RegExp('data-core="' + k + '"'), '核心入口缺失: ' + k);
  }
  assert.match(h5, /data-kk="live-rules"/, '更多功能应含直播规范入口');
  assert.match(h5, /mineLiveRulesBtn/, '我的页应有直播规范卡');
  assert.match(h5, /openLiveRulesSheet/);
  assert.match(h5, /以抖音官方最新公布版本为准/, '规范页必须注明以官方最新版为准');
});

test('H5 话术改写：效果展示取自私域打法真实片段且与模板一致', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const pack = JSON.parse(fs.readFileSync(path.join(ROOT, 'lib/templates/private-domain-playbook.json'), 'utf8'));
  const joined = pack.script.map((s) => s.text).join('\n');
  // 展示用的两组变量必须逐字存在于行业包定稿模板中
  assert.ok(joined.includes('{刚刚刷进|刚点进}直播间的朋友，{先别急着划走|先停两秒}'), '模板应含开场变量组');
  assert.ok(joined.includes('核心{只有|就}八个字'), '模板应含八个字变量组');
  assert.match(h5, /effect-demo/);
  assert.match(h5, /刚刚刷进\|刚点进/);
  assert.match(h5, /先别急着划走\|先停两秒/);
});

test('H5 步骤条与任务类型人话说明', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.match(h5, /stepBarHTML\(\['选场景类型', '填商品信息', 'AI 生成·审核存库'\]/); // P2-3：4 步并为 3 步，审核进生成页
  assert.match(h5, /stepBarHTML\(\['贴原文', '变量化改写', '预览效果', '存入话术库'\]/);
  assert.match(h5, /卖商品走小黄车\/橱窗，话术围绕价格机制与下单转化/);
  assert.match(h5, /卖到店券\/套餐，话术围绕核销规则、门店地址与营业时间/);
  assert.match(h5, /不带货，聊天互动\/知识分享，话术围绕留人互动/);
});

test('PC 对齐：槽位三格、类型说明、变量向导效果展示、品牌 hero 图字段', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.match(app, /slot-strip/);
  assert.match(app, /voiceSlotInfoPC/);
  assert.match(app, /LIVE_TYPE_DESC/);
  assert.match(app, /effect-demo/);
  assert.match(app, /heroImageUrl: v\.heroImageUrl/, '品牌编辑应提交 heroImageUrl');
});

test('hero 静态图文件存在且为 webp', () => {
  const fp = path.join(ROOT, 'public/img/hero-host.webp');
  assert.ok(fs.existsSync(fp), 'public/img/hero-host.webp 应存在');
  const head = fs.readFileSync(fp).subarray(0, 12).toString('latin1');
  assert.ok(head.startsWith('RIFF') && head.includes('WEBP'), '应为 WebP 文件');
});

/* ---------------- 集成：槽位三格数据与购买联动 ---------------- */

let child, dataDir, tenantToken, tenantId, adminToken;

async function req(p, opts = {}) {
  const r = await fetch(BASE + p, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: 'Bearer ' + opts.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { j, data: j.data };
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-surface-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '表面升级测试企业', username: 'surfacetenant1', password: 'Hg8@Rt5!pN3#wQ' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  tenantId = reg.data.tenant.id;
  const adm = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
  assert.equal(adm.j.code, 200, 'admin 登录失败: ' + JSON.stringify(adm.j));
  adminToken = adm.data.token;
  if (adm.data.mustChangePassword) {
    await req('/api/change-password', { method: 'POST', token: adminToken, body: { oldPassword: '123456', newPassword: 'Adm!n2026xYz9' } });
    const relogin = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'Adm!n2026xYz9' } });
    adminToken = relogin.data.token;
  }
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成：bootstrap 下发 voiceSlots 三格（试用套餐含 1）与品牌 heroImageUrl', async () => {
  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(boot.j.code, 200);
  const vs = boot.data.__ctx.voiceSlots;
  assert.ok(vs, '__ctx.voiceSlots 应存在');
  assert.equal(vs.planVoices, 1, '试用版套餐含 1 个可复刻音色');
  assert.equal(vs.purchased, 0);
  assert.equal(vs.total, 1);
  assert.equal(vs.used, 0, '新租户无克隆音色（系统内置不占槽位）');
  assert.equal(vs.remain, 1);
  assert.equal(vs.pricePerSlot, 50);
  assert.ok('heroImageUrl' in boot.data.__ctx.brand, '品牌公开视图应含 heroImageUrl');
});

test('集成：购买 2 个槽位后三格联动（总数 3 / 剩余 3），且扣 100 算力', async () => {
  // 试用只送 50 算力，先由平台补 100（模拟充值后购买槽位）
  const grant = await req('/api/platform/grant', { method: 'POST', token: adminToken, body: { tenantId, grants: { compute: 100 }, reason: '回归测试补算力' } });
  assert.equal(grant.j.code, 200, '平台补算力失败: ' + JSON.stringify(grant.j));
  const before = await req('/api/bootstrap', { token: tenantToken });
  const balBefore = before.data.__ctx.balances['算力'];
  const buy = await req('/api/action/purchaseVoiceSlot', { method: 'POST', token: tenantToken, body: { slots: 2 } });
  assert.equal(buy.j.code, 200, '购买失败: ' + JSON.stringify(buy.j));
  assert.equal(buy.data.cost, 100);
  const after = await req('/api/bootstrap', { token: tenantToken });
  const vs = after.data.__ctx.voiceSlots;
  assert.equal(vs.purchased, 2);
  assert.equal(vs.total, 3);
  assert.equal(vs.remain, 3);
  assert.equal(after.data.__ctx.balances['算力'], balBefore - 100, '算力应扣 100');
});

test('集成：克隆一个音色后已用 +1、剩余 -1（系统内置不占槽位）', async () => {
  // 带样本文件才会记为克隆音色（engine=声音克隆）；无样本走系统内置口径不占槽位
  const tinyWav = 'data:audio/wav;base64,' + Buffer.alloc(32000, 0).toString('base64');
  const train = await req('/api/action/trainVoice', { method: 'POST', token: tenantToken, body: { name: '槽位测试音色', sampleDataUrl: tinyWav, sampleExt: 'wav', sampleSeconds: 8 } });
  assert.equal(train.j.code, 200, 'trainVoice 失败: ' + JSON.stringify(train.j));
  const boot = await req('/api/bootstrap', { token: tenantToken });
  const vs = boot.data.__ctx.voiceSlots;
  assert.equal(vs.used, 1);
  assert.equal(vs.remain, 2);
});
