/**
 * A 批收费前必修回归测试（2026-12-04 审计修复）
 * 覆盖：exportAll 权限与脱敏 / exchangeBalance 扣费校验 / purchaseVoiceSlot 扣费校验 /
 *       卡密跨租户兑换与防重 / 试用口径发放数值 / 弹幕未连接状态诚实化
 * 运行：node --test tests/security-billing.test.js（会临时拉起一个 server 实例，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 19000 + (process.pid % 500);
const BASE = 'http://127.0.0.1:' + PORT;

const PW_ADMIN = 'Zx9#Qw7!mK2$vL';
const PW_TENANT = 'Hg8@Rt5!pN3#wQ';
const PW_TENANT2 = 'Jk6%Ty4!uM9#sD';
const PW_STAFF_INIT = 'Vb5#Nm8!qW2@eR';
const PW_STAFF = 'Cf7$Gh3!jK6#lZ';

let child = null;
let dataDir = '';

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
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch (e) { /* not up yet */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

async function login(username, password) {
  const r = await req('/api/login', { method: 'POST', body: { username, password } });
  assert.equal(r.j.code, 200, 'login ' + username + ' 失败: ' + JSON.stringify(r.j));
  return r.data.token;
}

async function changePw(token, oldPassword, newPassword) {
  const r = await req('/api/change-password', { method: 'POST', token, body: { oldPassword, newPassword } });
  assert.equal(r.j.code, 200, '改密失败: ' + JSON.stringify(r.j));
}

function balanceOf(ledgers, type) {
  return (ledgers || []).filter((l) => l.type === type)
    .reduce((s, l) => s + (l.direction === '收入' ? Number(l.amount) : -Number(l.amount)), 0);
}

let platToken = '';
let tenantToken = '';
let tenant2Token = '';
let staffToken = '';
let registerTrial = null;
let tenantId = '';

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-sec-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  // 平台超管：初始口令首登强制改密
  platToken = await login('admin', '123456');
  await changePw(platToken, '123456', PW_ADMIN);

  // 注册两个企业租户
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '回归测试企业甲', username: 'tenantadmin1', password: PW_TENANT } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  tenantId = reg.data.tenant.id;
  registerTrial = reg.data.trial;
  const reg2 = await req('/api/register', { method: 'POST', body: { companyName: '回归测试企业乙', username: 'tenantadmin2', password: PW_TENANT2 } });
  assert.equal(reg2.j.code, 200, '注册2失败: ' + JSON.stringify(reg2.j));
  tenant2Token = reg2.data.token;

  // 租户内建普通用户并完成首登改密
  const cu = await req('/api/action/createUser', { method: 'POST', token: tenantToken, body: { username: 'staffuser1', password: PW_STAFF_INIT, role: '普通用户' } });
  assert.equal(cu.j.code, 200, '建用户失败: ' + JSON.stringify(cu.j));
  staffToken = await login('staffuser1', PW_STAFF_INIT);
  await changePw(staffToken, PW_STAFF_INIT, PW_STAFF);
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('试用口径：新租户发放 14 天 / 2 小时 / 3 万字 / 50 算力 / 100 点数 + 1 个已激活试用直播位', async () => {
  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(boot.j.code, 200);
  const ledgers = boot.data.ledgers;
  assert.equal(balanceOf(ledgers, '算力'), 50, '试用算力只够克隆 1 个音色');
  assert.equal(balanceOf(ledgers, '直播时长'), 2);
  assert.equal(balanceOf(ledgers, '合成字数'), 30000);
  assert.equal(balanceOf(ledgers, '点数'), 100);
  const me = await req('/api/me', { token: tenantToken });
  assert.ok(me.data.tenant.daysLeft >= 13 && me.data.tenant.daysLeft <= 14, 'daysLeft=' + me.data.tenant.daysLeft);
  assert.deepEqual(
    { days: registerTrial.days, liveHours: registerTrial.liveHours, ttsChars: registerTrial.ttsChars, compute: registerTrial.compute, points: registerTrial.points },
    { days: 14, liveHours: 2, ttsChars: 30000, compute: 50, points: 100 }
  );
  // 开通自带 1 个直播位且开箱已激活；再点激活不能二次发放时长（试用时长只发一次）
  const seats = boot.data.liveSeats || [];
  assert.equal(seats.length, 1, '新租户应自带 1 个直播位');
  assert.equal(seats[0].status, '已激活', '试用直播位开箱即已激活，不用再花算力买');
  const act = await req('/api/action/activateSeat', { method: 'POST', token: tenantToken, body: { id: seats[0].id } });
  assert.equal(act.j.code, 200);
  assert.equal(act.data.activated, false, '试用席位重复激活应幂等');
  assert.equal(act.data.grantedHours, 0, '试用席位重复激活不得二次发放时长');
  const boot2 = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(balanceOf(boot2.data.ledgers, '直播时长'), 2, '激活后试用时长仍是 2 小时，没有翻倍');
});

test('exportAll：普通用户 403，管理员导出已脱敏', async () => {
  const denied = await req('/api/action/exportAll', { method: 'POST', token: staffToken, body: {} });
  assert.equal(denied.status, 403, '普通用户 exportAll 应 403，实际 ' + denied.status);

  await req('/api/saveSettings', { method: 'POST', token: tenantToken, body: { ttsProvider: 'aliyun', ttsApiKey: 'sk-secret-test-123456' } });
  const ok = await req('/api/action/exportAll', { method: 'POST', token: tenantToken, body: {} });
  assert.equal(ok.j.code, 200);
  const data = ok.data.data;
  assert.notEqual(data.settings.ttsApiKey, 'sk-secret-test-123456', '导出不得含密钥明文');
  assert.ok(!String(data.settings.ttsApiKey || '').includes('secret-test'));
  for (const u of data.users || []) {
    assert.ok(!('password' in u), '导出用户不得含密码哈希');
    assert.ok(!('aiApiKey' in u), '导出用户不得含 aiApiKey');
  }
});

