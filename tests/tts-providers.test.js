/**
 * TTS 四个厂商适配器 回归测试
 * 运行：node --test tests/tts-providers.test.js
 *
 * 为什么这组测试很重要：
 *   TTS 是「没有 key 就没法验证」的功能，于是最容易腐烂。
 *   这里用一个**真实监听的 HTTP 服务**冒充厂商，把请求体、端点、响应解析全走一遍。
 *   这样即使一辈子拿不到 key，也能保证：
 *     - 端点路径对（阿里那个端点我就是这么写错的，错到了提交历史里）
 *     - 请求体字段名对（model / input.text / voice ...）
 *     - 四种响应形态都能解析（二进制 / url / base64 / data URI）
 *     - 失败会降级而不是抛穿（直播间不能因为 TTS 挂了就卡住）
 *
 * 注意：不 mock global.fetch。用真的 http server，
 * 因为「URL 拼接对不对」「Content-Type 判断对不对」这类问题，
 * mock 掉 fetch 就测不出来。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tts = require('../lib/tts');

/** 起一个本地假厂商，返回 baseUrl 与收到的请求 */
async function fakeVendor(handler) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      let json = null;
      try { json = JSON.parse(body); } catch (e) { /* 可能是非 JSON */ }
      seen.push({ url: req.url, method: req.method, headers: req.headers, json, raw: body });
      handler(req, res, json, seen.length);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  /**
   * socks 用来兜住「永不响应」那种用例：
   * server.close() 会等所有连接自己结束，而我们要断的正是「永远不结束」的请求，
   * 所以必须把 socket 记下来主动 destroy，否则整个测试进程挂死（第一次写就踩了，跑了 5 分钟超时）。
   */
  const socks = new Set();
  server.on('connection', (s) => { socks.add(s); s.on('close', () => socks.delete(s)); });
  return {
    base: 'http://127.0.0.1:' + port,
    seen,
    close: () => new Promise((r) => {
      for (const s of socks) { try { s.destroy(); } catch (e) { /* ignore */ } }
      socks.clear();
      server.close(() => r());
      // 双保险：close 回调偶尔不触发
      setTimeout(r, 500).unref?.();
    }),
  };
}

/** 每个用例独立的缓存目录，避免跨用例命中缓存 */
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zx-tts-'));
}

const MP3_BYTES = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]); // 假 MP3 头

/* ------------------------------------------------------------------ */
/* OpenAI 兼容                                                         */
/* ------------------------------------------------------------------ */

test('openai：端点 /audio/speech，请求体字段正确，二进制响应直接落盘', async () => {
  const v = await fakeVendor((req, res) => {
    res.writeHead(200, { 'Content-Type': 'audio/mpeg' });
    res.end(MP3_BYTES);
  });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: '欢迎来到直播间',
      voice: 'alloy',
      speed: 1.2,
      config: { ttsProvider: 'openai', ttsBaseUrl: v.base, ttsApiKey: 'sk-test', ttsModel: 'tts-1', ttsFormat: 'mp3' },
      dataDir: dir,
    });
    assert.equal(r.ok, true, r.reason);
    assert.equal(r.provider, 'openai');
    assert.equal(r.mode, 'audio');

    const req = v.seen[0];
    assert.equal(req.url, '/audio/speech', '端点拼错：' + req.url);
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.authorization, 'Bearer sk-test');
    assert.equal(req.json.model, 'tts-1');
    assert.equal(req.json.input, '欢迎来到直播间');
    assert.equal(req.json.voice, 'alloy');
    assert.equal(req.json.speed, 1.2);
    assert.equal(req.json.response_format, 'mp3');

    assert.ok(fs.existsSync(r.file), '音频没落盘');
    assert.deepEqual(fs.readFileSync(r.file), MP3_BYTES, '落盘内容与厂商返回不一致');
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('openai：baseUrl 已含 /audio/speech 时不重复拼接', async () => {
  const v = await fakeVendor((req, res) => { res.writeHead(200); res.end(MP3_BYTES); });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: '测试', config: { ttsProvider: 'openai', ttsBaseUrl: v.base + '/audio/speech', ttsApiKey: 'k' }, dataDir: dir,
    });
    assert.equal(r.ok, true, r.reason);
    assert.equal(v.seen[0].url, '/audio/speech', '拼成了 /audio/speech/audio/speech');
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ------------------------------------------------------------------ */
/* 阿里 DashScope                                                      */
/* ------------------------------------------------------------------ */

