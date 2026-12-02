#!/usr/bin/env node
/**
 * 本地 volc 协议模拟器（零依赖）
 * ─────────────────────────────────────────────────────────────
 * 用途：在没有真实火山引擎 APPID / Access Token 时，把 TTS 与声音复刻
 *       整条链路离线跑通，用于验收、回归和演示。不连任何外网。
 *
 *   node scripts/mock-volc.js                  # 监听 9099
 *   MOCK_VOLC_PORT=9099 MOCK_VOLC_READY_MS=1500 node scripts/mock-volc.js
 *
 * 实现的接口（与 lib/tts.js、lib/voice-clone.js 的 volc 分支一一对应）：
 *   POST /api/v1/tts                       → { code:3000, data:<wav base64> }
 *   POST /api/v3/tts/voice_clone           → 声音复刻 V3 创建（audio.data base64）
 *   POST /api/v3/tts/get_voice             → 声音复刻 V3 查询（status 0/2/4）
 *   GET  /sample.wav                      → 一段可下载的样本音频
 *   GET  /__stats                         → 各接口调用计数（验收用）
 *
 * 复刻意模拟异步：create 后 READY_DELAY_MS 内 get_voice 返回 1（训练中），之后返回 2，
 * 这样能真实验证轮询器把「训练中」推进到「训练完成」。
 */
'use strict';

const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.MOCK_VOLC_PORT || 9099);
const READY_DELAY_MS = Number(process.env.MOCK_VOLC_READY_MS || 1500);
const voices = new Map();
const stats = { tts: 0, create: 0, query: 0, list: 0, delete: 0 };

/** 生成一段合法的静音 PCM16 WAV，保证 <audio> 能真解码 */
function wavBuffer(seconds = 1) {
  const rate = 16000;
  const data = Buffer.alloc(rate * seconds * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24);
  h.writeUInt32LE(rate * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

const WAV = wavBuffer(1);
const WAV_B64 = WAV.toString('base64');
const reqid = () => crypto.randomBytes(8).toString('hex');

function sendJson(res, obj, status = 200) {
  const body = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': body.length });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let s = '';
    req.on('data', (d) => { s += d; });
    req.on('end', () => {
      try { resolve(JSON.parse(s || '{}')); } catch (e) { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const path = String(req.url || '').split('?')[0];

  if (req.method === 'GET' && (path === '/__stats' || path === '/__stats/')) {
    return sendJson(res, { stats, voices: voices.size, readyDelayMs: READY_DELAY_MS });
  }
  if (req.method === 'GET' && /^\/sample\.(wav|mp3)$/.test(path)) {
    res.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': WAV.length });
    return res.end(WAV);
  }
  if (req.method !== 'POST') return sendJson(res, { message: 'not found' }, 404);

  const body = await readBody(req);

  if (path === '/api/v1/tts' || path === '/api/v1/tts/') {
    stats.tts++;
    const text = body && body.request && body.request.text ? String(body.request.text) : '';
    console.log('[mock-volc] TTS  text=' + text.slice(0, 30) + '  voice=' + ((body.audio || {}).voice_type || ''));
    return sendJson(res, { code: 3000, message: 'Success', reqid: reqid(), data: WAV_B64 });
  }

  if (path === '/api/v3/tts/voice_clone' || path === '/api/v3/tts/voice_clone/') {
    stats.create++;
    const id = String(body.custom_speaker_id || body.speaker_id || '');
    if (!id || !(body.audio && body.audio.data)) {
      return sendJson(res, { code: 40001, message: 'speaker_id / audio.data 必填' }, 400);
    }
    voices.set(id, { id, readyAt: Date.now() + READY_DELAY_MS, createdAt: Date.now() });
    console.log('[mock-volc] CREATE ' + id + '  bytes=' + Buffer.from(String(body.audio.data), 'base64').length);
    return sendJson(res, { code: 0, message: 'Success', speaker_id: id, create_time: Date.now(), available_training_times: 9 });
  }

  if (path === '/api/v3/tts/get_voice' || path === '/api/v3/tts/get_voice/') {
    stats.query++;
    const id = String(body.custom_speaker_id || body.speaker_id || '');
    const v = voices.get(id);
    const status = !v ? 0 : (Date.now() >= v.readyAt ? 2 : 1);
    console.log('[mock-volc] GET_VOICE ' + id + ' → ' + status);
    return sendJson(res, {
      code: 0, message: 'Success', speaker_id: id, status,
      create_time: v ? v.createdAt : 0, available_training_times: 9, language: 0,
      demo_audio: status === 2 ? 'http://127.0.0.1:' + PORT + '/sample.wav' : '',
    });
  }

  return sendJson(res, { message: 'not found: ' + path }, 404);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('[mock-volc] 监听 http://127.0.0.1:' + PORT + '  复刻就绪延时 ' + READY_DELAY_MS + 'ms');
  console.log('[mock-volc] TTS=/api/v1/tts  clone=/api/v3/tts/voice_clone  get=/api/v3/tts/get_voice  stats=/__stats');
});
