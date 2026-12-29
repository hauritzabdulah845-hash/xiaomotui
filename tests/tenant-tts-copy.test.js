/**
 * 租户侧 TTS 配置提示清理回归测试（2026-12-05）
 * 背景：平台统一扣分下租户不应看到「未配置TTS/演示模式/浏览器朗读兜底」等配置提示；
 *       详细原因只进服务端日志与平台侧告警；租户唯一该看到的「钱」提示是额度不足→购买套餐引导。
 * 覆盖：单元（lib 文案中性化、详情层保留）/ 静态（H5+PC 文案与入口）/ 集成（试听、整稿合成、平台概览告警数据、日志详情）
 * 运行：node --test tests/tenant-tts-copy.test.js（集成部分临时拉起 server，数据与日志在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const voiceClone = require('../lib/voice-clone');
const tts = require('../lib/tts');

const ROOT = path.join(__dirname, '..');
const PORT = 19900 + (process.pid % 80) + 60;
const BASE = 'http://127.0.0.1:' + PORT;
const LEAK_RE = /未配置|演示模式|待通道映射|浏览器朗读|浏览器本地语音|配置 TTS|配置.*Key|服务商|厂商/;

/* ---------------- 单元：lib 文案中性化 + 详情层保留 ---------------- */

test('voiceClone.describe：无配置时 hint 中性（无演示/配置字样），mode 仍为 demo', () => {
  const d = voiceClone.describe({});
  assert.equal(d.mode, 'demo');
  assert.doesNotMatch(d.hint, LEAK_RE);
});

test('voiceClone.buildClone：本地建档 reason 中性', async () => {
  const r = await voiceClone.buildClone({ name: 'x', url: '/api/voice/sample/a.mp3', settings: {} });
  assert.equal(r.ok, true);
  assert.equal(r.mode, 'demo');
  assert.doesNotMatch(r.reason, LEAK_RE);
});

test('tts.synthesize：lib 详情层保留未配置原因（供运营工具/日志），不被删没', async () => {
  const r = await tts.synthesize({ text: '你好', config: {} });
  assert.equal(r.ok, false);
  assert.match(r.reason, /未配置 TTS/);
});

/* ---------------- 静态：H5 + PC 租户文案与入口 ---------------- */

test('静态：H5/PC 租户可见文案无 TTS 配置泄漏字样', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  for (const [name, src] of [['h5', h5], ['app', app]]) {
    // 旧合成记录状态 '未配置TTS' 的展示映射比较不算文案泄漏，先剔除再查
    const cleaned = src.replace(/r\.status === '未配置TTS' \? '无音频' : r\.status/g, '');
    assert.doesNotMatch(cleaned, /未配置 TTS|未配置TTS|演示模式已建档|演示模式已创建|当前为演示模式|演示模式（仅本地建档）|浏览器朗读兜底|浏览器本地语音试听|需先配 TTS Key|待通道映射|未配 Key/, name + ' 仍含租户配置泄漏文案');
  }
  // 中性文案与锁定说明保留
  assert.match(h5, /已用本地语音播放（参考朗读）/);
  assert.match(app, /已用本地语音播放（参考朗读）/);
  assert.match(app, /平台统一提供，已锁定/);
  assert.match(h5, /平台统一提供语音合成/);
});

test('静态：平台侧告警与额度引导入口存在', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  // 平台告警：OEM 池面板 + 租户管理概览
  assert.match(app, /平台 TTS 密钥池未就绪/);
  assert.match(app, /goHostedKeys/);
  // 额度引导：PC/H5 均跳联系开通/兑换码（不能在线付款）
  assert.match(app, /maybeQuotaGuide/);
  assert.match(app, /联系开通 \/ 查看套餐/);
  assert.match(h5, /maybeQuotaGuide/);
  assert.match(h5, /quotaBuy/);
});

/* ---------------- 集成：试听 / 整稿合成 / 平台概览 / 日志详情 ---------------- */

let child, dataDir, logDir, tenantToken, adminToken;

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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-tenant-copy-test-'));
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-tenant-copy-logs-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, LOG_DIR: logDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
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

  const reg = await req('/api/register', { method: 'POST', body: { companyName: '提示清理测试企业', username: 'copytenant1', password: 'Hg8@Rt5!pN3#wQ' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  if (logDir) fs.rmSync(logDir, { recursive: true, force: true });
});

test('集成：无 TTS 配置时租户试听只见中性文案，详细原因进服务端日志', async () => {
  const pv = await req('/api/action/previewVoice', { method: 'POST', token: tenantToken, body: { id: '', text: '试听清理测试。' } });
  assert.equal(pv.j.code, 200, JSON.stringify(pv.j));
  assert.equal(pv.data.mode, 'text-only');
  assert.match(pv.data.reason || '', /暂时不可用/);
  assert.doesNotMatch(pv.data.reason || '', LEAK_RE);
  // 详细原因保留在服务端日志（运营排查）
  await new Promise((res) => setTimeout(res, 300));
  const files = fs.readdirSync(logDir).filter((f) => f.endsWith('.log'));
  const joined = files.map((f) => fs.readFileSync(path.join(logDir, f), 'utf8')).join('\n');
  assert.match(joined, /TTS 未配置/, '详细原因应进服务端日志');
});

test('集成：无 TTS 配置时整稿合成状态为「无音频」且文案中性', async () => {
  const r = await req('/api/action/generateSyntheticAudio', { method: 'POST', token: tenantToken, body: { title: '清理测试合成', content: '欢迎来到直播间，今天给大家带来一款好用的东西。' } });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.equal(r.data.ok, false);
  assert.equal(r.data.item.status, '无音频');
  assert.doesNotMatch(r.data.msg || '', LEAK_RE);
});

test('集成：平台概览带密钥池就绪状态（供平台侧告警）', async () => {
  const ov = await req('/api/platform/overview', { token: adminToken });
  assert.equal(ov.j.code, 200, JSON.stringify(ov.j));
  assert.ok(ov.data.hosted, 'overview 应含 hosted 就绪状态');
  assert.equal(ov.data.hosted.ttsReady, false, '未配池时 ttsReady 应为 false（触发告警）');
});

test('集成：租户协议接口的 TTS hint 中性（不下发配置细节）', async () => {
  const pr = await req('/api/live/protocol', { token: tenantToken });
  assert.equal(pr.j.code, 200, JSON.stringify(pr.j));
  assert.doesNotMatch(pr.data.tts.hint || '', /未配置|ttsProvider|ttsApiKey/);
});