test('aliyun：端点是 SpeechSynthesizer（不是 multimodal-generation）', async () => {
  // 这条守的是真实踩过的坑：把「声音管理」的多模态端点当成合成端点，
  // 没 key 的时候永远发现不了。
  const v = await fakeVendor((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ request_id: 'r1', output: { audio: { url: '' } } }));
  });
  const dir = tmpDir();
  try {
    await tts.synthesize({
      text: '测试', config: { ttsProvider: 'aliyun', ttsBaseUrl: v.base, ttsApiKey: 'k', ttsModel: 'cosyvoice-v2' }, dataDir: dir,
    });
    const url = v.seen[0].url;
    assert.equal(url, '/api/v1/services/audio/tts/SpeechSynthesizer',
      '阿里合成端点错了：' + url + '\n（正确是 /api/v1/services/audio/tts/SpeechSynthesizer）');
    assert.ok(!url.includes('multimodal-generation'), '用了声音管理的端点做合成');
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('aliyun：请求体结构符合官方文档（model + input.text/voice/format/sample_rate）', async () => {
  const v = await fakeVendor((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ output: { audio: { url: v.base + '/a.wav' } } }));
  });
  // 需要一个能返回音频的第二跳
  const audio = await fakeVendor((req, res) => { res.writeHead(200); res.end(MP3_BYTES); });
  const dir = tmpDir();
  try {
    await tts.synthesize({
      text: '大家好', voice: 'longxiaochun', speed: 1,
      config: { ttsProvider: 'aliyun', ttsBaseUrl: v.base, ttsApiKey: 'k', ttsModel: 'cosyvoice-v2' }, dataDir: dir,
    });
    const j = v.seen[0].json;
    assert.equal(j.model, 'cosyvoice-v2');
    assert.equal(j.input.text, '大家好');
    assert.equal(j.input.voice, 'longxiaochun');
    assert.equal(j.input.format, 'mp3');
    assert.equal(j.input.sample_rate, 24000);
  } finally {
    await v.close(); await audio.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('aliyun：响应给 url 时跟着下载', async () => {
  const audio = await fakeVendor((req, res) => { res.writeHead(200); res.end(MP3_BYTES); });
  const v = await fakeVendor((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ output: { audio: { url: audio.base + '/out.mp3' } }, usage: { characters: 5 } }));
  });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: '测试', config: { ttsProvider: 'aliyun', ttsBaseUrl: v.base, ttsApiKey: 'k' }, dataDir: dir,
    });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(fs.readFileSync(r.file), MP3_BYTES);
    assert.equal(audio.seen.length, 1, '没去下载音频');
  } finally {
    await v.close(); await audio.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('aliyun：响应给 base64 data 时也能解析（流式模式）', async () => {
  const v = await fakeVendor((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ output: { audio: { data: MP3_BYTES.toString('base64'), url: '' } } }));
  });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: '测试', config: { ttsProvider: 'aliyun', ttsBaseUrl: v.base, ttsApiKey: 'k' }, dataDir: dir,
    });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(fs.readFileSync(r.file), MP3_BYTES);
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('aliyun：两者都空时给出明确原因，不静默', async () => {
  const v = await fakeVendor((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ request_id: 'x', output: { audio: {} } }));
  });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: '测试', config: { ttsProvider: 'aliyun', ttsBaseUrl: v.base, ttsApiKey: 'k', ttsRetries: 0 }, dataDir: dir,
    });
    assert.equal(r.ok, false);
    assert.equal(r.mode, 'text-only', '失败必须降级为 text-only，不能抛出去');
    assert.match(r.reason, /未返回音频/);
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ------------------------------------------------------------------ */
/* 火山引擎                                                            */
/* ------------------------------------------------------------------ */

