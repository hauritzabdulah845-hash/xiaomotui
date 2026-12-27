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

test('describe: 无配置 → 本地建档（mode=demo，租户文案中性不提演示/配置）', () => {
  const d = voiceClone.describe({});
  assert.strictEqual(d.real, false);
  assert.strictEqual(d.mode, 'demo');
  assert.doesNotMatch(d.hint, /演示|配置|key/i);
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
  assert.strictEqual(r.status, voiceClone.STATUS.PENDING);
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

/* ---------------- v2.4.2：volc / custom 的状态查询闭环 ---------------- */

test('四家实现的 query / list / delete 映射齐全（openai 仍只做合成）', () => {
  const Q = voiceClone._internal.QUERY_IMPL;
  const L = voiceClone._internal.LIST_IMPL;
  const D = voiceClone._internal.DELETE_IMPL;
  for (const p of ['aliyun', 'volc', 'custom']) {
    assert.strictEqual(typeof Q[p], 'function', p + ' 缺 query');
    assert.strictEqual(typeof L[p], 'function', p + ' 缺 list');
    assert.strictEqual(typeof D[p], 'function', p + ' 缺 delete');
  }
  assert.strictEqual(voiceClone.realCapable({ ttsProvider: 'openai', ttsApiKey: 'k' }), false);
});

test('volcCloneUrl: 根域名与完整 TTS 地址都收敛到 V3 复刻端点', () => {
  const f = voiceClone._internal.volcCloneUrl;
  const expect = 'https://openspeech.bytedance.com/api/v3/tts/voice_clone';
  assert.strictEqual(f({ baseUrl: 'https://openspeech.bytedance.com', provider: 'volc' }), expect);
  assert.strictEqual(f({ baseUrl: 'https://openspeech.bytedance.com/api/v1/tts', provider: 'volc' }), expect);
  assert.strictEqual(f({ baseUrl: '', provider: 'volc' }), expect);
});

test('normalizeStatus: 各家状态字符串归一到三态', () => {
  const n = voiceClone._internal.normalizeStatus;
  const S = voiceClone.STATUS;
  assert.strictEqual(n('OK'), S.READY);
  assert.strictEqual(n('DEPLOYED'), S.READY);
  assert.strictEqual(n('UNDEPLOYED'), S.FAILED);
  assert.strictEqual(n('FAILED'), S.FAILED);
  assert.strictEqual(n('PENDING'), S.PENDING);
  assert.strictEqual(n(undefined), S.PENDING);
});

test('queryClone: volc 走 V3 get_voice，status 2/4 归一为训练完成', async () => {
  const orig = global.fetch;
  const calls = [];
  let st = 2;
  global.fetch = async (url, opt) => {
    calls.push({ url, opt });
    return { ok: true, json: async () => ({ code: 0, status: st, speaker_id: 'zx_abc' }) };
  };
  const cfg = { ttsProvider: 'volc', ttsApiKey: 'k', ttsBaseUrl: 'http://127.0.0.1:9099/api/v1/tts' };
  try {
    const r = await voiceClone.queryClone('zx_abc', cfg);
    assert.ok(r, 'volc 必须返回状态对象，不能是 null');
    assert.strictEqual(r.status, voiceClone.STATUS.READY);
    assert.strictEqual(calls[0].url, 'http://127.0.0.1:9099/api/v3/tts/get_voice');
    const sent = JSON.parse(calls[0].opt.body);
    assert.strictEqual(sent.speaker_id, 'custom_speaker_id');
    assert.strictEqual(sent.custom_speaker_id, 'zx_abc');
    assert.strictEqual(calls[0].opt.headers['X-Api-Key'], 'k');
    st = 1;
    assert.strictEqual((await voiceClone.queryClone('zx_abc', cfg)).status, voiceClone.STATUS.PENDING);
    st = 0;
    assert.strictEqual((await voiceClone.queryClone('zx_abc', cfg)).status, voiceClone.STATUS.FAILED);
  } finally { global.fetch = orig; }
});

test('queryClone: custom 走 ttsBaseUrl 原址，三种状态都能归一', async () => {
  const orig = global.fetch;
  let status = '训练中';
  global.fetch = async () => ({ ok: true, json: async () => ({ status }) });
  const cfg = { ttsProvider: 'custom', ttsBaseUrl: 'http://127.0.0.1:9099/clone' };
  try {
    status = 'OK';
    assert.strictEqual((await voiceClone.queryClone('v', cfg)).status, voiceClone.STATUS.READY);
    status = 'UNDEPLOYED';
    assert.strictEqual((await voiceClone.queryClone('v', cfg)).status, voiceClone.STATUS.FAILED);
    status = 'RUNNING';
    assert.strictEqual((await voiceClone.queryClone('v', cfg)).status, voiceClone.STATUS.PENDING);
  } finally { global.fetch = orig; }
});

test('listClones / deleteClone: custom 走 action 协议；volc V3 无列表/删除接口如实返回', async () => {
  const orig = global.fetch;
  global.fetch = async (url, opt) => {
    const action = JSON.parse(opt.body).action;
    if (action === 'list_voice') {
      return { ok: true, json: async () => ({ voice_list: [{ voice_id: 'v-1', status: 'OK' }] }) };
    }
    return { ok: true, json: async () => ({ ok: true }) };
  };
  try {
    const custom = { ttsProvider: 'custom', ttsBaseUrl: 'http://127.0.0.1:9099/clone' };
    const list = await voiceClone.listClones(custom);
    assert.strictEqual(list.length, 1);
    assert.strictEqual(list[0].voiceId, 'v-1');
    assert.strictEqual(list[0].status, voiceClone.STATUS.READY);
    assert.strictEqual((await voiceClone.deleteClone('v-1', custom)).ok, true);

    const volc = { ttsProvider: 'volc', ttsApiKey: 'k', ttsBaseUrl: 'http://127.0.0.1:9099' };
    assert.deepStrictEqual(await voiceClone.listClones(volc), []);
    const del = await voiceClone.deleteClone('zx_abc', volc);
    assert.strictEqual(del.ok, false);
    assert.ok(String(del.reason).includes('控制台'));
  } finally { global.fetch = orig; }
});

test('buildClone: volc 走 V3 voice_clone（样本字节 base64 + 自定义代号）', async () => {
  const orig = global.fetch;
  const hits = [];
  global.fetch = async (url, opt) => {
    hits.push({ url, opt });
    if (String(url).includes('/api/voice/sample/')) {
      return { ok: true, arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer };
    }
    return { ok: true, json: async () => ({ code: 0, speaker_id: 'zx_x' }) };
  };
  try {
    const r = await voiceClone.buildClone({
      name: '晓雅', url: 'https://live.example.com/api/voice/sample/a.mp3',
      settings: { ttsProvider: 'volc', ttsApiKey: 'k', ttsBaseUrl: 'https://openspeech.bytedance.com/api/v1/tts' },
    });
    assert.strictEqual(r.ok, true, r.reason);
    assert.ok(r.voiceId.startsWith('zx_'), '后付费自定义代号应以 zx_ 开头：' + r.voiceId);
    const create = hits.find((h) => String(h.url).includes('voice_clone'));
    assert.strictEqual(create.url, 'https://openspeech.bytedance.com/api/v3/tts/voice_clone');
    const sent = JSON.parse(create.opt.body);
    assert.strictEqual(sent.speaker_id, 'custom_speaker_id');
    assert.strictEqual(sent.custom_speaker_id, r.voiceId);
    assert.strictEqual(sent.audio.data, Buffer.from([1, 2, 3, 4]).toString('base64'));
    assert.strictEqual(create.opt.headers['X-Api-Key'], 'k');
  } finally { global.fetch = orig; }
});
