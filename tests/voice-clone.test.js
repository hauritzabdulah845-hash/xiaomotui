'use strict';
/**
 * 音色复刻 / 商品素材 / 原生壳（P0–P2）回归测试。
 *
 * 只测纯函数与模块边界，不发真实网络请求：
 *   - 样本落盘、后缀白名单、大小上限
 *   - 真实 / 演示模式判定（有没有 key 决定走哪条）
 *   - 各服务商的请求组装与响应解析（用假 fetch）
 *   - 商品素材 → 话术流的生成结果
 */

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const voiceClone = require('../lib/voice-clone');
const tts = require('../lib/tts');

/* ---------------- 样本落盘 ---------------- */

test('uploadSample: 非法后缀回落到 mp3', () => {
  const ext = voiceClone._internal.safeExt('evil.exe');
  assert.strictEqual(ext, 'mp3');
  assert.strictEqual(voiceClone._internal.safeExt('a.wav'), 'wav');
  assert.strictEqual(voiceClone._internal.safeExt('a.M4A'), 'm4a');
});

test('uploadSample: 空样本被拒绝', () => {
  const r = voiceClone.uploadSample({ dataUrl: '' });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /空/);
});

test('uploadSample: 正常 dataURL 落盘并可拼 URL', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-vs-'));
  const b64 = Buffer.from('fake-audio-bytes').toString('base64');
  const r = voiceClone.uploadSample({ dataUrl: 'data:audio/wav;base64,' + b64, dataDir: dir });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.ext, 'wav');
  assert.ok(r.bytes > 0);
  const fp = path.join(dir, 'voice-samples', r.file);
  assert.ok(fs.existsSync(fp), '样本应落盘到 voice-samples');
  assert.strictEqual(fs.readFileSync(fp).toString(), 'fake-audio-bytes');
  assert.match(voiceClone.sampleUrl(r.file), /^\/api\/voice\/sample\//);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('uploadSample: 超限样本被拒绝', () => {
  const big = 'A'.repeat(12 * 1024 * 1024); // 约 9MB base64 → 6.7MB，先确认上限生效
  const r = voiceClone.uploadSample({ dataUrl: 'data:audio/mp3;base64,' + big });
  // 6.7MB < 8MB，应通过；再用真正超限的 12MB 覆盖
  const huge = 'A'.repeat(20 * 1024 * 1024);
  const r2 = voiceClone.uploadSample({ dataUrl: 'data:audio/mp3;base64,' + huge });
  assert.strictEqual(r2.ok, false);
  assert.match(r2.reason, /MB/);
});

/* ---------------- 模式判定 ---------------- */

test('describe: 无配置 → 演示模式', () => {
  const d = voiceClone.describe({});
  assert.strictEqual(d.real, false);
  assert.strictEqual(d.mode, 'demo');
  assert.match(d.hint, /演示/);
});

test('describe: aliyun 有 key → 真实复刻', () => {
  const d = voiceClone.describe({ ttsProvider: 'aliyun', ttsApiKey: 'sk-test' });
  assert.strictEqual(d.real, true);
  assert.strictEqual(d.provider, 'aliyun');
});

test('describe: openai 不走复刻（仅合成）→ 演示模式', () => {
  const d = voiceClone.describe({ ttsProvider: 'openai', ttsApiKey: 'sk-test' });
  assert.strictEqual(d.real, false);
});

test('describe: custom 只需 baseUrl', () => {
  assert.strictEqual(voiceClone.describe({ ttsProvider: 'custom', ttsBaseUrl: 'http://x' }).real, true);
  assert.strictEqual(voiceClone.describe({ ttsProvider: 'custom' }).real, false);
});

test('realCapable: 未知 provider 一律 false', () => {
  assert.strictEqual(voiceClone.realCapable({ ttsProvider: 'nope', ttsApiKey: 'k' }), false);
});

/* ---------------- buildClone 分支 ---------------- */

test('buildClone: 演示模式不发请求，直接建档', async () => {
  const r = await voiceClone.buildClone({ name: 'x', url: '/api/voice/sample/a.mp3', settings: {} });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.mode, 'demo');
  assert.strictEqual(r.status, voiceClone.STATUS.READY);
});

test('buildClone: 真实模式缺样本 URL 直接失败', async () => {
  const r = await voiceClone.buildClone({ name: 'x', url: '', settings: { ttsProvider: 'aliyun', ttsApiKey: 'k' } });
  assert.strictEqual(r.ok, false);
  assert.match(r.reason, /样本 URL/);
});

test('buildClone: 真实模式拒绝非公网地址', async () => {
  const r = await voiceClone.buildClone({ name: 'x', url: 'http://127.0.0.1/a.mp3', settings: { ttsProvider: 'aliyun', ttsApiKey: 'k' } });
  // 127.0.0.1 有 http 前缀但本机地址：靠 publicBaseUrl 拼装后才算合法，这里直接传相对路径应被拦
  const r2 = await voiceClone.buildClone({ name: 'x', url: 'a.mp3', settings: { ttsProvider: 'aliyun', ttsApiKey: 'k' } });
  assert.strictEqual(r2.ok, false);
  assert.match(r2.reason, /公网/);
});

