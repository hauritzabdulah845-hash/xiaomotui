'use strict';
/**
 * v2.6 P0-2 真音色克隆 / 真云端 TTS 出声回归测试（2026-12-07）。
 *
 * 覆盖清单验收里「可实现的部分」：
 *   - lib/tts.js 新增 cloneVoice()：真实提交载荷（阿里 CosyVoice voice-enrollment，
 *     同步返回 voice_id）、演示模式不发请求且无 providerVoiceId、服务商报错不抛异常
 *   - queryCloneVoice() 状态回查：OK / UNDEPLOYED / 处理中三态归一，未配置返回 null
 *   - server.js 接线：trainVoice / retrainVoice / queryVoice / 轮询器走 tts 入口，
 *     providerVoiceId 落库与再训练覆盖
 *   - H5 播放器：服务端音频优先、浏览器朗读仅作兜底（直播 playNextInQueue 与
 *     试听 playVoiceInPlayer 的分支顺序）；复刻进度自动跟随；音色库演示建档
 *     标「本地建档」而不是「已就绪」
 *
 * 只测模块边界与源码静态断言，不发真实网络请求、不拉起 server。
 * 运行：node --test tests/voice-clone-v26.test.js
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tts = require('../lib/tts');
const voiceClone = require('../lib/voice-clone');

const ROOT = path.join(__dirname, '..');
const H5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
const SERVER = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

const ALIYUN = { ttsProvider: 'aliyun', ttsApiKey: 'sk-test' };
const DASHSCOPE_CLONE = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/customization';

function count(hay, needle) {
  return hay.split(needle).length - 1;
}

function mockFetch(fn) {
  const orig = global.fetch;
  global.fetch = fn;
  return () => { global.fetch = orig; };
}

/* ---------------- tts.cloneVoice() 入口 ---------------- */

test('tts 导出 cloneVoice / queryCloneVoice', () => {
  assert.strictEqual(typeof tts.cloneVoice, 'function');
  assert.strictEqual(typeof tts.queryCloneVoice, 'function');
});

test('cloneVoice: 阿里 CosyVoice 提交载荷正确，同步返回 voice_id + 训练中', async () => {
  const hits = [];
  const restore = mockFetch(async (url, opt) => {
    hits.push({ url, opt });
    return { ok: true, json: async () => ({ output: { voice_id: 'cosyvoice-v2-zxab12-xyz' }, request_id: 'req-1' }) };
  });
  try {
    const r = await tts.cloneVoice({
      name: '主播-A',
      url: 'https://live.example.com/api/voice/sample/a.mp3?sig=abc',
      publicBaseUrl: 'https://live.example.com',
      sampleSeconds: 12, denoise: true, targetModel: 'cosyvoice-v2',
      config: ALIYUN,
    });
    assert.strictEqual(hits.length, 1, '真实提交应只发一次请求');
    assert.strictEqual(hits[0].url, DASHSCOPE_CLONE);
    assert.strictEqual(hits[0].opt.headers.Authorization, 'Bearer sk-test');
    const body = JSON.parse(hits[0].opt.body);
    assert.strictEqual(body.model, 'voice-enrollment');
    assert.strictEqual(body.input.action, 'create_voice');
    assert.strictEqual(body.input.target_model, 'cosyvoice-v2');
    assert.match(body.input.prefix, /^zx[0-9a-f]{6}$/);
    assert.strictEqual(body.input.url, 'https://live.example.com/api/voice/sample/a.mp3?sig=abc');
    assert.strictEqual(body.input.max_prompt_audio_length, 12);
    assert.strictEqual(body.input.enable_preprocess, true);

    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.mode, 'real');
    assert.strictEqual(r.status, voiceClone.STATUS.PENDING);
    assert.strictEqual(r.provider, 'aliyun');
    assert.strictEqual(r.voiceId, 'cosyvoice-v2-zxab12-xyz');
    assert.strictEqual(r.providerVoiceId, 'cosyvoice-v2-zxab12-xyz', '应同时给出 providerVoiceId 别名，供落库用');
    assert.strictEqual(r.requestId, 'req-1');
  } finally { restore(); }
});

