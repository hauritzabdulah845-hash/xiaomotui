/**
 * 正式使用就绪 · 建议处理四项回归测试（2026-12-05）
 * 1) 假数据代码已删：completeAcq / generateOpinion / 种子演示卡密写死值不存在于源码；
 *    重启恢复诚实化：训练中(无服务商任务)→训练失败、真实复刻保持训练中、合成中→合成失败、
 *    获客执行中→已中断、实名审核中不变，且不产生假线索。
 * 2) H5「演示卡密」文案已改为「我的卡密」。
 * 3) PC 租户列表有到期筛选（data-exp-filter）。
 * 4) 服务端日志落盘：按天生成 logs/server-YYYY-MM-DD.log，脱敏不写密码/令牌/卡密。
 * 运行：node --test tests/production-suggestions.test.js（临时拉起 server，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.join(__dirname, '..');
const PORT = 19980 + (process.pid % 15);
const BASE = 'http://127.0.0.1:' + PORT;

let child = null;
let dataDir = '';
let logDir = '';
let adminToken = '';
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
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return; } catch (e) { /* 未起 */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

function startServer() {
  const c = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, LOG_DIR: logDir, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  c.stderr.on('data', () => {});
  return c;
}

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

function rows(db, coll, tid) {
  return db.prepare('SELECT data FROM docs WHERE tenantId = ? AND coll = ? ORDER BY ord').all(tid, coll)
    .map((r) => JSON.parse(r.data)).filter((x) => x && typeof x === 'object' && !Array.isArray(x));
}

test('静态断言：假数据代码与写死卡密已删，文案与筛选已就位', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.ok(!server.includes('function completeAcq'), 'completeAcq 假线索生成器应已删除');
  assert.ok(!server.includes('function generateOpinion'), 'generateOpinion 舆情随机数函数应已删除');
  assert.ok(!server.includes('XM-8F2K-3Q7D') && !server.includes('XM-5T9B-6M1P'), '种子演示卡密写死值应已删除');
  assert.ok(!server.includes("v.status = '已认证'"), '重启不应再把审核中实名假标已认证');
  assert.ok(h5.includes('点击下方我的卡密快速填入'), 'H5 卡密文案应为「我的卡密」');
  assert.ok(!h5.includes('演示卡密'), 'H5 不应再有「演示卡密」文案');
  assert.ok(app.includes('data-exp-filter'), 'PC 租户列表应有到期筛选按钮');
  assert.ok(app.includes('TENANT_EXPIRY_FILTER'), 'PC 租户列表应有到期筛选状态');
});

