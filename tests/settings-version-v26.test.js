/**
 * H5 v2.6 P1-2 设置页版本呈现 + 用户协议 / 隐私政策分开并标修改日期
 *
 * 覆盖：
 * 1. 静态：服务端 /api/legal、H5 设置页版本行、协议/隐私分开、
 *    检查更新弹窗商户语言（已是最新版本 / 发现新版本 + 版本号）
 * 2. 单元：lib/legal-docs.js（修改日期校验与「X月X日修改」文案）、
 *    H5 formatLegalUpdatedLabel（与服务端同口径）
 * 3. 集成：spawn 真实 server，GET /api/legal（两份文档 + 合法日期）、
 *    GET /api/app/version（webVersion 取服务端产品版本，不硬编码）
 *
 * 运行：node --test tests/settings-version-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 20380 + (process.pid % 200);
const BASE = 'http://127.0.0.1:' + PORT;

const legal = require('../lib/legal-docs');
const { VERSION } = require('../lib/version');

/* -------------------- 1. 静态 -------------------- */

test('静态：服务端有 /api/legal，H5 设置页有版本行、协议/隐私分开', () => {
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(srv.includes("'/api/legal'"), '应有 /api/legal 路由');
  assert.ok(srv.includes("legalDocs.publicLegalDocs()"), '应返回服务端协议修改日期');
  assert.ok(srv.includes("lib/legal-docs"), 'server.js 应引用 lib/legal-docs');
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.ok(h5.includes('function openUserAgreementSheet('), '应有独立用户协议页');
  assert.ok(h5.includes('function openPrivacyPolicySheet('), '应有独立隐私政策页');
  assert.ok(h5.includes('function formatLegalUpdatedLabel('), '应有修改日期文案纯函数');
  assert.ok(h5.includes('function loadLegalMetaH5('), '应从服务端拉取协议修改日期');
  assert.ok(h5.includes("api('/api/legal', 'GET')"), '应调 /api/legal');
  assert.ok(h5.includes('当前版本 v'), '设置页应有一行清晰的「当前版本 vX.Y.Z」');
  assert.ok(h5.includes('页面版本（H5）'), 'H5 版本应单独显示');
  assert.ok(h5.includes('Android 客户端'), 'APK 版本应单独显示，不与 H5 混在一起');
  assert.ok(h5.includes("api('/api/app/version', 'GET')"), '版本行应读服务端真实版本');
  assert.ok(h5.includes('mineAgreementBtn') && h5.includes('minePrivacyBtn'), '协议与隐私应是两个独立入口');
  assert.ok(!h5.includes('帮助与隐私'), '不应再有合并的「帮助与隐私」入口');
  assert.ok(!h5.includes('openHelpPrivacySheet'), '不应再有合并的帮助与隐私页函数');
});

test('静态：检查更新弹窗用商户语言说最新/新版本 + 版本号', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.ok(h5.includes("('已是最新版本 ' + webVerLabel)"), '无更新时弹窗标题应为「已是最新版本 vX.Y.Z」');
  assert.ok(h5.includes("('发现新版本 ' + webVerLabel)"), '有 H5 新版时弹窗标题应为「发现新版本 vX.Y.Z」');
  assert.ok(h5.includes("('发现新版本 ' + remoteApkLabel)"), '有 APK 新版时弹窗标题应为「发现新版本 vX.Y.Z」');
  assert.ok(h5.includes("'已是最新版本 ' + webVerLabel + '，无需重新下载安装包。'"), '无更新时正文也应明说已是最新版本');
  assert.ok(!h5.includes("'发现页面新版本'"), '不应再有技术口吻的「发现页面新版本」');
});

/* -------------------- 2. 单元 -------------------- */

test('P1-2 legalUpdatedLabel：日期 → 「X月X日修改」，非法不显示假日期', () => {
  assert.equal(legal.legalUpdatedLabel('2026-12-07'), '12月7日修改');
  assert.equal(legal.legalUpdatedLabel('2025-11-03'), '11月3日修改');
  assert.equal(legal.legalUpdatedLabel('2026-02-30'), '', '不存在的日历日期不应出文案');
  assert.equal(legal.legalUpdatedLabel(''), '');
  assert.equal(legal.legalUpdatedLabel('12月7日'), '');
  assert.equal(legal.isValidLegalDate('2026-12-07'), true);
  assert.equal(legal.isValidLegalDate('2026-13-01'), false);
});

test('P1-2 publicLegalDocs：两份文档各有标题与修改日期', () => {
  const d = legal.publicLegalDocs();
  assert.equal(d.userAgreement.title, '用户协议');
  assert.equal(d.privacyPolicy.title, '隐私政策');
  assert.ok(legal.isValidLegalDate(d.userAgreement.updatedAt), '用户协议应有合法修改日期');
  assert.ok(legal.isValidLegalDate(d.privacyPolicy.updatedAt), '隐私政策应有合法修改日期');
  assert.equal(d.userAgreement.updatedLabel, legal.legalUpdatedLabel(d.userAgreement.updatedAt));
  assert.equal(d.privacyPolicy.updatedLabel, legal.legalUpdatedLabel(d.privacyPolicy.updatedAt));
});

function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'h5.js 缺少 ' + name);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(start, i);
}

test('P1-2 H5 formatLegalUpdatedLabel：与服务端同口径', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const fn = new Function(extractFn(h5, 'formatLegalUpdatedLabel') + '; return formatLegalUpdatedLabel;')();
  assert.equal(fn('2026-12-07'), '12月7日修改');
  assert.equal(fn('2026-02-30'), '');
  assert.equal(fn(''), '');
  assert.equal(fn('2026-12-07'), legal.legalUpdatedLabel('2026-12-07'), 'H5 与服务端文案应一致');
});

/* -------------------- 3. 集成：真实 server -------------------- */

let child = null;
let dataDir = '';

async function req(p, opts = {}) {
  const r = await fetch(BASE + p, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: 'Bearer ' + opts.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.status === 200) return; } catch (e) { /* retry */ }
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-settings-v26-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成 P1-2：GET /api/legal 返回两份文档的修改日期', async () => {
  const r = await req('/api/legal');
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.equal(r.data.userAgreement.title, '用户协议');
  assert.equal(r.data.privacyPolicy.title, '隐私政策');
  for (const k of ['userAgreement', 'privacyPolicy']) {
    assert.ok(legal.isValidLegalDate(r.data[k].updatedAt), k + ' 修改日期应合法：' + r.data[k].updatedAt);
    assert.equal(r.data[k].updatedLabel, legal.legalUpdatedLabel(r.data[k].updatedAt));
  }
});

test('集成 P1-2：GET /api/app/version 的 webVersion 取服务端产品版本', async () => {
  const r = await req('/api/app/version');
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.equal(r.data.webVersion, VERSION, '未配置 appWebVersion 时 webVersion 应回退到服务端产品版本 ' + VERSION);
  assert.equal(r.data.enabled, false, '未发布 APK 时 enabled 应为 false');
});
