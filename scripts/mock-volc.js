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
 *   POST /api/v1/mega_tts/voice_clone     → create / query_voice / list_voice / delete_voice
 *   GET  /sample.wav                      → 一段可下载的样本音频
 *   GET  /__stats                         → 各接口调用计数（验收用）
 *
 * 复刻意模拟异步：create 后 READY_DELAY_MS 内 query 返回 PENDING，之后返回 OK，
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

  if (path === '/api/v1/mega_tts/voice_clone' || path === '/api/v1/mega_tts/voice_clone/') {
    if (body.audio && body.audio.url) {
      stats.create++;
      const id = 'vc-mock-' + crypto.randomBytes(5).toString('hex');
      voices.set(id, { id, readyAt: Date.now() + READY_DELAY_MS, url: body.audio.url, createdAt: new Date().toISOString() });
      console.log('[mock-volc] CREATE ' + id + '  sample=' + String(body.audio.url).slice(0, 70));
      return sendJson(res, { code: 3000, message: 'Success', voice_id: id, reqid: reqid() });
    }
    const action = String(body.action || '');
    if (action === 'query_voice') {
      stats.query++;
      const v = voices.get(String(body.voice_id || ''));
      const status = !v ? 'UNDEPLOYED' : (Date.now() >= v.readyAt ? 'OK' : 'PENDING');
      console.log('[mock-volc] QUERY  ' + body.voice_id + ' → ' + status);
      return sendJson(res, { code: 3000, output: { voice_id: body.voice_id, status }, request_id: reqid() });
    }
    if (action === 'list_voice') {
      stats.list++;
      const voice_list = Array.from(voices.values()).map((v) => ({
        voice_id: v.id,
        status: Date.now() >= v.readyAt ? 'OK' : 'PENDING',
        gmt_create: v.createdAt,
      }));
      return sendJson(res, { code: 3000, output: { voice_list } });
    }
    if (action === 'delete_voice') {
      stats.delete++;
      const removed = voices.delete(String(body.voice_id || ''));
      console.log('[mock-volc] DELETE ' + body.voice_id + ' → ' + removed);
      return sendJson(res, { code: 3000, ok: removed });
    }
    return sendJson(res, { message: 'unknown action: ' + action }, 400);
  }

  return sendJson(res, { message: 'not found: ' + path }, 404);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('[mock-volc] 监听 http://127.0.0.1:' + PORT + '  复刻就绪延时 ' + READY_DELAY_MS + 'ms');
  console.log('[mock-volc] TTS=/api/v1/tts  clone=/api/v1/mega_tts/voice_clone  stats=/__stats');
});
