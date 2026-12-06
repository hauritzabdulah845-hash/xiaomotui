/**
 * 平台运营 P0 回归测试（2026-12-06）
 * ─────────────────────────────────────────────────────────────
 * 覆盖：
 *   1. 纯函数层：tenantDigest / aggregate / collectOrders / mergeStatements 口径
 *   2. HTTP 层：/api/platform/dashboard、/orders（含导出）、/billing（含导出）、
 *      /grant（调额度/加时长）、/announcements（含指定租户）、/audit（筛选+导出）
 *   3. 权限：非平台账号访问平台接口必须 403；审计越权必须被本租户限定
 *   4. 一致性：调额度后客户余额与账本、大盘营收与订单核销必须对得上
 *
 * 运行：node --test tests/platform-ops.test.js（临时拉起 server，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const insights = require('../lib/platform-insights');

/* ------------------------------------------------------------------ */
/* 1. 纯函数                                                           */
/* ------------------------------------------------------------------ */

const NOW = new Date('2026-12-06T12:00:00+08:00').getTime();
const RANGE = { from: '2026-11-07', to: '2026-12-06', startMs: new Date('2026-11-07T00:00:00+08:00').getTime(), endMs: new Date('2026-12-06T23:59:59+08:00').getTime() };

function demoInput() {
  return {
    tenant: { id: 't_a', name: '甲公司', plan: '标准', status: '正常', trialEndsAt: '2026-12-10T00:00:00.000Z', createdAt: '2026-10-01T00:00:00.000Z' },
    users: [
      { id: 'u1', role: '企业管理员', createdAt: '2026-10-01T00:00:00.000Z' },
      { id: 'u2', role: '运营管理员', createdAt: '2026-12-01T00:00:00.000Z' },
    ],
    orders: [
      { orderNo: 'ZX1', status: 'paid', amountYuan: 399, paidAt: '2026-12-01T03:00:00.000Z', createdAt: '2026-12-01T02:00:00.000Z', channel: 'alipay' },
      { orderNo: 'ZX2', status: 'paid', amountYuan: 100.5, paidAt: '2026-11-20T03:00:00.000Z', createdAt: '2026-11-20T02:00:00.000Z', channel: 'webhook' },
      { orderNo: 'ZX3', status: 'pending', amountYuan: 899, createdAt: '2026-12-05T02:00:00.000Z' },
      { orderNo: 'ZX4', status: 'paid', amountYuan: 999, paidAt: '2026-09-01T03:00:00.000Z', createdAt: '2026-09-01T02:00:00.000Z' }, // 账期外
    ],
    ledgers: [
      { type: '直播时长', direction: '收入', amount: 100, createdAt: '2026-12-01T03:00:00.000Z' },
      { type: '直播时长', direction: '支出', amount: 1.5, createdAt: '2026-12-02T03:00:00.000Z' },
      { type: '合成字数', direction: '支出', amount: 25000, createdAt: '2026-12-02T03:00:00.000Z' },
      { type: '合成字数', direction: '收入', amount: 100000, createdAt: '2026-12-01T03:00:00.000Z' }, // 购买不算消耗
    ],
    tasks: [{ id: 'k1', status: '直播中' }, { id: 'k2', status: '未开播' }],
    sessions: [
      { taskId: 'k1', task: '早场', startedAt: '2026-12-02T01:00:00.000Z', endedAt: '2026-12-02T02:30:00.000Z' },
      { taskId: 'k2', task: '午场', startedAt: '2026-12-03T01:00:00.000Z', endedAt: '' }, // 进行中
    ],
  };
}

