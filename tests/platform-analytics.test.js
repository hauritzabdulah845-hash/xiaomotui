/**
 * 平台 P2 数据分析回归测试（2026-12-06）
 * ─────────────────────────────────────────────────────────────
 * 覆盖：
 *   1. 纯函数：留存矩阵（分母 = 群大小、未来月不灌水）、试用转化（双口径判定）、
 *      流失风险（可解释原因 + 等级）、日活序列
 *   2. HTTP：/api/platform/analytics 权限、结构、真实租户活动能进留存/预警、
 *      导出 CSV 分段完整
 *   3. 交叉验证：转化率与平台总览的租户口径一致（不出现「分析说 3 家转化，
 *      账单只有 1 家付钱」）
 *
 * 运行：node --test tests/platform-analytics.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const an = require('../lib/platform-analytics');

/* ------------------------------------------------------------------ */
/* 1. 纯函数                                                           */
/* ------------------------------------------------------------------ */

const NOW = new Date('2026-12-06T12:00:00+08:00').getTime();
const iso = (d) => new Date(d).toISOString();

test('日历工具：monthOf / addMonths / daysBetween 跨年正确', () => {
  assert.equal(an.monthOf(iso(NOW)), '2026-12');
  assert.equal(an.addMonths('2026-12', 1), '2027-01');
  assert.equal(an.addMonths('2026-01', -1), '2025-12');
  assert.equal(an.addMonths('2026-08', 5), '2027-01');
  assert.equal(an.addMonths('bad', 1), '');
  assert.equal(an.daysBetween('2026-12-01T00:00:00Z', '2026-12-06T00:00:00Z'), 5);
  assert.equal(an.daysBetween('', '2026-12-06T00:00:00Z'), null);
});

test('留存：分母是群大小，未来月份不灌水，首月视为必然活跃', () => {
  const rows = [
    { id: 'a', createdAt: iso(Date.UTC(2026, 9, 5)), activeMonths: ['2026-10', '2026-11', '2026-12'] },
    { id: 'b', createdAt: iso(Date.UTC(2026, 9, 20)), activeMonths: ['2026-10'] },
    { id: 'c', createdAt: iso(Date.UTC(2026, 9, 28)), activeMonths: [] },              // 首月也按活跃算
    { id: 'd', createdAt: iso(Date.UTC(2026, 11, 1)), activeMonths: ['2026-12'] },
  ];
  const r = an.retention(rows, { months: 6, nowMs: NOW });
  assert.equal(r.cohorts.length, 2, '10 月与 12 月两个群');

  const oct = r.cohorts.find((c) => c.cohort === '2026-10');
  assert.equal(oct.size, 3);
  assert.equal(oct.cells[0].active, 3, '首月全部活跃');
  assert.equal(oct.cells[0].rate, 100);
  assert.equal(oct.cells[1].active, 1, '11 月只剩 a');
  assert.equal(oct.cells[1].rate, 33.3);
  assert.equal(oct.cells[2].active, 1, '12 月只剩 a');
  assert.equal(oct.cells[3].rate, null, '尚未到来的月份不给数字');

  const dec = r.cohorts.find((c) => c.cohort === '2026-12');
  assert.equal(dec.cells[1].rate, null, '12 月群的「第 1 月」还没到');

  assert.equal(r.overall.tenants, 4);
  assert.equal(r.overall.cells[1].base, 3, '只有 10 月群到了第 1 月');
  assert.equal(r.overall.cells[1].rate, 33.3);
});

test('留存：空数据不炸，边界月份（开通月=当前月）不产生假留存', () => {
  const empty = an.retention([], { months: 6, nowMs: NOW });
  assert.equal(empty.cohorts.length, 0);
  assert.equal(empty.overall.tenants, 0);
  assert.equal(empty.overall.m1, null);

  const one = an.retention([{ id: 'x', createdAt: new Date(NOW).toISOString(), activeMonths: [] }], { months: 6, nowMs: NOW });
  assert.equal(one.cohorts[0].cells[0].rate, 100);
  assert.equal(one.cohorts[0].cells[1].rate, null);
});

