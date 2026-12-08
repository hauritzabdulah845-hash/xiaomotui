/**
 * 白嫖额度口子封堵（2026-12-08）
 * 1. 租户企业管理员生卡/发位卡被拒（403），平台超管仍可生卡/发卡
 * 2. 租户经通用 CRUD 直写 ledgers/cardKeys/seatCards 被拒（POST/PUT/DELETE）
 * 3. 平台超管手工调账（CRUD 写平台账本）仍可用
 * 4. 商家兑换平台卡仍到账；平台调额度正常流水不受影响
 * 5. 前端商家端隐藏生卡/发卡与账单增删改入口（静态断言）
 * 运行：node --test tests/plug-quota-holes-v26.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 20600 + (process.pid % 200);
const BASE = 'http://127.0.0.1:' + PORT;
const PW_ADMIN = 'Zx9#Qw7!mK2$vL';
const PW_TENANT = 'Hg8@Rt5!pN3#wQ';

let child = null;
let dataDir = '';
let platToken = '';
let tenantToken = '';
let tenantId = '';

async function req(p, { method = 'GET', token = '', body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return; } catch (e) { /* retry */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

function balanceOf(ledgers, type) {
  return (ledgers || []).filter((l) => l.type === type)
    .reduce((s, l) => s + (l.direction === '收入' ? Number(l.amount) : -Number(l.amount)), 0);
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-plug-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
  const login = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
  assert.equal(login.j.code, 200, JSON.stringify(login.j));
  platToken = login.data.token;
  const ch = await req('/api/change-password', { method: 'POST', token: platToken, body: { oldPassword: '123456', newPassword: PW_ADMIN } });
  assert.equal(ch.j.code, 200, JSON.stringify(ch.j));
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '堵口子测试企业', username: 'plugtenant1', password: PW_TENANT } });
  assert.equal(reg.j.code, 200, JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  tenantId = reg.data.tenant.id;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('口子1：租户企业管理员生卡/发位卡被拒，平台超管仍可', async () => {
  const gen = await req('/api/action/generateCardKeys', { method: 'POST', token: tenantToken, body: { count: 5, product: '直播时长', quota: 100 } });
  assert.equal(gen.status, 403, '商家生卡应 403，实际 ' + gen.status + ' ' + JSON.stringify(gen.j));
  assert.match(gen.j.msg || '', /仅平台超管/);

  const seat = await req('/api/action/issueSeatCard', { method: 'POST', token: tenantToken, body: { quota: 100 } });
  assert.equal(seat.status, 403, '商家发位卡应 403，实际 ' + seat.status);
  assert.match(seat.j.msg || '', /仅平台超管/);

  const okGen = await req('/api/action/generateCardKeys', { method: 'POST', token: platToken, body: { count: 1, product: '直播时长', quota: 5 } });
  assert.equal(okGen.j.code, 200, '平台超管生卡应可用: ' + JSON.stringify(okGen.j));
  assert.ok(okGen.data.items[0].code);

  const okSeat = await req('/api/action/issueSeatCard', { method: 'POST', token: platToken, body: { quota: 10 } });
  assert.equal(okSeat.j.code, 200, '平台超管发位卡应可用: ' + JSON.stringify(okSeat.j));
});

test('口子2：租户 CRUD 直写账本/卡密/位卡被拒，余额不变', async () => {
  const boot0 = await req('/api/bootstrap', { token: tenantToken });
  const before = balanceOf(boot0.data.ledgers, '直播时长');

  for (const coll of ['ledgers', 'cardKeys', 'seatCards']) {
    const post = await req('/api/' + coll, { method: 'POST', token: tenantToken, body: { type: '直播时长', direction: '收入', amount: 999, reason: '白嫖', code: 'XM-HACK-HACK', product: '直播时长', quota: 999, status: '未使用' } });
    assert.equal(post.status, 403, coll + ' POST 应 403，实际 ' + post.status);
    assert.match(post.j.msg || '', /不允许直接修改/);
  }
  const rows = boot0.data.ledgers || [];
  assert.ok(rows.length > 0);
  const put = await req('/api/ledgers/' + rows[0].id, { method: 'PUT', token: tenantToken, body: { amount: 99999 } });
  assert.equal(put.status, 403, '账本 PUT 应 403');
  const del = await req('/api/ledgers/' + rows[0].id, { method: 'DELETE', token: tenantToken });
  assert.equal(del.status, 403, '账本 DELETE 应 403');

  const boot1 = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(balanceOf(boot1.data.ledgers, '直播时长'), before, '直写被拒后余额不得变化');
});

test('平台超管手工调账仍可用，商家兑平台卡与平台调额度不受影响', async () => {
  // 平台超管经 CRUD 写平台账本（手工调账能力保留）
  const manual = await req('/api/ledgers', { method: 'POST', token: platToken, body: { type: '算力', direction: '收入', amount: 1, reason: '手工调账测试' } });
  assert.equal(manual.j.code, 200, '平台超管手工调账应可用: ' + JSON.stringify(manual.j));

  // 商家兑换平台发的卡到账
  const gen = await req('/api/action/generateCardKeys', { method: 'POST', token: platToken, body: { count: 1, product: '直播时长', quota: 7 } });
  const code = gen.data.items[0].code;
  const boot0 = await req('/api/bootstrap', { token: tenantToken });
  const before = balanceOf(boot0.data.ledgers, '直播时长');
  const rd = await req('/api/action/redeemCard', { method: 'POST', token: tenantToken, body: { code } });
  assert.equal(rd.j.code, 200, '商家兑平台卡应成功: ' + JSON.stringify(rd.j));
  const boot1 = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(balanceOf(boot1.data.ledgers, '直播时长'), before + 7);

  // 平台调额度正常落账
  const grant = await req('/api/platform/grant', { method: 'POST', token: platToken, body: { tenantId, grants: { compute: 100 }, reason: '堵口子回归' } });
  assert.equal(grant.j.code, 200, JSON.stringify(grant.j));
  const boot2 = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(balanceOf(boot2.data.ledgers, '算力'), 150); // 试用 50 + 调额度 100
});

test('静态：商家端前端隐藏生卡/发卡与账单增删改入口', () => {
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.ok(app.includes("!isPlatform() && (a.action === 'generateCardKeys' || a.action === 'issueSeatCard')"), 'PC 应隐藏生卡/发卡');
  assert.ok(app.includes("['ledgers', 'cardKeys', 'seatCards'].includes(m.coll)"), 'PC 账本类页面应锁增删改');
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.ok(h5.includes('(STATE.ctx && STATE.ctx.isPlatform) ? `<button class="card-more" id="bhGenCardsBtn">'), 'H5 批量生卡只对平台显示');
  assert.ok(!h5.includes('管理员可在「我的 → 批量生卡」生成'), 'H5 不得再提示商家自生卡');
});