test('file-logger：脱敏与按天落盘', async () => {
  const fl = require('../lib/file-logger');
  assert.equal(fl.redact('{"password":"abc123"}'), '{"password":"***"}');
  assert.equal(fl.redact('token=xyz789&ok=1'), 'token=***&ok=1');
  assert.equal(fl.redact('Bearer abcdef123456'), 'Bearer ***');
  assert.equal(fl.redact('卡密 XM-AB12-CD34 已兑换'), '卡密 XM-****-**** 已兑换');
  assert.equal(fl.redact('正常日志无敏感内容'), '正常日志无敏感内容');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-filelog-'));
  try {
    fl.init(dir);
    fl.info('test', 'hello password=should-not-appear');
    fl.close();
    await new Promise((res) => setTimeout(res, 300)); // 等流刷盘
    const files = fs.readdirSync(dir).filter((f) => /^server-\d{4}-\d{2}-\d{2}\.log$/.test(f));
    assert.equal(files.length, 1, '应生成一个按天日志文件');
    const text = fs.readFileSync(path.join(dir, files[0]), 'utf8');
    assert.ok(text.includes('[INFO] [test] hello'), '日志行应落盘');
    assert.ok(!text.includes('should-not-appear'), '密码不应明文落盘');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-prod-sugg-data-'));
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-prod-sugg-logs-'));
  child = startServer();
  await waitHealth();
  adminToken = await loginFresh('admin', '123456', 'Sugg!2026xYz9');
  const created = await req('/api/platform/tenants', {
    method: 'POST', token: adminToken,
    body: { name: '建议处理回归测试企业', adminUsername: 'suggadmin1', adminPassword: 'Sugg!2026xYz9', plan: '试用', days: 30, demo: true },
  });
  assert.equal(created.j.code, 200, '平台开户失败: ' + JSON.stringify(created.j));
  tenantId = created.data.id;
  assert.ok(tenantId);
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  if (logDir) fs.rmSync(logDir, { recursive: true, force: true });
});

test('重启恢复诚实化：未完成任务标失败/中断，不假完成、不产假线索', async () => {
  // 停服后注入未完成任务（模拟重启前状态）
  child.kill('SIGKILL');
  await new Promise((res) => setTimeout(res, 400));
  const dbFile = path.join(dataDir, 'omnigrowth.db');
  let db = new DatabaseSync(dbFile);
  const nowIso = new Date().toISOString();
  const ins = db.prepare('INSERT INTO docs (tenantId, coll, id, ord, data) VALUES (?, ?, ?, ?, ?)');
  ins.run(tenantId, 'voiceClones', 'vc-demo-t', 90, JSON.stringify({ id: 'vc-demo-t', name: '回归-演示音色', mode: 'demo', status: '训练中', createdAt: nowIso }));
  ins.run(tenantId, 'voiceClones', 'vc-real-t', 91, JSON.stringify({ id: 'vc-real-t', name: '回归-真实音色', mode: 'real', providerVoiceId: 'fake-voice-9', status: '训练中', createdAt: nowIso }));
  ins.run(tenantId, 'videoGenTasks', 'vg-t', 90, JSON.stringify({ id: 'vg-t', name: '回归视频', status: '合成中', createdAt: nowIso }));
  ins.run(tenantId, 'identity', 'id-t', 90, JSON.stringify({ id: 'id-t', name: '', status: '审核中', createdAt: nowIso }));
  ins.run(tenantId, 'acqTasks', 'acq-t', 90, JSON.stringify({ id: 'acq-t', type: '关键词获客', platform: '抖音', count: 50, status: '执行中', createdAt: nowIso }));
  const custBefore = rows(db, 'customers', tenantId).length;
  db.close();

  child = startServer();
  await waitHealth();
  await new Promise((res) => setTimeout(res, 500));

  db = new DatabaseSync(dbFile, { readOnly: true });
  const vcs = rows(db, 'voiceClones', tenantId);
  const demo = vcs.find((v) => v.id === 'vc-demo-t') || {};
  const real = vcs.find((v) => v.id === 'vc-real-t') || {};
  const vg = rows(db, 'videoGenTasks', tenantId).find((v) => v.id === 'vg-t') || {};
  const idn = rows(db, 'identity', tenantId).find((v) => v.id === 'id-t') || {};
  const acq = rows(db, 'acqTasks', tenantId).find((t) => t.id === 'acq-t') || {};
  const custAfter = rows(db, 'customers', tenantId).length;
  db.close();

  assert.equal(demo.status, '训练失败', '演示音色应标训练失败');
  assert.match(demo.failReason || '', /服务重启中断/);
  assert.equal(real.status, '训练中', '真实复刻应保持训练中由轮询器续查');
  assert.equal(vg.status, '合成失败', '视频应标合成失败');
  assert.equal(idn.status, '审核中', '实名审核中应保持不变');
  assert.equal(acq.status, '已中断', '获客任务应标已中断');
  assert.equal(custAfter, custBefore, '重启不应产生假线索');
});

test('日志落盘：启动/请求/审计行齐全且无明文秘密', async () => {
  // 触发 audit() 包装器
  const rn = await req('/api/action/setRealNameAuthRequired', { method: 'POST', token: adminToken, body: { required: false } });
  assert.equal(rn.j.code, 200, '实名开关动作失败: ' + JSON.stringify(rn.j));
  await new Promise((res) => setTimeout(res, 600));
  const files = fs.readdirSync(logDir).filter((f) => /^server-\d{4}-\d{2}-\d{2}\.log$/.test(f));
  assert.ok(files.length >= 1, '应生成按天日志文件');
  const text = files.map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('\n');
  assert.match(text, /\[server\] .*已启动/, '应含启动行');
  assert.match(text, /\[http\] GET \/api\/health 200/, '应含请求行');
  assert.match(text, /\[audit\] 实名认证开关/, '应含审计行');
  assert.ok(!text.includes('Sugg!2026xYz9'), '日志不应含明文密码');
  assert.ok(!/Bearer [A-Za-z0-9._\-]{8,}/.test(text), '日志不应含明文令牌');
});