test('试用转化：套餐转正或有过付款都算转化，并算平均转化天数', () => {
  const rows = [
    { id: 'a', createdAt: iso(Date.UTC(2026, 10, 1)), plan: '标准', trialEndsAt: iso(Date.UTC(2026, 10, 8)), convertedAt: iso(Date.UTC(2026, 10, 4)), paidTotal: 399, paidOrders: 1 },
    { id: 'b', createdAt: iso(Date.UTC(2026, 10, 2)), plan: '试用', trialEndsAt: iso(Date.UTC(2026, 10, 9)), convertedAt: iso(Date.UTC(2026, 10, 7)), paidTotal: 99, paidOrders: 1 }, // 还没改套餐但付过钱
    { id: 'c', createdAt: iso(Date.UTC(2026, 10, 3)), plan: '试用', trialEndsAt: iso(Date.UTC(2026, 10, 10)), convertedAt: '', paidTotal: 0, paidOrders: 0 },
    { id: 'd', createdAt: iso(Date.UTC(2026, 9, 1)), plan: '试用', trialEndsAt: iso(Date.UTC(2026, 9, 8)), convertedAt: '', paidTotal: 0, paidOrders: 0 }, // 早已过期没转化
  ];
  const r = an.trialConversion(rows, { months: 6, nowMs: NOW });
  assert.equal(r.totals.trials, 4);
  assert.equal(r.totals.converted, 2, '一个改套餐、一个付过钱');
  assert.equal(r.totals.rate, 50);
  assert.equal(r.totals.avgDaysToConvert, 4, '(3 + 5) / 2');
  assert.equal(r.totals.stillTrial, 3);

  const oct = r.cohorts.find((c) => c.cohort === '2026-10');
  assert.equal(oct.total, 1);
  assert.equal(oct.converted, 0);
  const nov = r.cohorts.find((c) => c.cohort === '2026-11');
  assert.equal(nov.total, 3);
  assert.equal(nov.converted, 2);
  assert.equal(nov.rate, 66.7);

  // 已过期的试用没转化 → 标为「到期未转化」，进临门一脚列表
  const expiredTrial = r.items.find((x) => x.id === 'd');
  assert.equal(expiredTrial.converted, false);
});

test('流失风险：原因可解释、等级可控、健康客户不进列表', () => {
  const rows = [
    { id: 'cold', name: '冷客户', plan: '标准', status: '正常', createdAt: iso(NOW - 60 * 86400000), lastAt: iso(NOW - 40 * 86400000), paidTotal: 399, paidOrders: 1, users: 2, recent14: 0, prev14: 5, activeDays: 10, liveNow: 0 },
    { id: 'warm', name: '温客户', plan: '试用', status: '正常', createdAt: iso(NOW - 30 * 86400000), lastAt: iso(NOW - 12 * 86400000), trialEndsAt: iso(NOW - 2 * 86400000), paidTotal: 0, paidOrders: 0, users: 1, recent14: 1, prev14: 1, activeDays: 4, liveNow: 0 },
    { id: 'hot', name: '健康客户', plan: '专业', status: '正常', createdAt: iso(NOW - 90 * 86400000), lastAt: iso(NOW - 1 * 86400000), paidTotal: 899, paidOrders: 2, users: 3, recent14: 12, prev14: 10, activeDays: 40, liveNow: 1 },
    { id: 'off', name: '已停用', plan: '标准', status: '停用', createdAt: iso(NOW - 90 * 86400000), lastAt: iso(NOW - 40 * 86400000), paidTotal: 0, paidOrders: 0, users: 0 },
    { id: 'never', name: '从没用过', plan: '试用', status: '正常', createdAt: iso(NOW - 20 * 86400000), lastAt: '', paidTotal: 0, paidOrders: 0, users: 0 },
  ];
  const r = an.churnRisk({ rows, nowMs: NOW });
  const byId = Object.fromEntries(r.items.map((x) => [x.id, x]));
  assert.equal(byId.hot, undefined, '健康客户不该进预警');
  assert.equal(byId.off, undefined, '已停用不是流失，是关闭');

  assert.ok(byId.cold, '40 天没动作必须预警');
  assert.equal(byId.cold.level, '高');
  assert.ok(byId.cold.reasons.some((x) => x.includes('40 天')));
  assert.ok(byId.cold.score <= 100 && byId.cold.score >= 60);
  assert.ok(byId.cold.suggestion.includes('电话'));

  assert.ok(byId.warm, '试用已过期 + 两周没动作要预警');
  assert.ok(byId.warm.reasons.some((x) => x.includes('到期')));
  assert.ok(byId.warm.reasons.some((x) => x.includes('未付过款')) || byId.warm.reasons.some((x) => x.includes('未付')));

  assert.ok(byId.never, '从没用过要预警');
  assert.ok(byId.never.reasons.some((x) => x.includes('从未产生业务动作')));
  assert.equal(byId.never.level, '高');

  assert.equal(r.summary.high >= 2, true);
  assert.equal(r.summary.total, 4, '停用的不计入总数统计口径（rows 里共 5 条）');
});