test('tenantDigest：营收按 paidAt+账期、待收按 createdAt、TTS 只算支出', () => {
  const d = insights.tenantDigest(Object.assign({ range: RANGE, nowMs: NOW }, demoInput()));
  assert.equal(d.paidAmount, 499.5, '账期内已支付 = 399 + 100.5');
  assert.equal(d.pendingAmount, 899, '待收只算账期内未支付');
  assert.equal(d.paidOrders, 2);
  assert.equal(d.pendingOrders, 1);
  assert.equal(d.ttsChars, 25000, '只统计支出方向，购买入账不算消耗');
  assert.equal(d.liveMinutes, 90, '进行中的场次不计入已结算分钟');
  assert.equal(d.liveNow, 1);
  assert.equal(d.expiringSoon, true, '4 天后到期应命中 7 天内预警');
  assert.equal(d.balances['直播时长'], 98.5);
  assert.equal(d.balances['合成字数'], 75000);
  assert.equal(d.newUsers, 1);
  assert.ok(d.cost.totalCost > 0);
  assert.equal(d.paidTotalAllTime, 1498.5, '累计付费不受账期限制');
});

test('aggregate：跨租户加总 + 按天序列 + 顶部租户 + 到期列表', () => {
  const a = insights.tenantDigest(Object.assign({ range: RANGE, nowMs: NOW }, demoInput()));
  const expiredInput = Object.assign(demoInput(), {
    tenant: { id: 't_b', name: '乙公司', plan: '试用', status: '正常', trialEndsAt: '2026-12-01T00:00:00.000Z', createdAt: '2026-11-01T00:00:00.000Z' },
    orders: [{ orderNo: 'B1', status: 'paid', amountYuan: 10, paidAt: '2026-12-05T03:00:00.000Z', createdAt: '2026-12-05T02:00:00.000Z', channel: 'mock' }],
  });
  const b = insights.tenantDigest(Object.assign({ range: RANGE, nowMs: NOW }, expiredInput));
  const agg = insights.aggregate([a, b], { range: RANGE, nowMs: NOW });

  assert.equal(agg.totals.tenants, 2);
  assert.equal(agg.totals.paidAmount, 509.5);
  assert.equal(agg.totals.pendingAmount, 899);
  assert.equal(agg.totals.expired, 1);
  assert.equal(agg.totals.expiring7, 1);
  assert.equal(agg.totals.trialTenants, 1);
  assert.equal(agg.totals.liveNow, 2);
  assert.equal(agg.totals.ttsChars, 50000);
  assert.equal(agg.topTenants[0].name, '甲公司', '按营收排序');
  assert.equal(agg.expiring.length, 2);
  assert.equal(agg.expiring[0].id, 't_b', '按剩余天数升序，最紧急的在前');

  // 按天序列：日期连续、金额落在正确的日子上
  assert.equal(agg.series.length, 31, '11-07 ~ 12-06 含首尾共 31 天');
  const d1201 = agg.series.find((x) => x.date === '2026-12-01');
  assert.equal(d1201.revenue, 399);
  assert.equal(d1201.orders, 1);
  const d1205 = agg.series.find((x) => x.date === '2026-12-05');
  assert.equal(d1205.revenue, 10);
  const sum = agg.series.reduce((s, x) => s + x.revenue, 0);
  assert.equal(Math.round(sum * 100) / 100, 509.5, '按天序列合计必须等于总营收');
  assert.equal(agg.totals.grossRate <= 100, true);
});

test('collectOrders：状态/关键字/租户/账期筛选与汇总', () => {
  const a = demoInput();
  const entries = [
    { tenant: { id: 't_a', name: '甲公司', plan: '标准' }, orders: a.orders },
  ];
  const all = insights.collectOrders(entries, { range: RANGE });
  assert.equal(all.total, 3, '账期内 3 笔（账期外那笔被过滤）');
  assert.equal(all.summary.paidAmount, 499.5);
  assert.equal(all.summary.pendingAmount, 899);

  const paid = insights.collectOrders(entries, { range: RANGE, status: 'paid' });
  assert.equal(paid.total, 2);
  assert.ok(paid.items.every((x) => x.status === 'paid'));

  const pending = insights.collectOrders(entries, { range: RANGE, status: 'pending' });
  assert.equal(pending.total, 1);

  const byQ = insights.collectOrders(entries, { range: RANGE, q: 'zx3' });
  assert.equal(byQ.total, 1);
  assert.equal(byQ.items[0].orderNo, 'ZX3');

  const otherTenant = insights.collectOrders(entries, { range: RANGE, tenantId: 't_zzz' });
  assert.equal(otherTenant.total, 0);

  const csv = insights.ordersCSV(all.items);
  assert.ok(csv.startsWith('\ufeff'), 'CSV 带 BOM，Excel 打开不乱码');
  assert.ok(csv.includes('甲公司'));
  assert.ok(csv.includes('499.50') || csv.includes('399.00'));
});

