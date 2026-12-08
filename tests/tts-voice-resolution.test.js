/**
 * TTS 音色解析回归测试（2026-12-04）：默认种子音色无厂商映射导致「配了 Key 仍没声音」
 * 根因：新租户种子音色（晓雅/沉稳男助播）没有 providerVoices 映射，synthesizeFor 把本地
 * id 原样发给厂商 → 真实 DashScope 400 拒绝 → 静默降级纯文本；且失败原因被 synthesizeFor
 * 吞掉（return null），试听只显示「未生成音频」，用户无从排查。
 * 修复：无映射种子/演示音色回落厂商默认音色；待映射预置音色不发无效 id；
 *       synthesizeFor 失败透传 reason；种子音色补 providerVoices 映射。
 * 运行：node --test tests/tts-voice-resolution.test.js（临时拉起 server + mock 厂商，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 19980 + (process.pid % 15);
const MOCK_PORT = PORT + 500;
const BASE = 'http://127.0.0.1:' + PORT;
const MOCK = 'http://127.0.0.1:' + MOCK_PORT;

// 最小合法 WAV（0.1s 静音，24kHz 单声道 16bit），parseDurationMs 可解析
function tinyWav() {
  const sr = 24000, n = 2400;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24); buf.writeUInt32LE(sr * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  return buf;
}
const WAV = tinyWav();
const VALID_VOICES = ['longxiaochun_v3', 'longxiaoxia_v3', 'longshu_v3', 'longyichen_v3', 'nova', 'onyx'];
const mockHits = [];

let mock = null;
let child = null;
let dataDir = '';
let adminToken = '';
let tenantToken = '';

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
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) return; } catch (e) { /* not up */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

async function setPoolKey(key) {
  return req('/api/platform/hosted-keys', {
    method: 'POST', token: adminToken,
    body: {
      aiProvider: 'local', aiBaseUrl: '', aiModel: '', aiApiKey: '',
      ttsProvider: 'aliyun', ttsBaseUrl: MOCK, ttsApiKey: key,
      ttsModel: 'cosyvoice-v3-flash', ttsVoice: 'longxiaochun_v3', voiceCloneTargetModel: 'cosyvoice-v3-flash',
    },
  });
}

test.before(async () => {
  mock = http.createServer((req2, res) => {
    const u = new URL(req2.url, 'http://127.0.0.1');
    if (req2.method === 'GET' && u.pathname === '/audio/t.wav') {
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': WAV.length });
      return res.end(WAV);
    }
    if (req2.method === 'POST' && u.pathname === '/api/v1/services/audio/tts/SpeechSynthesizer') {
      let body = '';
      req2.on('data', (c) => { body += c; });
      req2.on('end', () => {
        let j = {};
        try { j = JSON.parse(body); } catch (e) { /* ignore */ }
        const voice = (j.input && j.input.voice) || '';
        mockHits.push({ auth: String(req2.headers.authorization || ''), voice, text: String((j.input && j.input.text) || '') });
        if (String(req2.headers.authorization || '') !== 'Bearer sk-test') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 'InvalidApiKey', message: 'Invalid API-key provided.' }));
        }
        if (voice && !VALID_VOICES.includes(voice)) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ code: 'InvalidParameter', message: "Voice '" + voice + "' is not valid." }));
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ output: { audio: { url: MOCK + '/audio/t.wav' } }, usage: { characters: 1 } }));
      });
      return;
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise((r) => mock.listen(MOCK_PORT, '127.0.0.1', r));

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-tts-voice-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  const login = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456' } });
  await req('/api/change-password', { method: 'POST', token: login.data.token, body: { oldPassword: '123456', newPassword: 'Adm!n2026xYz9' } });
  const relogin = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'Adm!n2026xYz9' } });
  adminToken = relogin.data.token;
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '音色解析回归企业', username: 'voicetest1', password: 'Zx9!qW7#mK2$v' } });
  tenantToken = reg.data.token;
  const post = await setPoolKey('sk-test');
  assert.equal(post.data.ttsReady, true);
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (mock) mock.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

async function tenantVoices() {
  const boot = await req('/api/bootstrap', { token: tenantToken });
  return boot.data.voiceClones || [];
}