test('cloneVoice: 现传样本先落盘，再用公网样本 URL 提交', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-vc26-'));
  const hits = [];
  const restore = mockFetch(async (url, opt) => {
    hits.push({ url, body: JSON.parse(opt.body) });
    return { ok: true, json: async () => ({ output: { voice_id: 'cosyvoice-v2-zx99-abc' }, request_id: 'req-2' }) };
  });
  try {
    const b64 = Buffer.from('fake-sample-audio').toString('base64');
    const r = await tts.cloneVoice({
      name: '主播-B',
      sampleDataUrl: 'data:audio/wav;base64,' + b64, sampleExt: 'wav',
      sampleSeconds: 10, publicBaseUrl: 'https://live.example.com',
      dataDir: dir, config: ALIYUN,
    });
    assert.strictEqual(r.ok, true, r.reason);
    assert.strictEqual(r.mode, 'real');
    assert.strictEqual(r.providerVoiceId, 'cosyvoice-v2-zx99-abc');
    assert.ok(r.sampleFile.endsWith('.wav'), '样本后缀应保留 wav：' + r.sampleFile);
    assert.ok(fs.existsSync(path.join(dir, 'voice-samples', r.sampleFile)), '样本应落盘');
    assert.strictEqual(hits[0].body.input.url, 'https://live.example.com/api/voice/sample/' + r.sampleFile);
  } finally {
    restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cloneVoice: 演示模式不发请求、无 providerVoiceId，但样本仍落盘建档', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-vc26-demo-'));
  const restore = mockFetch(async () => { throw new Error('演示模式不应发请求'); });
  try {
    const b64 = Buffer.from('fake-sample-audio').toString('base64');
    const r = await tts.cloneVoice({
      name: '主播-C',
      sampleDataUrl: 'data:audio/mp3;base64,' + b64, sampleExt: 'mp3',
      sampleSeconds: 10, publicBaseUrl: 'https://live.example.com',
      dataDir: dir, config: {},
    });
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.mode, 'demo');
    assert.strictEqual(r.status, voiceClone.STATUS.PENDING);
    assert.strictEqual(r.voiceId, '');
    assert.strictEqual(r.providerVoiceId, '', '演示建档没有服务商 voice_id，调用方凭空值区分');
    assert.ok(r.sampleFile, '演示模式样本也应落盘留档');
    assert.ok(fs.existsSync(path.join(dir, 'voice-samples', r.sampleFile)));
  } finally {
    restore();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cloneVoice: 真实模式缺样本 URL 直接失败', async () => {
  const r = await tts.cloneVoice({ name: 'x', url: '', config: ALIYUN });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.mode, 'real');
  assert.match(r.reason, /样本 URL/);
});

test('cloneVoice: 服务商报错返回失败而不是抛异常', async () => {
  let calls = 0;
  const restore = mockFetch(async () => {
    calls++;
    return { ok: false, status: 401, json: async () => ({ message: 'InvalidApiKey' }) };
  });
  try {
    const r = await tts.cloneVoice({
      name: 'x', url: 'https://a.com/a.mp3', config: { ttsProvider: 'aliyun', ttsApiKey: 'bad' },
    });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.mode, 'real');
    assert.strictEqual(r.status, voiceClone.STATUS.FAILED);
    assert.match(r.reason, /401|InvalidApiKey/);
    assert.strictEqual(calls, 2, '提交失败应重试一次');
  } finally { restore(); }
});

/* ---------------- queryCloneVoice() 状态回查 ---------------- */

test('queryCloneVoice: OK → 训练完成，UNDEPLOYED → 训练失败，处理中 → 训练中', async () => {
  let current = 'OK';
  const restore = mockFetch(async () => ({ ok: true, json: async () => ({ output: { status: current }, request_id: 'r' }) }));
  try {
    assert.strictEqual((await tts.queryCloneVoice('v1', ALIYUN)).status, voiceClone.STATUS.READY);
    current = 'UNDEPLOYED';
    assert.strictEqual((await tts.queryCloneVoice('v1', ALIYUN)).status, voiceClone.STATUS.FAILED);
    current = '';
    assert.strictEqual((await tts.queryCloneVoice('v1', ALIYUN)).status, voiceClone.STATUS.PENDING);
  } finally { restore(); }
});