test('mergeStatements：多租户对账单加总与 CSV 段结构', () => {
  const mk = (tid, name, mins, income) => ({
    tenant: { id: tid, name, plan: '标准' },
    statement: {
      range: { from: '2026-11-07', to: '2026-12-06' },
      summary: { sessions: 2, settledSessions: 2, runningSessions: 0, minutes: mins, hours: mins / 60, avgMinutes: mins / 2, tasks: 1 },
      byDay: [{ key: '2026-12-02', sessions: 1, minutes: mins, hours: mins / 60 }],
      ledger: [{ type: '直播时长', count: 2, income, expense: 0, net: income }],
      cards: { issued: 1, redeemed: 1 },
      anomalies: [],
    },
  });
  const m = insights.mergeStatements([mk('t_a', '甲公司', 90, 100), mk('t_b', '乙公司', 30, 50)]);
  assert.equal(m.totals.sessions, 4);
  assert.equal(m.totals.minutes, 120);
  assert.equal(m.totals.hours, 2);
  assert.equal(m.totals.income, 150);
  assert.equal(m.byTenant[0].name, '甲公司', '按时长倒序');
  assert.equal(m.byDay.length, 1, '同一天的场次合并为一行');
  assert.equal(m.byDay[0].minutes, 120);
  const csv = insights.statementCSV(m);
  assert.ok(csv.includes('【按租户】'));
  assert.ok(csv.includes('【流水】'));
});

test('buildAlerts：TTS 未配置 / 到期 / 超时未支付', () => {
  const alerts = insights.buildAlerts({
    totals: { tenants: 3 },
    expiring: [
      { id: 'a', name: '甲', expired: true, status: '正常', daysLeft: -2 },
      { id: 'b', name: '乙', expired: false, status: '正常', daysLeft: 2 },
    ],
    hosted: { ttsReady: false },
    orders: [
      { status: 'pending', amountYuan: 100, createdAt: new Date(NOW - 3 * 86400000).toISOString() },
      { status: 'pending', amountYuan: 200, createdAt: new Date(NOW - 3600000).toISOString() }, // 1 小时内，不算超时
    ],
    nowMs: NOW,
  });
  const keys = alerts.map((a) => a.key);
  assert.ok(keys.includes('tts'));
  assert.ok(keys.includes('expired'));
  assert.ok(keys.includes('soon'));
  assert.ok(keys.includes('unpaid'));
  const unpaid = alerts.find((a) => a.key === 'unpaid');
  assert.ok(unpaid.msg.includes('¥100'), '只统计超 24 小时的未支付订单');
});

/* ------------------------------------------------------------------ */
/* 2. HTTP 端到端                                                      */
/* ------------------------------------------------------------------ */

const ROOT = path.join(__dirname, '..');
const PORT = 19800 + (process.pid % 120);
const BASE = 'http://127.0.0.1:' + PORT;
let child = null;
let dataDir = '';
let adminToken = '';
let tenantToken = '';
let tenantId = '';