test('回归：默认种子音色（晓雅）试听必须合成出音频，且厂商收到的是合法音色 ID', async () => {
  const vcs = await tenantVoices();
  const xiaoya = vcs.find((v) => v.name === '晓雅（甜美女主播）');
  assert.ok(xiaoya, '种子音色晓雅应存在');
  mockHits.length = 0;
  const pv = await req('/api/action/previewVoice', { method: 'POST', token: tenantToken, body: { id: xiaoya.id, text: '晓雅音色试听回归测试。' } });
  assert.equal(pv.data.mode, 'audio', '晓雅试听应合成成功，实际 reason=' + (pv.data.reason || ''));
  assert.ok(pv.data.url && pv.data.url.includes('/api/live/audio/'));
  assert.ok(mockHits.length >= 1, '厂商应收到合成请求');
  assert.ok(VALID_VOICES.includes(mockHits[0].voice), '厂商收到的 voice 必须是合法音色 ID，实际=' + mockHits[0].voice);
  assert.notEqual(mockHits[0].voice, xiaoya.id, '绝不能把本地 id 发给厂商');
});

test('回归：新任务默认锚点音色开播，WS play 帧必须带音频 url', async () => {
  const save = await req('/api/action/saveLiveTask', {
    method: 'POST', token: tenantToken,
    body: { name: '音色回归开播任务', platform: '抖音', liveType: '普通', streamText: '音色回归开播测试话术第一段。\n\n第二段话术。' },
  });
  const taskId = save.data.item.id;
  await req('/api/action/startLiveTask', { method: 'POST', token: tenantToken, body: { id: taskId } });
  const play = await new Promise((resolve) => {
    const ws = new WebSocket('ws://127.0.0.1:' + PORT + '/ws/live');
    const done = setTimeout(() => { try { ws.close(); } catch (e) {} resolve(null); }, 15000);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'ready', token: tenantToken, taskId }));
    ws.onmessage = (ev) => {
      let f;
      try { f = JSON.parse(String(ev.data)); } catch (e) { return; }
      if (f.type === 'play') {
        clearTimeout(done);
        try { ws.close(); } catch (e) {}
        resolve(f);
      }
    };
    ws.onerror = () => {};
  });
  await req('/api/action/stopLiveTask', { method: 'POST', token: tenantToken, body: { id: taskId } });
  assert.ok(play, '应收到 play 帧');
  assert.ok(play.url && play.url.includes('/api/live/audio/'), 'play 帧必须带音频 url，实际 url=' + (play.url || '(空)') + ' textOnly=' + play.textOnly);
});

test('回归：暂不可试听的预置音色试听给出中性提示，且不向厂商发无效 id', async () => {
  const vcs = await tenantVoices();
  const unmapped = vcs.find((v) => v.presetId === 'pv-dh-f-07');
  assert.ok(unmapped, '空映射预置音色应存在');
  mockHits.length = 0;
  const pv = await req('/api/action/previewVoice', { method: 'POST', token: tenantToken, body: { id: unmapped.id, text: '空映射音色试听。' } });
  assert.equal(pv.data.mode, 'text-only');
  assert.match(pv.data.reason || '', /暂不可试听/);
  assert.doesNotMatch(pv.data.reason || '', /待通道映射|服务商|配置/);
  assert.equal(mockHits.length, 0, '待映射音色不应向厂商发请求');
});

test('回归：错误 Key 时租户试听只见中性文案（详细原因进服务端日志，不向租户透传）', async () => {
  await setPoolKey('sk-wrong-key');
  const pv = await req('/api/action/previewVoice', { method: 'POST', token: tenantToken, body: { id: '', text: '错误密钥原因透传测试。' } });
  assert.equal(pv.data.mode, 'text-only');
  assert.match(pv.data.reason || '', /暂时不可用/);
  assert.doesNotMatch(pv.data.reason || '', /401|指引|Key|未配置/);
  await setPoolKey('sk-test');
  const ok = await req('/api/action/previewVoice', { method: 'POST', token: tenantToken, body: { id: '', text: '恢复正确密钥后的测试。' } });
  assert.equal(ok.data.mode, 'audio');
});
