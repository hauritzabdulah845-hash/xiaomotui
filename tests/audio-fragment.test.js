/**
 * Batch 1 测试 2：零依赖 WAV 解析 / 静音自动切片 / 二创混音 + liveHub 异步 AI 改写/翻译/方言透传闭环
 * 运行：node --test tests/audio-fragment.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const frag = require('../lib/audio-fragment');
const hubLib = require('../lib/live-hub');
const P = require('../lib/live-protocol');

function fakeConn() {
  const handlers = {};
  const sent = [];
  const conn = {
    id: 'c_' + Math.random().toString(16).slice(2, 6),
    closed: false,
    sent,
    on: (ev, fn) => { handlers[ev] = fn; },
    send: (o) => { sent.push(o); return true; },
    close: () => { conn.closed = true; if (handlers.close) handlers.close(); },
  };
  return conn;
}

/**
 * 构造一段合成 16kHz Mono 16-bit PCM WAV：
 *   [4.5s 语音正弦波] + [0.45s 静音] + [4.5s 语音正弦波] + [0.45s 静音] + [4.5s 语音正弦波]
 */
function buildSyntheticWav(segmentsSec) {
  const sr = 16000;
  const totalSamples = segmentsSec.reduce((s, seg) => s + Math.round(seg.sec * sr), 0);
  const dataBytes = totalSamples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 4, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 4, 'ascii');
  buf.write('fmt ', 12, 4, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 4, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);

  let pos = 44;
  for (const seg of segmentsSec) {
    const n = Math.round(seg.sec * sr);
    for (let i = 0; i < n; i++) {
      const val = seg.amp > 0 ? Math.round(seg.amp * 24000 * Math.sin((2 * Math.PI * 440 * i) / sr)) : 0;
      buf.writeInt16LE(val, pos);
      pos += 2;
    }
  }
  return buf;
}

test('audio-fragment: parseWav 与静音感知切片 sliceUploadedAudio 工作正常', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-frag-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const wav = buildSyntheticWav([
    { sec: 4.5, amp: 0.7 },
    { sec: 0.45, amp: 0 },
    { sec: 4.5, amp: 0.7 },
    { sec: 0.45, amp: 0 },
    { sec: 4.5, amp: 0.7 },
  ]);

  const parsed = frag.parseWav(wav);
  assert.ok(parsed);
  assert.equal(parsed.sampleRate, 16000);
  assert.equal(parsed.channels, 1);
  assert.ok(parsed.totalMs > 14000);

  const outDir = path.join(tmp, 'pool1');
  const sliced = frag.sliceUploadedAudio({
    buffer: wav,
    filename: 'anchor-sample.wav',
    outDir,
    chunkSec: 5,
    rnd: () => 0.5,
  });
  assert.equal(sliced.ok, true);
  assert.ok(sliced.count >= 2 && sliced.count <= 4, '应按静音边界切出约 3 段，实际=' + sliced.count);
  for (const sl of sliced.slices) {
    const fp = path.join(outDir, sl.file);
    assert.ok(fs.existsSync(fp), '切片文件应写入磁盘');
    const sub = frag.parseWav(fs.readFileSync(fp));
    assert.ok(sub);
    assert.ok(sub.totalMs >= 2000);
  }
});

test('audio-fragment: createRemixPool 跳过过滤词并生成二创混音切片（零 ffmpeg 兜底）', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-remix-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const wav = buildSyntheticWav([
    { sec: 5, amp: 0.6 },
    { sec: 0.4, amp: 0 },
    { sec: 5, amp: 0.6 },
    { sec: 0.4, amp: 0 },
    { sec: 5, amp: 0.6 },
  ]);
  const srcDir = path.join(tmp, 'src');
  const sliced = frag.sliceUploadedAudio({
    buffer: wav,
    filename: 'host.wav',
    outDir: srcDir,
    chunkSec: 5,
    texts: ['正品保障放心拍', '包含口误敏感词跳过', '今天立减下单优惠'],
    rnd: () => 0.5,
  });
  assert.equal(sliced.ok, true);
  assert.equal(sliced.count, 3);

  const remixDir = path.join(tmp, 'remix');
  const remixed = frag.createRemixPool({
    srcSlices: sliced.slices,
    srcDir,
    outDir: remixDir,
    skipWords: '敏感词',
    rnd: () => 0.5,
  });
  assert.equal(remixed.ok, true);
  assert.equal(remixed.skippedCount, 1);
  assert.ok(remixed.count >= 1);
  for (const sl of remixed.slices) {
    assert.ok(fs.existsSync(path.join(remixDir, sl.file)));
  }
});

test('live-hub: 透传 language/dialect/polyphoneRules 并走异步 AI 改写、翻译与弹幕 AI 应答', async () => {
  const task = {
    id: 'T_B1',
    name: '出海方言直播',
    platform: '抖音',
    language: '英语',
    dialect: '四川',
    customerPrompt: '热情简短',
    audio: { mode: '5', polyphoneRules: '重=chong2' },
    stream: [{ key: 'p1', name: '开场', text: '欢迎来到重磅专场直播间' }],
    voice: { anchor: 'v1' },
  };
  const synthCalls = [];
  const hub = hubLib.createHub({
    now: () => 1000000,
    log: () => {},
    rnd: () => 0.5,
    authenticate: () => ({ tenantId: 't1', userId: 'u1', username: 'u', role: '企业管理员' }),
    loadTask: () => JSON.parse(JSON.stringify(task)),
    rewriteText: async (item) => ({ text: item.text + '（改写版）', source: 'ai' }),
    translateText: async (text) => ({ text: '[EN] ' + text, translated: true }),
    replyFor: async (bullet) => ({ reply: '[EN] Hi ' + bullet.nickname + ', price is $12.', translated: true }),
    synthesize: async (text, opts) => {
      synthCalls.push({ text, opts });
      return {
        ok: true,
        url: '/api/live/audio/mock.mp3?sig=1',
        provider: 'aliyun',
        cached: synthCalls.length > 1,
        billableChars: synthCalls.length === 1 ? 24 : 0,
      };
    },
  });

  const conn = fakeConn();
  hub.attach(conn);
  const hello = await hub.handle(conn, P.frame(P.C2S.HELLO, { token: 'tk', taskId: 'T_B1' }));
  assert.equal(hello.ok, true);

  const play1 = conn.sent.find((x) => x.type === P.S2C.PLAY);
  assert.ok(play1);
  assert.match(play1.text, /^\[EN\] 欢迎来到重磅专场直播间（改写版）$/);
  assert.equal(play1.textOnly, false);
  assert.equal(synthCalls[0].opts.language, '英语');
  assert.equal(synthCalls[0].opts.dialect, '四川');
  assert.equal(synthCalls[0].opts.polyphoneRules, '重=chong2');

  const st = hub.stats();
  assert.equal(st.aiRewrites, 1);
  assert.equal(st.ttsCalls, 1);
  assert.equal(st.ttsBillableChars, 24);

  // 触发弹幕，验证异步 replyFor 结果进入插播队列并携带已翻译文本
  await hub.handle(conn, P.frame(P.C2S.BULLET, { kind: 'reply', nickname: 'Alice', content: 'How much?' }));
  const replies = conn.sent.filter((x) => x.type === P.S2C.ADD_AUDIO);
  assert.ok(replies.some((r) => String(r.text).includes('Alice') && String(r.text).includes('$12')));
});