test('活跃画像：近 14 天 / 前 14 天趋势与最后动作时间', () => {
  const events = [
    { at: iso(NOW - 1 * 86400000) }, { at: iso(NOW - 2 * 86400000) }, { at: iso(NOW - 3 * 86400000) },
    { at: iso(NOW - 20 * 86400000) }, { at: iso(NOW - 25 * 86400000) },
    { at: iso(NOW - 100 * 86400000) },   // 窗口外，只影响 lastAt
  ];
  const p = an.activityProfile({ events, createdAt: iso(NOW - 120 * 86400000), nowMs: NOW, windowDays: 90 });
  assert.equal(p.recent14, 3);
  assert.equal(p.prev14, 2);
  assert.equal(p.trendRate, 50);
  assert.equal(p.activeDays, 5, '窗口内 5 个活跃日');
  assert.equal(p.daysSinceLast, 1);
});

test('日活序列：按天连续、缺的天补 0', () => {
  const rows = [
    { activeDaysList: [an.dayOf(iso(NOW)), an.dayOf(iso(NOW - 2 * 86400000))] },
    { activeDaysList: [an.dayOf(iso(NOW))] },
  ];
  const s = an.dailyActive(rows, { days: 4, nowMs: NOW });
  assert.equal(s.length, 4);
  assert.equal(s[3].tenants, 2, '今天 2 家');
  assert.equal(s[1].tenants, 1, '前天 1 家');
  assert.equal(s[0].tenants, 0, '没数据的天补 0');
});

/* ------------------------------------------------------------------ */
/* 2. HTTP                                                             */
/* ------------------------------------------------------------------ */

const ROOT = path.join(__dirname, '..');
const PORT = 19400 + (process.pid % 120);
const BASE = 'http://127.0.0.1:' + PORT;
let child = null;
let dataDir = '';
let ownerToken = '';
let tenantToken = '';
let tenantId = '';

