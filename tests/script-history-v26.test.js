/**
 * H5 v2.6 P1-1 话术历史记录独立页
 *
 * 覆盖：
 * 1. 静态：服务端历史接口 + 清空接口、H5 独立页/详情页/清空/空状态、
 *    话术向导「历史记录 ›」改走独立页
 * 2. 单元：lib/script-history.js（90 天保留期、服务端时间截止点、
 *    过期划分、时间倒序、createdAt 解析失败不删数据）
 * 3. 集成：spawn 真实 server，创建话术 → GET 历史（总数/保留期/服务端时间）→
 *    DELETE 清空 → 再 GET 为空；未登录应 401
 *
 * 运行：node --test tests/script-history-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 20340 + (process.pid % 200);
const BASE = 'http://127.0.0.1:' + PORT;

const sh = require('../lib/script-history');

/* -------------------- 1. 静态 -------------------- */

test('静态：服务端有话术历史 GET/DELETE 接口，90 天保留期以服务端时间为准', () => {
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(srv.includes("'/api/scripts/history'"), '应有 /api/scripts/history 路由');
  assert.ok(srv.includes("filterScriptHistory(DB.scripts || [], Date.now())"), '保留期截止点应以服务端 Date.now() 为准');
  assert.ok(srv.includes("req.method === 'DELETE'"), '应有清空接口');
  assert.ok(srv.includes("lib/script-history"), 'server.js 应引用 lib/script-history');
  const lib = fs.readFileSync(path.join(ROOT, 'lib/script-history.js'), 'utf8');
  assert.ok(lib.includes('SCRIPT_HISTORY_RETENTION_DAYS = 90'), '保留期应为 90 天');
});

test('静态：H5 有独立历史页、详情页、清空与空状态，向导历史入口改走独立页', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.ok(h5.includes('function openScriptHistoryPage('), '应有 openScriptHistoryPage');
  assert.ok(h5.includes('function openScriptHistoryDetail('), '应有 openScriptHistoryDetail');
  assert.ok(h5.includes('function scriptHistorySummaryText('), '应有页头文案纯函数');
  assert.ok(h5.includes("共 ' + Math.max(0, Number(total) || 0) + ' 条 · 生成记录保留 '"), '页头应显示总数与保留期');
  assert.ok(h5.includes('暂无话术生成记录'), '应有空状态文案');
  assert.ok(h5.includes('清空记录'), '应有清空按钮');
  assert.ok(h5.includes('以服务端时间为准'), '应说明保留期以服务端时间为准');
  assert.ok(h5.includes('商品信息'), '详情页应展示商品信息');
  assert.ok(h5.includes('完整话术'), '详情页应展示完整话术');
  assert.ok(h5.includes("$('#spHistoryBtn').onclick = () => { closeSheet(); openScriptHistoryPage(); };"),
    '话术向导「历史记录 ›」应打开独立页，不再只跳话术库');
  assert.ok(h5.includes("api('/api/scripts/history', 'GET')"), '历史页应拉取服务端历史接口');
  assert.ok(h5.includes("api('/api/scripts/history', 'DELETE')"), '清空应调服务端清空接口');
});

/* -------------------- 2. 单元 -------------------- */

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

test('P1-1 scriptHistorySummaryText：页头总数与保留期文案', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const fn = new Function(extractFn(h5, 'scriptHistorySummaryText') + '; return scriptHistorySummaryText;')();
  assert.equal(fn(0, 90), '共 0 条 · 生成记录保留 90 天');
  assert.equal(fn(12, 90), '共 12 条 · 生成记录保留 90 天');
  assert.equal(fn(-3, 90), '共 0 条 · 生成记录保留 90 天');
});

test('P1-1 filterScriptHistory：90 天内保留，超期划过期，倒序', () => {
  const nowMs = Date.parse('2026-12-07T12:00:00.000Z');
  const mk = (id, daysAgo) => ({
    id, product: '商品' + id,
    createdAt: new Date(nowMs - daysAgo * 86400000).toISOString(),
  });
  const r = sh.filterScriptHistory([mk('a', 1), mk('b', 89), mk('c', 91), mk('d', 200), mk('e', 0)], nowMs);
  assert.equal(r.retentionDays, 90);
  assert.equal(r.total, 3);
  assert.deepEqual(r.items.map((x) => x.id), ['e', 'a', 'b'], '应按创建时间倒序');
  assert.equal(r.expiredCount, 2);
  assert.deepEqual(r.expiredIds.sort(), ['c', 'd']);
  assert.equal(r.serverNow, new Date(nowMs).toISOString(), '应回传服务端时间');
});