test('volc：请求体结构与 code 3000 判定', async () => {
  const v = await fakeVendor((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 3000, message: 'Success', data: MP3_BYTES.toString('base64') }));
  });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: '火山测试', voice: 'BV001_streaming',
      config: { ttsProvider: 'volc', ttsBaseUrl: v.base, ttsApiKey: 'tok', ttsModel: 'appid123' }, dataDir: dir,
    });
    assert.equal(r.ok, true, r.reason);
    const j = v.seen[0].json;
    assert.equal(j.app.appid, 'appid123');
    assert.equal(j.request.text, '火山测试');
    assert.equal(j.request.operation, 'query');
    assert.equal(j.audio.voice_type, 'BV001_streaming');
    assert.match(v.seen[0].headers.authorization, /^Bearer;/, '火山的鉴权头是 Bearer;token（带分号）');
    assert.deepEqual(fs.readFileSync(r.file), MP3_BYTES);
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('volc：code 不是 3000 时报错并降级', async () => {
  const v = await fakeVendor((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 4001, message: 'invalid voice' }));
  });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: 'x', config: { ttsProvider: 'volc', ttsBaseUrl: v.base, ttsApiKey: 't', ttsRetries: 0 }, dataDir: dir,
    });
    assert.equal(r.ok, false);
    assert.match(r.reason, /合成失败/);
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

/* ------------------------------------------------------------------ */
/* 自定义                                                              */
/* ------------------------------------------------------------------ */

test('custom：直接返回音频二进制', async () => {
  const v = await fakeVendor((req, res) => { res.writeHead(200, { 'Content-Type': 'audio/mpeg' }); res.end(MP3_BYTES); });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: '自定义', config: { ttsProvider: 'custom', ttsBaseUrl: v.base + '/tts', ttsApiKey: 'k' }, dataDir: dir,
    });
    assert.equal(r.ok, true, r.reason);
    assert.equal(v.seen[0].url, '/tts');
    assert.equal(v.seen[0].json.text, '自定义');
    assert.deepEqual(fs.readFileSync(r.file), MP3_BYTES);
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('custom：JSON 里给 url / base64 / data.base64 三种都能解析', async () => {
  const audio = await fakeVendor((req, res) => { res.writeHead(200); res.end(MP3_BYTES); });
  const variants = [
    { name: 'url', body: { url: audio.base + '/x.mp3' } },
    { name: 'base64', body: { base64: MP3_BYTES.toString('base64') } },
    { name: 'data.base64', body: { data: { base64: MP3_BYTES.toString('base64') } } },
  ];
  for (const va of variants) {
    const v = await fakeVendor((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(va.body));
    });
    const dir = tmpDir();
    try {
      const r = await tts.synthesize({
        text: 'x', config: { ttsProvider: 'custom', ttsBaseUrl: v.base, ttsRetries: 0 }, dataDir: dir,
      });
      assert.equal(r.ok, true, va.name + ' 解析失败：' + r.reason);
      assert.deepEqual(fs.readFileSync(r.file), MP3_BYTES, va.name + ' 内容不对');
    } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }
  await audio.close();
});

/* ------------------------------------------------------------------ */
/* 通用行为：超时 / 重试 / 缓存 / 未配置                                */
/* ------------------------------------------------------------------ */