async function req(p, { method = 'GET', token = '', body, raw = false } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return { status: r.status, text: await r.text(), headers: r.headers };
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch (e) { /* not up yet */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-platform-ops-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1', PAY_MOCK: '1' },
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

  const reg = await req('/api/register', { method: 'POST', body: { companyName: '平台运营测试企业', username: 'opsplatform1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  tenantId = reg.data.tenant.id;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('HTTP 权限：非平台账号访问平台运营接口一律 403', async () => {
  for (const p of ['/api/platform/dashboard', '/api/platform/orders', '/api/platform/billing', '/api/platform/announcements']) {
    const r = await req(p, { token: tenantToken });
    assert.equal(r.j.code, 403, p + ' 应拒绝非平台账号，实际：' + JSON.stringify(r.j));
  }
  const grant = await req('/api/platform/grant', { method: 'POST', token: tenantToken, body: { tenantId, grants: { hours: 10 }, reason: 'x' } });
  assert.equal(grant.j.code, 403, '调额度必须仅平台');
  const settle = await req('/api/platform/orders/settle', { method: 'POST', token: tenantToken, body: { tenantId, orderNo: 'ZX' } });
  assert.equal(settle.j.code, 403, '核销必须仅平台');
});

test('HTTP 大盘：租户数 / 营收口径 / 结构完整', async () => {
  const r = await req('/api/platform/dashboard', { token: adminToken });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  const d = r.data;
  assert.ok(d.totals.tenants >= 2, '至少平台 + 测试租户');
  assert.ok(Array.isArray(d.series) && d.series.length === 30, '默认账期最近 30 天（resolveRange 口径）');
  assert.ok(Array.isArray(d.expiring));
  assert.ok(Array.isArray(d.alerts));
  assert.ok(d.platform && d.platform.version, '要带版本与运行状态');
  assert.equal(typeof d.totals.paidAmount, 'number');
  assert.ok(Array.isArray(d.topTenants));
  assert.ok(d.hosted && 'ttsReady' in d.hosted);
});

test('HTTP 调额度：客户余额增加、账本与通知落库、可审计、负数扣减防透支', async () => {
  const before = await req('/api/me', { token: tenantToken });
  const h0 = before.data.balances['直播时长'];
  const c0 = before.data.balances['合成字数'];

  const g = await req('/api/platform/grant', {
    method: 'POST', token: adminToken,
    body: { tenantId, grants: { hours: 24, chars: 50000 }, addDays: 15, reason: '回归测试补贴' },
  });
  assert.equal(g.j.code, 200, JSON.stringify(g.j));
  assert.ok(g.j.msg.includes('直播时长+24'));

  const after = await req('/api/me', { token: tenantToken });
  assert.equal(after.data.balances['直播时长'], h0 + 24);
  assert.equal(after.data.balances['合成字数'], c0 + 50000);
  assert.ok(after.data.tenant.daysLeft > 15, '加时长后剩余天数应增加');

  // 客户侧应看到「账户额度调整」通知
  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.ok((boot.data.notices || []).some((n) => n.title === '账户额度调整'), '客户应收到调账通知');

  // 缺少原因直接拒绝
  const noReason = await req('/api/platform/grant', { method: 'POST', token: adminToken, body: { tenantId, grants: { hours: 1 } } });
  assert.equal(noReason.j.code, 400);

  // 扣减超过余额 → 400，且余额不变
  const over = await req('/api/platform/grant', { method: 'POST', token: adminToken, body: { tenantId, grants: { hours: -(h0 + 24 + 999) }, reason: '越界扣减' } });
  assert.equal(over.j.code, 400, '不允许扣成负数');
  const still = await req('/api/me', { token: tenantToken });
  assert.equal(still.data.balances['直播时长'], h0 + 24);

  // 审计里能查到这次调账
  const audit = await req('/api/audit?module=' + encodeURIComponent('平台') + '&action=' + encodeURIComponent('调整租户额度'), { token: adminToken });
  assert.ok((audit.data.items || []).some((a) => a.tenantId === tenantId), '调账必须进审计');
});

test('HTTP 订单：下单 → 全站视图 → 线下核销 → 营收与额度同步', async () => {
  // 平台开启沙箱核销，租户自己下一笔单（不支付）
  await req('/api/pay/config', { method: 'POST', token: adminToken, body: { payProvider: 'mock', payMockEnabled: false } });
  const pkgs = await req('/api/pay/packages', { token: tenantToken });
  const pkg = (pkgs.data.packages || [])[0];
  assert.ok(pkg, '应该有默认套餐');
  const created = await req('/api/pay/orders', { method: 'POST', token: tenantToken, body: { packageId: pkg.id } });
  assert.equal(created.j.code, 200, JSON.stringify(created.j));
  const orderNo = created.data.order.orderNo;

  const dash0 = await req('/api/platform/dashboard', { token: adminToken });
  const pending0 = dash0.data.totals.pendingAmount;

  const list = await req('/api/platform/orders?q=' + encodeURIComponent(orderNo), { token: adminToken });
  assert.equal(list.j.code, 200);
  assert.equal(list.data.total, 1, '按订单号能搜到');
  const row = list.data.items[0];
  assert.equal(row.tenantId, tenantId);
  assert.equal(row.status, 'pending');
  assert.equal(row.amountYuan, pkg.priceYuan);

  const me0 = await req('/api/me', { token: tenantToken });
  const hours0 = me0.data.balances['直播时长'];

  const settle = await req('/api/platform/orders/settle', {
    method: 'POST', token: adminToken,
    body: { tenantId, orderNo, tradeNo: 'BANK-2026-001', note: '线下对公转账' },
  });
  assert.equal(settle.j.code, 200, JSON.stringify(settle.j));

  const me1 = await req('/api/me', { token: tenantToken });
  assert.equal(me1.data.balances['直播时长'], hours0 + (Number(pkg.liveHours) || 0), '核销后额度立即到账');

  const again = await req('/api/platform/orders/settle', { method: 'POST', token: adminToken, body: { tenantId, orderNo } });
  assert.equal(again.j.code, 400, '重复核销必须拒绝');

  const dash1 = await req('/api/platform/dashboard', { token: adminToken });
  assert.ok(dash1.data.totals.pendingAmount < pending0, '待收应减少');
  assert.ok(dash1.data.totals.paidAmount >= pkg.priceYuan, '营收应包含这笔订单');

  const csv = await req('/api/platform/orders/export.csv?all=1', { token: adminToken, raw: true });
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes(orderNo), '导出的 CSV 必须包含该订单');
});

test('HTTP 账单：合并多租户 + 导出 CSV', async () => {
  const r = await req('/api/platform/billing', { token: adminToken });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.ok(r.data.totals.tenants >= 2);
  assert.ok(Array.isArray(r.data.byTenant));
  assert.ok(Array.isArray(r.data.ledger));
  const csv = await req('/api/platform/billing/export.csv', { token: adminToken, raw: true });
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes('【按租户】'));
  assert.ok(csv.text.includes('【流水】'));
});

test('HTTP 公告：按人群/指定租户下发，租户可见，撤回后消失', async () => {
  const post = await req('/api/platform/announcements', {
    method: 'POST', token: adminToken,
    body: { title: '系统升级通知', content: '12 月 20 日 02:00-04:00 升级，期间暂停开播。', level: '重要', audience: 'all' },
  });
  assert.equal(post.j.code, 200, JSON.stringify(post.j));
  assert.equal(post.data.delivered, 1, '只有 1 个正常租户（平台自身不算）');

  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.ok((boot.data.announcements || []).some((a) => a.title === '系统升级通知'), '租户登录应看到公告');

  const mine = await req('/api/announcements', { token: tenantToken });
  assert.ok(mine.data.items.some((a) => a.title === '系统升级通知'));

  // 指定租户：选中的能看到，没选中的看不到
  const sel = await req('/api/platform/announcements', {
    method: 'POST', token: adminToken,
    body: { title: '专属优惠', content: '仅对指定租户可见', audience: 'selected', targets: tenantId },
  });
  assert.equal(sel.j.code, 200, JSON.stringify(sel.j));
  const mine2 = await req('/api/announcements', { token: tenantToken });
  assert.ok(mine2.data.items.some((a) => a.title === '专属优惠'));

  // 再开一个仍是试用期的租户：验证人群口径按「套餐」而不是「有没有付过钱」
  const reg2 = await req('/api/register', { method: 'POST', body: { companyName: '第二大盘测试企业', username: 'opsplatform2', password: 'Zx9!qW7#mK3$w' } });
  assert.equal(reg2.j.code, 200, JSON.stringify(reg2.j));
  const trialToken = reg2.data.token;

  const paidAnn = await req('/api/platform/announcements', {
    method: 'POST', token: adminToken,
    body: { title: '仅付费可见', content: '付费租户专享', audience: 'paid' },
  });
  assert.equal(paidAnn.j.code, 200);
  assert.equal(paidAnn.data.delivered, 1, '只有套餐非试用/非 OEM 的租户收到');
  const trialSees = await req('/api/announcements', { token: trialToken });
  assert.ok(!trialSees.data.items.some((a) => a.title === '仅付费可见'), '试用租户看不到付费人群公告');
  const trialAnn = await req('/api/platform/announcements', {
    method: 'POST', token: adminToken,
    body: { title: '试用期提醒', content: '试用快到期', audience: 'trial' },
  });
  assert.equal(trialAnn.data.delivered, 1, '试用人群只发给试用租户');
  assert.ok((await req('/api/announcements', { token: trialToken })).data.items.some((a) => a.title === '试用期提醒'));

  const del = await req('/api/platform/announcements/' + post.data.id, { method: 'DELETE', token: adminToken });
  assert.equal(del.j.code, 200);
  const mine4 = await req('/api/announcements', { token: tenantToken });
  assert.ok(!mine4.data.items.some((a) => a.title === '系统升级通知'), '撤回后租户侧立即消失');
});

test('HTTP 审计：筛选、分页、租户名映射、越权被限定本租户、导出 CSV', async () => {
  const all = await req('/api/audit?limit=50', { token: adminToken });
  assert.equal(all.j.code, 200);
  assert.ok(all.data.total > 0);
  assert.ok(all.data.items.every((a) => a.tenantName), '每条都要带企业名');
  assert.ok(Array.isArray(all.data.modules) && all.data.modules.length > 0);

  const byModule = await req('/api/audit?module=' + encodeURIComponent('平台') + '&limit=50', { token: adminToken });
  assert.ok(byModule.data.items.every((a) => a.module === '平台'));

  const byTenant = await req('/api/audit?tenantId=' + encodeURIComponent(tenantId) + '&limit=50', { token: adminToken });
  assert.ok(byTenant.data.items.every((a) => a.tenantId === tenantId));

  const byQ = await req('/api/audit?q=' + encodeURIComponent('公告'), { token: adminToken });
  assert.ok(byQ.data.total >= 1);

  // 企业管理员传入别人的 tenantId 也只能看到自己的
  const leak = await req('/api/audit?tenantId=platform&limit=50', { token: tenantToken });
  assert.ok(leak.j.code === 200, JSON.stringify(leak.j));
  assert.ok(leak.data.items.every((a) => a.tenantId === tenantId || a.tenantId === ''), '不能跨租户看到别家日志');

  const csv = await req('/api/audit/export.csv?module=' + encodeURIComponent('平台'), { token: adminToken, raw: true });
  assert.equal(csv.status, 200);
  assert.ok(csv.text.includes('时间,租户,操作人'));
});

test('HTTP 平台总览兼容：/api/platform/overview 带到期天数与余额', async () => {
  const r = await req('/api/platform/overview', { token: adminToken });
  assert.equal(r.j.code, 200);
  const t = (r.data.tenants || []).find((x) => x.id === tenantId);
  assert.ok(t, '租户列表应包含测试租户');
  assert.equal(typeof t.daysLeft, 'number');
  assert.ok(t.balances && typeof t.balances['直播时长'] === 'number');
  assert.equal(typeof t.liveNow, 'number');
});