test('P1-1 filterScriptHistory：边界 90 天整保留，createdAt 无法解析不删', () => {
  const nowMs = Date.parse('2026-12-07T12:00:00.000Z');
  const edge = { id: 'edge', createdAt: new Date(nowMs - 90 * 86400000).toISOString() };
  const noDate = { id: 'nodate', product: '无时间话术' };
  const badDate = { id: 'baddate', createdAt: 'not-a-date' };
  const r = sh.filterScriptHistory([edge, noDate, badDate], nowMs);
  assert.equal(r.total, 3, '恰好 90 天应保留；无时间/时间非法的不应误删');
  assert.equal(r.expiredCount, 0);
});

test('P1-1 scriptHistoryCutoffMs：截止点 = 服务端时间 − 90 天', () => {
  const nowMs = Date.parse('2026-12-07T12:00:00.000Z');
  assert.equal(sh.scriptHistoryCutoffMs(nowMs), nowMs - 90 * 86400000);
});

/* -------------------- 3. 集成：真实 server -------------------- */

let child = null;
let dataDir = '';
let tenantToken = '';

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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-hist-v26-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
  const r = await req('/api/register', { method: 'POST', body: { companyName: '历史测试企业', username: 'hist1', password: 'Kx9!mP4#qL7$vR' } });
  assert.equal(r.j.code, 200, '注册失败: ' + JSON.stringify(r.j));
  tenantToken = r.data.token;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成 P1-1：未登录拉历史应 401', async () => {
  const r = await req('/api/scripts/history');
  assert.equal(r.status, 401);
});

test('集成 P1-1：新建话术 → 历史总数/保留期/服务端时间齐全', async () => {
  const before = await req('/api/scripts/history', { token: tenantToken });
  assert.equal(before.j.code, 200, JSON.stringify(before.j));
  const base = before.data.total;
  const a = await req('/api/scripts', { method: 'POST', token: tenantToken, body: { scene: '带货直播', product: '防晒衣', content: '开场：欢迎来到直播间。', source: 'local' } });
  assert.equal(a.j.code, 200, JSON.stringify(a.j));
  const b = await req('/api/scripts', { method: 'POST', token: tenantToken, body: { scene: '团购直播', product: '双人餐', content: '团购：128元双人餐。', source: 'local' } });
  assert.equal(b.j.code, 200, JSON.stringify(b.j));

  const h = await req('/api/scripts/history', { token: tenantToken });
  assert.equal(h.j.code, 200, JSON.stringify(h.j));
  assert.equal(h.data.total, base + 2, '新建 2 条后总数应为基线 + 2（新租户自带示例话术）');
  assert.equal(h.data.retentionDays, 90);
  assert.ok(h.data.serverNow, '应返回服务端时间 serverNow');
  assert.ok(Math.abs(Date.parse(h.data.serverNow) - Date.now()) < 60000, 'serverNow 应接近服务端当前时间');
  assert.equal(h.data.items.length, base + 2);
  assert.equal(h.data.items[0].product, '双人餐', '应按创建时间倒序（后建的在前）');
  assert.equal(h.data.items[1].product, '防晒衣');
  assert.ok(h.data.items[0].content.includes('128元双人餐'), '历史项应含完整话术内容');
});

test('集成 P1-1：清空历史后总数归零，重复清空不报错', async () => {
  const before = await req('/api/scripts/history', { token: tenantToken });
  const base = before.data.total;
  assert.ok(base >= 2, '清空前应至少有前面新建的 2 条，实际 ' + base);
  const c = await req('/api/scripts/history', { method: 'DELETE', token: tenantToken });
  assert.equal(c.j.code, 200, JSON.stringify(c.j));
  assert.equal(c.data.cleared, base, '应报告清空条数');
  const h = await req('/api/scripts/history', { token: tenantToken });
  assert.equal(h.data.total, 0);
  assert.deepEqual(h.data.items, []);
  const c2 = await req('/api/scripts/history', { method: 'DELETE', token: tenantToken });
  assert.equal(c2.j.code, 200, '空库重复清空不应报错');
  assert.equal(c2.data.cleared, 0);
});