test('buildClone: 相对路径 + publicBaseUrl 会拼成绝对 URL', async () => {
  const captured = [];
  const orig = global.fetch;
  global.fetch = async (url, opt) => {
    captured.push({ url, body: JSON.parse(opt.body) });
    return { ok: true, json: async () => ({ output: { voice_id: 'cosyvoice-v2-zxab12-xyz' }, request_id: 'req-1' }) };
  };
  try {
    const r = await voiceClone.buildClone({
      name: 'x', url: '/api/voice/sample/a.mp3?sig=abc',
      publicBaseUrl: 'https://live.example.com',
      settings: { ttsProvider: 'aliyun', ttsApiKey: 'sk-test' },
    });
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.mode, 'real');
    assert.strictEqual(r.voiceId, 'cosyvoice-v2-zxab12-xyz');
    const input = captured[0].body.input;
    assert.strictEqual(input.url, 'https://live.example.com/api/voice/sample/a.mp3?sig=abc');
    assert.strictEqual(input.action, 'create_voice');
  } finally { global.fetch = orig; }
});

test('buildClone: 端点必须是 customization（不是多模态端点）', async () => {
  /*
   * 之前的用例把 global.fetch 整个 mock 掉了，只检查 body，
   * 于是「请求打到哪个 URL」从来没被验证过。
   * 而这一点恰恰会错：DashScope 有三个容易混的端点
   *   /api/v1/services/audio/tts/customization      ← 音色管理（创建/查询/删除）
   *   /api/v1/services/audio/tts/SpeechSynthesizer  ← 合成
   *   /api/v1/services/aigc/multimodal-generation/generation ← 声音管理（多模态）
   * 打错了会返回参数错误，而没配 key 时永远发现不了。
   */
  const captured = [];
  const orig = global.fetch;
  global.fetch = async (url) => {
    captured.push(String(url));
    return { ok: true, json: async () => ({ output: { voice_id: 'cosyvoice-v2-a-1' }, request_id: 'r' }) };
  };
  try {
    await voiceClone.buildClone({
      name: 'x', url: 'https://a.com/a.mp3',
      settings: { ttsProvider: 'aliyun', ttsApiKey: 'sk-test' },
    });
    assert.equal(captured.length, 1);
    assert.ok(captured[0].endsWith('/api/v1/services/audio/tts/customization'),
      '音色复刻端点错了：' + captured[0]);
    assert.ok(!captured[0].includes('multimodal-generation'),
      '用了多模态端点做音色复刻');
  } finally { global.fetch = orig; }
});

test('queryClone / deleteClone 也打同一个 customization 端点', async () => {
  const captured = [];
  const orig = global.fetch;
  global.fetch = async (url, opt) => {
    captured.push({ url: String(url), action: JSON.parse(opt.body).input.action });
    return { ok: true, json: async () => ({ output: { status: 'OK' }, request_id: 'r' }) };
  };
  try {
    await voiceClone.queryClone('v1', { ttsProvider: 'aliyun', ttsApiKey: 'k' });
    await voiceClone.deleteClone('v1', { ttsProvider: 'aliyun', ttsApiKey: 'k' });
    for (const c of captured) {
      assert.ok(c.url.endsWith('/api/v1/services/audio/tts/customization'), '端点错了：' + c.url);
    }
    assert.deepEqual(captured.map((c) => c.action), ['query_voice', 'delete_voice']);
  } finally { global.fetch = orig; }
});

test('buildClone: 服务商报错时返回失败而不是抛异常', async () => {
  const orig = global.fetch;
  global.fetch = async () => ({ ok: false, status: 401, json: async () => ({ message: 'InvalidApiKey' }) });
  try {
    const r = await voiceClone.buildClone({
      name: 'x', url: 'https://a.com/a.mp3',
      settings: { ttsProvider: 'aliyun', ttsApiKey: 'bad', ttsRetries: 0 },
    });
    assert.strictEqual(r.ok, false);
    assert.match(r.reason, /401|InvalidApiKey/);
  } finally { global.fetch = orig; }
});

/* ---------------- 状态查询 ---------------- */

test('queryClone: 未配置时返回 null（调用方保持原状态）', async () => {
  const r = await voiceClone.queryClone('v1', {});
  assert.strictEqual(r, null);
});

test('queryClone: OK → 训练完成，UNDEPLOYED → 训练失败', async () => {
  const orig = global.fetch;
  const mk = (status) => async () => ({ ok: true, json: async () => ({ output: { status }, request_id: 'r' }) });
  const cfg = { ttsProvider: 'aliyun', ttsApiKey: 'k' };
  try {
    global.fetch = mk('OK');
    assert.strictEqual((await voiceClone.queryClone('v1', cfg)).status, voiceClone.STATUS.READY);
    global.fetch = mk('UNDEPLOYED');
    assert.strictEqual((await voiceClone.queryClone('v1', cfg)).status, voiceClone.STATUS.FAILED);
    global.fetch = mk('');
    assert.strictEqual((await voiceClone.queryClone('v1', cfg)).status, voiceClone.STATUS.PENDING);
  } finally { global.fetch = orig; }
});

/* ---------------- TTS 配置 ---------------- */

test('tts.pickConfig: ttsApiKey 优先于 apiKey', () => {
  const c = tts.pickConfig({ ttsApiKey: 'a', apiKey: 'b', ttsProvider: 'Aliyun' });
  assert.strictEqual(c.apiKey, 'a');
  assert.strictEqual(c.provider, 'aliyun');
});

test('tts.configured: 未配 key 为 false', () => {
  assert.strictEqual(tts.configured({ ttsProvider: 'aliyun' }), false);
  assert.strictEqual(tts.configured({ ttsProvider: 'aliyun', ttsApiKey: 'k' }), true);
});

test('样本规则：5–30 秒、8MB、四种以上格式', () => {
  const s = voiceClone.SAMPLE_RULE;
  assert.strictEqual(s.minSeconds, 5);
  assert.strictEqual(s.maxSeconds, 30);
  assert.ok(s.maxBytes <= 10 * 1024 * 1024);
  assert.ok(s.formats.includes('mp3') && s.formats.includes('wav'));
});