async function req(p, { method = 'GET', token = '', body, raw = false } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) {
    const ab = await r.arrayBuffer();
    // 注意：Node 的 fetch 用 TextDecoder 解码时会剥掉 BOM，所以 text 里看不到 U+FEFF；
    // 验 BOM 必须看原始字节
    return { status: r.status, buf: Buffer.from(ab), text: Buffer.from(ab).toString('utf8') };
  }
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + '/api/health')).ok) return; } catch (e) { /* not up */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-platform-an-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1', BACKUP_ENABLED: '0', LIVE_TICKER: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  const login = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
  assert.equal(login.j.code, 200);
  await req('/api/change-password', { method: 'POST', token: login.data.token, body: { oldPassword: '123456', newPassword: 'Adm!n2026xYz9' } });
  const re = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'Adm!n2026xYz9' } });
  ownerToken = re.data.token;

  const reg = await req('/api/register', { method: 'POST', body: { companyName: '分析测试企业', username: 'antest0001', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.j.code, 200, JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  tenantId = reg.data.tenant.id;

  // 造真实业务动作：调额度（账变 + 通知）+ 下单核销（订单）
  await req('/api/platform/grant', { method: 'POST', token: ownerToken, body: { tenantId, grants: { hours: 20, chars: 50000 }, reason: '分析测试' } });
  const pkgs = await req('/api/pay/packages', { token: tenantToken });
  const pkg = (pkgs.data.packages || [])[0];
  const ord = await req('/api/pay/orders', { method: 'POST', token: tenantToken, body: { packageId: pkg.id } });
  await req('/api/platform/orders/settle', { method: 'POST', token: ownerToken, body: { tenantId, orderNo: ord.data.order.orderNo } });
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('HTTP 权限：企业账号访问分析接口必须 403', async () => {
  const r = await req('/api/platform/analytics', { token: tenantToken });
  assert.equal(r.j.code, 403, JSON.stringify(r.j));
  const csv = await req('/api/platform/analytics/export.csv', { token: tenantToken });
  assert.equal(csv.status, 403);
});

test('HTTP 分析：结构完整，真实业务动作能进活跃与转化统计', async () => {
  const r = await req('/api/platform/analytics?months=6', { token: ownerToken });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  const d = r.data;
  assert.ok(d.retention && Array.isArray(d.retention.cohorts));
  assert.ok(d.retention.overall && Array.isArray(d.retention.overall.cells));
  assert.ok(d.conversion && d.conversion.totals);
  assert.ok(d.churn && Array.isArray(d.churn.items));
  assert.ok(Array.isArray(d.dailyActive) && d.dailyActive.length > 0);

  // 本租户今天刚有动作 → 今天的日活 >= 1
  const today = d.dailyActive[d.dailyActive.length - 1];
  assert.ok(today.tenants >= 1, '今天应有活跃租户，实际：' + JSON.stringify(today));

  // 有已支付订单 → 该租户算转化
  const conv = d.conversion.items.find((x) => x.id === tenantId);
  assert.ok(conv, '试用租户应出现在转化明细里');
  assert.equal(conv.converted, true, '付过款就算转化');
  assert.ok(d.conversion.totals.converted >= 1);

  // 留存里能看到本月群
  assert.ok(d.retention.cohorts.length >= 1);
  assert.ok(d.retention.cohorts.some((c) => c.cells[0].rate === 100), '首月留存恒为 100%');

  // 健康租户（刚刚有动作）不该被预警
  assert.ok(!d.churn.items.some((x) => x.id === tenantId && x.level === '高'), '刚用过的客户不该是高风险');
});

test('HTTP 分析：月份参数生效且有上下界', async () => {
  const r3 = await req('/api/platform/analytics?months=3', { token: ownerToken });
  assert.equal(r3.j.code, 200);
  assert.equal(r3.data.retention.months, 3);
  assert.equal(r3.data.retention.overall.cells.length, 3);

  const r99 = await req('/api/platform/analytics?months=99', { token: ownerToken });
  assert.equal(r99.data.retention.months, 12, '上限 12 个月');

  const r0 = await req('/api/platform/analytics?months=0', { token: ownerToken });
  assert.equal(r0.data.retention.months, 6, '非法值回落默认 6');
});

test('HTTP 分析导出：CSV 三段齐全且含真实数据', async () => {
  const csv = await req('/api/platform/analytics/export.csv?months=6', { token: ownerToken, raw: true });
  assert.equal(csv.status, 200);
  assert.deepEqual([...csv.buf.slice(0, 3)], [0xEF, 0xBB, 0xBF], '带 UTF-8 BOM（Excel 打开不乱码）');
  assert.ok(csv.text.includes('【按开通月留存】'));
  assert.ok(csv.text.includes('【试用转化】'));
  assert.ok(csv.text.includes('【流失预警】'));
  assert.ok(csv.text.includes('分析测试企业') || csv.text.includes('试用租户'), '导出要含租户明细');
});

test('HTTP 分析与大盘口径一致：付费客户数与订单数对得上', async () => {
  const [an1, dash, orders] = await Promise.all([
    req('/api/platform/analytics', { token: ownerToken }),
    req('/api/platform/dashboard', { token: ownerToken }),
    req('/api/platform/orders?all=1', { token: ownerToken }),
  ]);
  const paidOrders = orders.data.items.filter((x) => x.status === 'paid');
  assert.ok(paidOrders.length >= 1);
  const paidTenants = new Set(paidOrders.map((x) => x.tenantId));
  const convertedFromAnalytics = an1.data.conversion.items.filter((x) => x.converted).map((x) => x.id);
  for (const id of paidTenants) {
    assert.ok(convertedFromAnalytics.includes(id), '付过钱的租户必须算已转化：' + id);
  }
  assert.equal(dash.j.code, 200);
  assert.ok(dash.data.totals.paidAmount >= paidOrders.reduce((s, x) => s + x.amountYuan, 0) - 0.01);
});