test('exchangeBalance：余额不足拒绝、rate 真实折算、非法参数拒绝', async () => {
  const over = await req('/api/action/exchangeBalance', { method: 'POST', token: tenantToken, body: { from: '算力', to: '余额', amount: 999999 } });
  assert.notEqual(over.j.code, 200);
  assert.match(over.j.msg || '', /余额不足/);

  const same = await req('/api/action/exchangeBalance', { method: 'POST', token: tenantToken, body: { from: '算力', to: '算力', amount: 1 } });
  assert.notEqual(same.j.code, 200);

  const neg = await req('/api/action/exchangeBalance', { method: 'POST', token: tenantToken, body: { from: '算力', to: '余额', amount: -5 } });
  assert.notEqual(neg.j.code, 200);

  const badType = await req('/api/action/exchangeBalance', { method: 'POST', token: tenantToken, body: { from: '比特币', to: '余额', amount: 1 } });
  assert.notEqual(badType.j.code, 200);

  const ok = await req('/api/action/exchangeBalance', { method: 'POST', token: tenantToken, body: { from: '算力', to: '余额', amount: 40, rate: 0.5 } });
  assert.equal(ok.j.code, 200, JSON.stringify(ok.j));
  assert.equal(ok.data.credited, 20);

  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(balanceOf(boot.data.ledgers, '算力'), 10); // 试用 50 - 兑换 40
  assert.equal(balanceOf(boot.data.ledgers, '余额'), 20);
});

test('purchaseVoiceSlot：超上限与余额不足拒绝，正常购买扣费', async () => {
  // 试用算力只剩 10，先由平台补 1000（模拟充值后购买音色槽位）
  const grant = await req('/api/platform/grant', { method: 'POST', token: platToken, body: { tenantId, grants: { compute: 1000 }, reason: '回归测试补算力' } });
  assert.equal(grant.j.code, 200, '平台补算力失败: ' + JSON.stringify(grant.j));
  const cap = await req('/api/action/purchaseVoiceSlot', { method: 'POST', token: tenantToken, body: { slots: 101 } });
  assert.notEqual(cap.j.code, 200);
  assert.match(cap.j.msg || '', /最多/);

  const poor = await req('/api/action/purchaseVoiceSlot', { method: 'POST', token: tenantToken, body: { slots: 100 } });
  assert.notEqual(poor.j.code, 200);
  assert.match(poor.j.msg || '', /余额不足/);

  const ok = await req('/api/action/purchaseVoiceSlot', { method: 'POST', token: tenantToken, body: { slots: 2 } });
  assert.equal(ok.j.code, 200, JSON.stringify(ok.j));
  assert.equal(ok.data.cost, 100);
  assert.equal(ok.data.slots, 2);

  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(balanceOf(boot.data.ledgers, '算力'), 910); // 10 + 平台补 1000 - 2 个槽位 100
});

test('卡密跨租户：平台生成的卡商户可兑换、入账正确、不可重复兑换', async () => {
  const gen = await req('/api/action/generateCardKeys', { method: 'POST', token: platToken, body: { count: 1, product: '直播时长', quota: 5 } });
  assert.equal(gen.j.code, 200, JSON.stringify(gen.j));
  const code = gen.data.items[0].code;
  assert.ok(code);

  const redeem = await req('/api/action/redeemCard', { method: 'POST', token: tenantToken, body: { code } });
  assert.equal(redeem.j.code, 200, '跨租户兑换失败: ' + JSON.stringify(redeem.j));

  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(balanceOf(boot.data.ledgers, '直播时长'), 7); // 试用 2 + 卡密 5

  const again = await req('/api/action/redeemCard', { method: 'POST', token: tenantToken, body: { code } });
  assert.notEqual(again.j.code, 200);
  assert.match(again.j.msg || '', /已于|已使用/);

  const other = await req('/api/action/redeemCard', { method: 'POST', token: tenant2Token, body: { code } });
  assert.notEqual(other.j.code, 200, '另一租户不得重复兑换同一张平台卡');

  const bogus = await req('/api/action/redeemCard', { method: 'POST', token: tenantToken, body: { code: 'XM-NOPE-NOPE' } });
  assert.notEqual(bogus.j.code, 200);
  assert.match(bogus.j.msg || '', /不存在/);
});

test('弹幕状态诚实化：companion 未回传事件时为 waiting 且 connected=false', async () => {
  const add = await req('/api/liveTasks', { method: 'POST', token: tenantToken, body: { name: '回归测试任务', platform: '抖音' } });
  assert.equal(add.j.code, 200, JSON.stringify(add.j));
  const taskId = add.data.id;

  const start = await req('/api/barrage/start', { method: 'POST', token: tenantToken, body: { taskId, shareUrl: 'https://live.douyin.com/123456789', mode: 'auto' } });
  assert.equal(start.j.code, 200, JSON.stringify(start.j));
  assert.equal(start.data.status, 'waiting', '未真正连接不得显示 listening/running，实际 ' + start.data.status);
  assert.equal(start.data.connected, false);

  const status = await req('/api/barrage/status?taskId=' + encodeURIComponent(taskId), { token: tenantToken });
  assert.equal(status.j.code, 200);
  assert.equal(status.data.active.status, 'waiting');
  assert.equal(status.data.active.connected, false);
});