test('queryCloneVoice: 未配置时返回 null（调用方保持原状态）', async () => {
  assert.strictEqual(await tts.queryCloneVoice('v1', {}), null);
});

/* ---------------- server.js 接线（静态） ---------------- */

test('server.js: trainVoice / retrainVoice / queryVoice / 轮询器走 tts 入口', () => {
  assert.strictEqual(count(SERVER, 'tts.cloneVoice({'), 2, 'trainVoice 与 retrainVoice 各一次');
  assert.strictEqual(count(SERVER, 'tts.queryCloneVoice('), 2, 'queryVoice 与轮询器各一次');
  assert.strictEqual(count(SERVER, 'voiceClone.buildClone'), 0, '不应再绕过 tts 入口直调 buildClone');
  assert.strictEqual(count(SERVER, 'voiceClone.queryClone'), 0, '不应再绕过 tts 入口直调 queryClone');
});

test('server.js: providerVoiceId 落库，再训练时用新值覆盖旧值', () => {
  assert.ok(SERVER.includes("item.providerVoiceId = r.providerVoiceId || r.voiceId || '';"), 'trainVoice 应存 providerVoiceId');
  assert.ok(SERVER.includes('if (r.providerVoiceId || r.voiceId) item.providerVoiceId = r.providerVoiceId || r.voiceId;'), 'retrainVoice 应用新 providerVoiceId 覆盖旧值');
});

/* ---------------- H5 播放器：服务端音频优先（静态） ---------------- */

test('H5 直播播放器：有服务端音频先播音频，浏览器朗读只在 else 兜底', () => {
  const fn = H5.slice(H5.indexOf('function playNextInQueue()'));
  const body = fn.slice(0, fn.indexOf('\n  function ', 10));
  assert.match(
    body,
    /if \(f\.url && STATE\.soundEnabled\) \{[\s\S]*?LIVE_WS\.audio\.play\(\)[\s\S]*?\} else \{[\s\S]*?speechSynthesis\.speak\(u\)/,
    'playNextInQueue 应先走 f.url 的 audio 分支，speechSynthesis 只出现在 else 分支'
  );
});

test('H5 试听播放器：服务端合成音频优先，本地朗读仅兜底并明确提示', () => {
  const fn = H5.slice(H5.indexOf('function playVoiceInPlayer(v)'));
  const body = fn.slice(0, fn.indexOf('\n  function ', 10));
  const audioAt = body.indexOf("r.mode === 'audio' && r.url");
  const speechAt = body.indexOf('speakLocal(');
  assert.ok(audioAt !== -1 && speechAt !== -1, '试听应同时有服务端音频分支与本地朗读分支');
  assert.ok(audioAt < speechAt, '服务端音频分支应在本地朗读之前');
  assert.ok(body.includes("toast('已用本地语音播放（参考朗读）')"), '兜底时应明确提示是本地参考朗读');
});

test('H5 复刻进度自动跟随：有训练中的音色就 15 秒静默刷新，完成时提示', () => {
  assert.ok(H5.includes('voiceWatchTimer = setInterval(async () => {'), '应有音色 watch 定时器');
  assert.ok(H5.includes('await reloadDB(true);'), 'watch 应静默刷新 bootstrap');
  assert.ok(H5.includes('复刻完成，可以直接开播了'), '完成后应 toast 提示可直接开播');
  const watchFn = H5.slice(H5.indexOf('function syncVoiceWatch()'));
  const watch = watchFn.slice(0, watchFn.indexOf('\n  function ', 10));
  assert.ok(watch.includes('v.providerVoiceId'), '完成提示应只针对有 providerVoiceId 的真复刻');
});

test('H5 音色库：演示建档标「本地建档」，真复刻完成才标「已就绪」', () => {
  assert.match(H5, /v\.mode === 'demo'[\s\S]{0,200}本地建档/, '演示模式应标本地建档');
  assert.ok(H5.includes("'<span class=\"pill ok\">已就绪</span>'"), '真复刻完成仍应标已就绪');
  assert.ok(H5.includes("'<span class=\"pill muted\">本地建档</span>'"), '应有本地建档徽标');
});
