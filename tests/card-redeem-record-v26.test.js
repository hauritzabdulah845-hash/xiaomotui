/**
 * H5 v2.6 P1-4 卡密兑换记录：余额前后变化要看得见
 *
 * 覆盖：
 * 1. 静态：服务端兑换记录接口、redeemCard 落账存兑换前后余额、
 *    balance-detail 明细透传前后余额、H5 兑换页记录区（空状态/没有更多了）与明细页余额变化
 * 2. 单元：redeemBalanceText、balanceDetail 透传前后余额
 * 3. 集成：spawn 真实 server，制卡 → 兑换 → GET 兑换记录（含时间、+到账、兑换前后余额）；
 *    明细接口同样带前后余额；未登录应 401
 *
 * 运行：node --test tests/card-redeem-record-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 20420 + (process.pid % 200);
const BASE = 'http://127.0.0.1:' + PORT;

const balDetail = require('../lib/balance-detail');

/* -------------------- 1. 静态 -------------------- */

test('静态：服务端有兑换记录接口，redeemCard 落账存兑换前后余额', () => {
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(srv.includes("'/api/cards/redeem-records'"), '应有 /api/cards/redeem-records 路由');
  assert.ok(srv.includes('const balanceBefore = balanceOf(c.product);'), '兑换前应先取当前余额');
  assert.ok(srv.includes('balanceAfter: balanceBefore + Number(c.quota || 0)'), '应存兑换后余额 = 兑换前 + 卡面额');
  assert.ok(srv.includes('cardCode: c.code'), '兑换记录应存卡密编号');
  assert.ok(srv.includes("String(l.reason || '').startsWith('卡密兑换')"), '记录接口只取卡密兑换，不含位卡核销');
  const lib = fs.readFileSync(path.join(ROOT, 'lib/balance-detail.js'), 'utf8');
  assert.ok(lib.includes('balanceBefore: l.balanceBefore'), '明细应对外透传兑换前余额');
  assert.ok(lib.includes('balanceAfter: l.balanceAfter'), '明细应对外透传兑换后余额');
});

test('静态：H5 兑换页有记录区（空状态/没有更多了），明细页显示余额变化', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.ok(h5.includes('function redeemBalanceText('), '应有余额变化文案纯函数');
  assert.ok(h5.includes('兑换记录'), '兑换页应有兑换记录区');
  assert.ok(h5.includes("api('/api/cards/redeem-records?limit='"), '兑换记录应调服务端记录接口');
  assert.ok(h5.includes('暂无兑换记录'), '应有空状态文案');
  assert.ok(h5.includes('没有更多了'), '翻到底应显示「没有更多了」');
  assert.ok(h5.includes('加载更多'), '多页时应有加载更多');
  assert.ok(h5.includes('余额 '), '记录行应显示兑换前后余额');
  assert.ok(h5.includes('redeemBalanceText(x.balanceBefore, x.balanceAfter)'), '算力明细页也应显示余额变化');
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

test('P1-4 redeemBalanceText：「0→50」，无数据时不编造', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const fn = new Function(extractFn(h5, 'redeemBalanceText') + '; return redeemBalanceText;')();
  assert.equal(fn(0, 50), '0→50');
  assert.equal(fn(120, 170), '120→170');
  assert.equal(fn(null, 50), '', '老记录无前后余额时应返回空串');
  assert.equal(fn(0, null), '');
  assert.equal(fn(undefined, undefined), '');
});

test('P1-4 balanceDetail：兑换条目透传前后余额，非兑换条目为 null', () => {
  const ledgers = [
    { id: 'l1', type: '直播时长', direction: '收入', amount: 50, reason: '卡密兑换 XM-AAAA-BBBB', bizType: '兑换', createdAt: '2026-12-07T10:00:00.000Z', balanceBefore: 0, balanceAfter: 50 },
    { id: 'l2', type: '直播时长', direction: '支出', amount: 5, reason: '开播消耗', bizType: '开播扣费', createdAt: '2026-12-07T11:00:00.000Z' },
  ];
  const d = balDetail.balanceDetail(ledgers, '直播时长', {});
  assert.equal(d.items.length, 2);
  const redeem = d.items.find((x) => x.reason.includes('卡密兑换'));
  assert.equal(redeem.balanceBefore, 0);
  assert.equal(redeem.balanceAfter, 50);
  const spend = d.items.find((x) => x.reason.includes('开播消耗'));
  assert.equal(spend.balanceBefore, null);
  assert.equal(spend.balanceAfter, null);
});