test('未配置时直接降级，不发请求', async () => {
  const v = await fakeVendor((req, res) => { res.writeHead(200); res.end(MP3_BYTES); });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({ text: 'x', config: { ttsProvider: '', ttsBaseUrl: v.base }, dataDir: dir });
    assert.equal(r.ok, false);
    assert.equal(r.mode, 'text-only');
    assert.match(r.reason, /未配置/);
    assert.equal(v.seen.length, 0, '未配置还发请求了');
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('空文本不请求、不报错', async () => {
  const v = await fakeVendor((req, res) => { res.writeHead(200); res.end(MP3_BYTES); });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({ text: '   ', config: { ttsProvider: 'openai', ttsBaseUrl: v.base, ttsApiKey: 'k' }, dataDir: dir });
    assert.equal(r.ok, false);
    assert.equal(v.seen.length, 0);
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('超时会降级为 text-only，不会把播控卡死', async () => {
  const v = await fakeVendor((req, res) => {
    // 永不响应 —— 模拟厂商挂了
  });
  const dir = tmpDir();
  try {
    const t0 = Date.now();
    const r = await tts.synthesize({
      text: 'x',
      config: { ttsProvider: 'openai', ttsBaseUrl: v.base, ttsApiKey: 'k', ttsTimeoutMs: 300, ttsRetries: 0 },
      dataDir: dir,
    });
    const elapsed = Date.now() - t0;
    assert.equal(r.ok, false);
    assert.equal(r.mode, 'text-only');
    assert.match(r.reason, /超时/);
    assert.ok(elapsed < 2000, '超时控制没生效，耗时 ' + elapsed + 'ms');
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('5xx 会按 ttsRetries 重试', async () => {
  let n = 0;
  const v = await fakeVendor((req, res) => {
    n++;
    if (n < 3) { res.writeHead(500); res.end('boom'); return; }
    res.writeHead(200); res.end(MP3_BYTES);
  });
  const dir = tmpDir();
  try {
    const r = await tts.synthesize({
      text: 'x', config: { ttsProvider: 'openai', ttsBaseUrl: v.base, ttsApiKey: 'k', ttsRetries: 2 }, dataDir: dir,
    });
    assert.equal(r.ok, true, '重试两次后应该成功：' + r.reason);
    assert.equal(v.seen.length, 3, '重试次数不对');
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('缓存命中时不再请求厂商（省钱，也省时间）', async () => {
  const v = await fakeVendor((req, res) => { res.writeHead(200); res.end(MP3_BYTES); });
  const dir = tmpDir();
  const cfg = { ttsProvider: 'openai', ttsBaseUrl: v.base, ttsApiKey: 'k' };
  try {
    const a = await tts.synthesize({ text: '同一句话', config: cfg, dataDir: dir });
    const b = await tts.synthesize({ text: '同一句话', config: cfg, dataDir: dir });
    assert.equal(a.cached, false);
    assert.equal(b.cached, true, '第二次应该命中缓存');
    assert.equal(v.seen.length, 1, '缓存没生效，又请求了一次');
    assert.equal(a.file, b.file);
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('缓存 key 区分音色/语速/格式（不能把不同音色的音频串了）', async () => {
  const v = await fakeVendor((req, res) => { res.writeHead(200); res.end(MP3_BYTES); });
  const dir = tmpDir();
  try {
    const base = { text: '同一句话', config: { ttsProvider: 'custom', ttsBaseUrl: v.base } , dataDir: dir };
    await tts.synthesize(Object.assign({}, base, { voice: 'a', speed: 1 }));
    await tts.synthesize(Object.assign({}, base, { voice: 'b', speed: 1 }));
    await tts.synthesize(Object.assign({}, base, { voice: 'a', speed: 1.5 }));
    assert.equal(v.seen.length, 3, '不同音色/语速被当成同一条缓存了');
  } finally { await v.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('describe() 不泄露 apiKey', () => {
  const d = tts.describe({ ttsProvider: 'openai', ttsApiKey: 'sk-secret-123', ttsModel: 'tts-1' });
  assert.equal(d.configured, true);
  assert.equal(d.provider, 'openai');
  const s = JSON.stringify(d);
  assert.ok(!s.includes('sk-secret-123'), 'describe 泄露了 key：' + s);
});

test('estDurationMs 随文本变长单调增加，且随语速变快而变短', () => {
  const a = tts.estDurationMs('你好');
  const b = tts.estDurationMs('你好'.repeat(30));
  assert.ok(b > a, '长文本应该更久');
  assert.ok(tts.estDurationMs('你好'.repeat(30), 2) < b, '语速 2 倍应该更短');
  assert.equal(tts.estDurationMs(''), 0);
});