/* -------------------- 3. 集成：真实 server -------------------- */

let child = null;
let dataDir = '';
let tenantToken = '';
let platToken = '';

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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-redeem-v26-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
  const r = await req('/api/register', { method: 'POST', body: { companyName: '兑换测试企业', username: 'redeem1', password: 'Kx9!mP4#qL7$vR' } });
  assert.equal(r.j.code, 200, '注册失败: ' + JSON.stringify(r.j));
  tenantToken = r.data.token;
  // 生卡已限定平台超管（2026-12-08 堵白嫖口子）：制卡改用平台账号，商家只兑换
  const lg = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
  assert.equal(lg.j.code, 200, '平台登录失败: ' + JSON.stringify(lg.j));
  platToken = lg.data.token;
  await req('/api/change-password', { method: 'POST', token: platToken, body: { oldPassword: '123456', newPassword: 'Zx9#Qw7!mK2$vL' } });
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成 P1-4：未登录拉兑换记录应 401，空库 total 为 0', async () => {
  const anon = await req('/api/cards/redeem-records');
  assert.equal(anon.status, 401);
  const empty = await req('/api/cards/redeem-records', { token: tenantToken });
  assert.equal(empty.j.code, 200, JSON.stringify(empty.j));
  assert.equal(empty.data.total, 0);
  assert.deepEqual(empty.data.items, []);
  assert.equal(empty.data.hasMore, false);
});

test('集成 P1-4：制卡 → 兑换 → 记录含时间、+到账、兑换前后余额', async () => {
  const gen = await req('/api/action/generateCardKeys', {
    method: 'POST', token: platToken,
    body: { product: '直播时长', quota: 10, count: 1, batch: 'P1-4测试' },
  });
  assert.equal(gen.j.code, 200, '制卡失败: ' + JSON.stringify(gen.j));
  const code = gen.data.items[0].code;
  assert.ok(code, '应返回卡密编号');

  const before = await req('/api/cards/redeem-records', { token: tenantToken });
  const baseTotal = before.data.total;

  const rd = await req('/api/action/redeemCard', { method: 'POST', token: tenantToken, body: { code } });
  assert.equal(rd.j.code, 200, '兑换失败: ' + JSON.stringify(rd.j));

  const h = await req('/api/cards/redeem-records', { token: tenantToken });
  assert.equal(h.j.code, 200, JSON.stringify(h.j));
  assert.equal(h.data.total, baseTotal + 1);
  assert.equal(h.data.hasMore, false, '只有 1 条时不应提示有更多');
  const rec = h.data.items[0];
  assert.equal(rec.cardCode, code);
  assert.equal(rec.product, '直播时长');
  assert.equal(rec.amount, 10);
  assert.equal(rec.unit, '小时');
  assert.ok(rec.at, '应含兑换时间');
  assert.ok(Math.abs(Date.parse(rec.at) - Date.now()) < 60000, '兑换时间应接近服务端当前时间');
  assert.equal(typeof rec.balanceBefore, 'number', '应含兑换前余额');
  assert.equal(rec.balanceAfter, rec.balanceBefore + 10, '兑换后余额 = 兑换前 + 卡面额，不只记总额');
});

test('集成 P1-4：算力明细接口同样带兑换前后余额', async () => {
  const d = await req('/api/ledgers?type=' + encodeURIComponent('直播时长'), { token: tenantToken });
  assert.equal(d.j.code, 200, JSON.stringify(d.j));
  const redeem = (d.data.items || []).find((x) => String(x.reason || '').startsWith('卡密兑换'));
  assert.ok(redeem, '明细里应有卡密兑换条目');
  assert.equal(typeof redeem.balanceBefore, 'number');
  assert.equal(redeem.balanceAfter, redeem.balanceBefore + 10);
});
