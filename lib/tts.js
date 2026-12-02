/**
 * TTS 适配层（零第三方依赖）
 * ─────────────────────────────────────────────────────────────
 * 目标：把「一句文字」变成「一个能播的音频」，并且**在没有配任何 key 时也能工作**。
 *
 * 四类供应商，按优先级自动挑选：
 *   1. openai   —— OpenAI 兼容 /v1/audio/speech（火山方舟、硅基流动、Azure、本地 vLLM 都走这个）
 *   2. aliyun   —— DashScope CosyVoice 同步合成
 *   3. volc     —— 火山引擎 openspeech /api/v1/tts
 *   4. custom   —— 任意 URL，POST {text,voice,speed} → {url} | {base64} | 二进制
 *
 * 关键设计（对照同行踩过的坑）：
 *   - **降级不抛错**：未配置时返回 mode='text-only'，播控照常推进，只是不出声；
 *   - **内容寻址缓存**：text+voice+speed+format 哈希做文件名，同一句话反复播不重复花钱；
 *   - **时长先估算后校准**：合成前就能算出大概多长（用于排时间轴），合成后返回真实值；
 *   - **超时与重试**：单次默认 12 秒，失败按 500ms→1.5s 重试 2 次，仍失败则降级。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** 中文按 4 字/秒、英文按 2.8 词/秒估算，再除以语速倍率 */
const CN_CHARS_PER_SEC = 4;
const EN_WORDS_PER_SEC = 2.8;

const PROVIDERS = ['openai', 'aliyun', 'volc', 'custom'];

const DEFAULTS = {
  provider: '',
  baseUrl: '',
  apiKey: '',
  model: '',
  defaultVoice: '',
  format: 'mp3',
  timeoutMs: 12000,
  retries: 2,
};

function pickConfig(raw) {
  const s = raw || {};
  const provider = String(s.ttsProvider || s.provider || '').trim().toLowerCase();
  return {
    provider: PROVIDERS.includes(provider) ? provider : '',
    baseUrl: String(s.ttsBaseUrl || s.baseUrl || '').trim(),
    apiKey: String(s.ttsApiKey || s.apiKey || '').trim(),
    model: String(s.ttsModel || s.model || '').trim(),
    // 火山 openspeech 专用：appid 是「应用 ID」不是模型名，cluster 是集群名。
    // 旧配置把 appid 填在 ttsModel 里的，synthVolc 仍会兜底读取（见下方）。
    appId: String(s.ttsAppId || s.appId || '').trim(),
    cluster: String(s.ttsCluster || s.cluster || '').trim(),
    // 火山复刻预付费音色槽位（S_xxx，控制台下单后填）；留空走后付费自定义代号
    speakerId: String(s.voiceCloneSpeakerId || s.speakerId || '').trim(),
    defaultVoice: String(s.ttsVoice || s.voice || '').trim(),
    format: String(s.ttsFormat || s.format || 'mp3').trim(),
    timeoutMs: Number(s.ttsTimeoutMs) > 0 ? Number(s.ttsTimeoutMs) : DEFAULTS.timeoutMs,
    retries: Number.isFinite(Number(s.ttsRetries)) ? Math.max(0, Number(s.ttsRetries)) : DEFAULTS.retries,
  };
}

/** 是否具备真实合成能力 */
function configured(raw) {
  const c = pickConfig(raw);
  if (!c.provider) return false;
  if (c.provider === 'custom') return !!c.baseUrl;
  return !!(c.apiKey && (c.baseUrl || c.provider));
}

/**
 * 估算播放时长（毫秒）。
 * 用于「还没合成出来也要能把时间轴排出来」，误差约 ±15%。
 */
function estDurationMs(text, speed) {
  const t = String(text == null ? '' : text);
  if (!t.trim()) return 0;
  const sp = Math.min(2, Math.max(0.5, Number(speed) || 1));
  const cn = (t.match(/[\u4e00-\u9fa5]/g) || []).length;
  const en = (t.match(/[A-Za-z]+/g) || []).length;
  const digits = (t.match(/\d/g) || []).length;
  const sec = cn / CN_CHARS_PER_SEC + en / EN_WORDS_PER_SEC + digits / (CN_CHARS_PER_SEC * 2);
  return Math.max(300, Math.round((sec / sp) * 1000));
}

/**
 * 解析音频真实时长（毫秒）。支持 WAV（RIFF 头）与 MP3（帧头扫描）。
 * 解析失败返回 0，调用方回落到 estDurationMs 估算值。
 */
function parseDurationMs(buf, format) {
  try {
    if (!buf || !buf.length) return 0;
    const fmt = String(format || '').toLowerCase();
    // WAV: fmt 块给采样率/声道/位深，data 块给字节数
    if (fmt === 'wav' || (buf.length > 44 && buf.toString('ascii', 0, 4) === 'RIFF')) {
      let sampleRate = 0, channels = 0, bits = 0, dataBytes = 0;
      let off = 12;
      while (off + 8 <= buf.length) {
        const id = buf.toString('ascii', off, off + 4);
        const size = buf.readUInt32LE(off + 4);
        if (id === 'fmt ' && off + 8 + 16 <= buf.length) {
          channels = buf.readUInt16LE(off + 10);
          sampleRate = buf.readUInt32LE(off + 12);
          bits = buf.readUInt16LE(off + 22);
        } else if (id === 'data') {
          dataBytes = Math.min(size, buf.length - (off + 8));
          break;
        }
        off += 8 + size + (size % 2);
      }
      if (sampleRate > 0 && channels > 0 && bits > 0 && dataBytes > 0) {
        const bytesPerSec = sampleRate * channels * (bits / 8);
        return Math.round((dataBytes / bytesPerSec) * 1000);
      }
      return 0;
    }
    // MP3: 跳过 ID3v2，逐帧累加（MPEG1/2 Layer III）
    if (fmt === 'mp3' || buf[0] === 0xff) {
      let off = 0;
      if (buf.length > 10 && buf.toString('ascii', 0, 3) === 'ID3') {
        const sz = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
        off = 10 + sz;
      }
      const BR_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0];
      const BR_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0];
      const SR = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
      let totalMs = 0, frames = 0;
      while (off + 4 <= buf.length) {
        if (buf[off] !== 0xff || (buf[off + 1] & 0xe0) !== 0xe0) { off++; continue; }
        const ver = (buf[off + 1] >> 3) & 0x3;
        const layer = (buf[off + 1] >> 1) & 0x3;
        if (ver === 1 || layer !== 1) { off++; continue; }
        const brIdx = (buf[off + 2] >> 4) & 0xf;
        const srIdx = (buf[off + 2] >> 2) & 0x3;
        const pad = (buf[off + 2] >> 1) & 0x1;
        const br = (ver === 3 ? BR_V1 : BR_V2)[brIdx] * 1000;
        const sr = (SR[ver] || [])[srIdx] || 0;
        if (!br || !sr) { off++; continue; }
        const frameLen = Math.floor((ver === 3 ? 144 : 72) * br / sr) + pad;
        if (frameLen < 4) { off++; continue; }
        totalMs += ((ver === 3 ? 1152 : 576) / sr) * 1000;
        frames++;
        off += frameLen;
      }
      return frames ? Math.round(totalMs) : 0;
    }
    return 0;
  } catch (e) { return 0; }
}

/* ------------------------------------------------------------------ */
/* 缓存                                                                */
/* ------------------------------------------------------------------ */

function cacheDir(baseDir) {
  const d = path.join(baseDir || path.join(process.cwd(), 'data'), 'tts-cache');
  try { fs.mkdirSync(d, { recursive: true }); } catch (e) { /* 只读环境忽略 */ }
  return d;
}

function cacheKey(payload) {
  return crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
}

function readCache(dir, key, ext) {
  try {
    const f = path.join(dir, key + '.' + ext);
    if (!fs.existsSync(f)) return null;
    const buf = fs.readFileSync(f);
    if (!buf.length) return null;
    return { file: f, bytes: buf.length, buf };
  } catch (e) { return null; }
}

function writeCache(dir, key, ext, buf) {
  try {
    const f = path.join(dir, key + '.' + ext);
    fs.writeFileSync(f, buf);
    return f;
  } catch (e) { return ''; }
}

/* ------------------------------------------------------------------ */
/* 供应商实现                                                          */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withTimeout(fn, ms) {
  let timer = null;
  try {
    return await Promise.race([
      fn(),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('TTS 请求超时 ' + ms + 'ms')), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** OpenAI 兼容：POST {baseUrl}/audio/speech */
async function synthOpenai(text, opts, c) {
  const base = (c.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const url = /\/audio\/speech$/.test(base) ? base : base + '/audio/speech';
  const body = {
    model: c.model || 'tts-1',
    input: text,
    voice: opts.voice || c.defaultVoice || 'alloy',
    speed: Math.min(4, Math.max(0.25, Number(opts.speed) || 1)),
    response_format: opts.format || c.format,
  };
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey },
    body: JSON.stringify(body),
  });
  if (!r.ok) {
    const t = await r.text().catch(() => '');
    throw new Error('TTS 返回 ' + r.status + ' ' + String(t).slice(0, 200));
  }
  const ab = await r.arrayBuffer();
  return Buffer.from(ab);
}

/** 阿里 DashScope CosyVoice（同步返回音频 URL） */
async function synthAliyun(text, opts, c) {
  const base = (c.baseUrl || 'https://dashscope.aliyuncs.com').replace(/\/+$/, '');
  const url = /\/services\/aigc\/multimodal-generation\/generation$/.test(base)
    ? base
    : base + '/api/v1/services/aigc/multimodal-generation/generation';
  const body = {
    model: c.model || 'cosyvoice-v2',
    input: {
      text,
      voice: opts.voice || c.defaultVoice || 'longxiaochun',
      format: opts.format || c.format,
      sample_rate: 24000,
      rate: Math.min(2, Math.max(0.5, Number(opts.speed) || 1)),
    },
  };
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('TTS 返回 ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
  const u = (j.output && (j.output.audio && j.output.audio.url || j.output.url)) || j.audio_url;
  if (!u) throw new Error('TTS 未返回音频地址');
  const ar = await fetch(u);
  if (!ar.ok) throw new Error('音频下载失败 ' + ar.status);
  return Buffer.from(await ar.arrayBuffer());
}

/** 火山引擎 openspeech */
async function synthVolc(text, opts, c) {
  const url = c.baseUrl || 'https://openspeech.bytedance.com/api/v1/tts';
  const body = {
    // appid 是火山「应用 ID」：优先 ttsAppId；旧配置把 appid 填在 ttsModel 里时兜底用 model
    app: { appid: c.appId || c.model || '', cluster: opts.cluster || c.cluster || 'volcano_tts' },
    user: { uid: 'omnigrowth' },
    audio: {
      voice_type: opts.voice || c.defaultVoice || 'BV001_streaming',
      encoding: (opts.format || c.format) === 'wav' ? 'wav' : 'mp3',
      speed_ratio: Math.min(2, Math.max(0.2, Number(opts.speed) || 1)),
    },
    request: { reqid: crypto.randomUUID(), text, operation: 'query' },
  };
  // 模型名走 request.model（如 seedtts-1.1）；仅当 appid 已单独配置时才传，
  // 避免旧配置把 appid 填在 ttsModel 里时把 appid 当模型名发出去
  if (c.appId && c.model) body.request.model = c.model;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer;' + c.apiKey },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || (j.code && j.code !== 3000)) {
    throw new Error('TTS 返回 ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
  }
  const b64 = j.data;
  if (!b64) throw new Error('TTS 未返回音频数据');
  return Buffer.from(b64, 'base64');
}

/** 自定义：POST JSON，接受 {url} / {base64} / {audio} / 直接二进制 */
async function synthCustom(text, opts, c) {
  const r = await fetch(c.baseUrl, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, c.apiKey ? { Authorization: 'Bearer ' + c.apiKey } : {}),
    body: JSON.stringify({
      text,
      voice: opts.voice || c.defaultVoice,
      speed: Number(opts.speed) || 1,
      format: opts.format || c.format,
    }),
  });
  const ct = String(r.headers.get('content-type') || '');
  if (!r.ok) throw new Error('TTS 返回 ' + r.status);
  if (ct.includes('json')) {
    const j = await r.json().catch(() => ({}));
    const u = j.url || j.audio_url || (j.data && j.data.url);
    if (u) {
      const ar = await fetch(u);
      if (!ar.ok) throw new Error('音频下载失败 ' + ar.status);
      return Buffer.from(await ar.arrayBuffer());
    }
    const b64 = j.base64 || j.audio || (j.data && j.data.base64);
    if (b64) return Buffer.from(String(b64).replace(/^data:[^,]+,/, ''), 'base64');
    throw new Error('自定义 TTS 未返回音频');
  }
  return Buffer.from(await r.arrayBuffer());
}

const IMPL = { openai: synthOpenai, aliyun: synthAliyun, volc: synthVolc, custom: synthCustom };

/* ------------------------------------------------------------------ */
/* 对外主函数                                                          */
/* ------------------------------------------------------------------ */

/**
 * 合成一段语音。
 * @param {object} arg
 * @param {string} arg.text       要念的文字
 * @param {string} [arg.voice]    音色 ID
 * @param {number} [arg.speed]    语速倍率 0.5–2
 * @param {string} [arg.format]   mp3 / wav
 * @param {object} [arg.config]   租户设置（含 ttsProvider/ttsApiKey/...）
 * @param {string} [arg.dataDir]  缓存根目录
 * @param {boolean}[arg.noCache]  跳过读缓存
 * @returns {Promise<{ok:boolean, mode:'audio'|'text-only', file?:string, bytes?:number,
 *                    durationMs:number, provider?:string, cached?:boolean, reason?:string}>}
 */
async function synthesize(arg) {
  const a = arg || {};
  const text = String(a.text == null ? '' : a.text).trim();
  const speed = Math.min(2, Math.max(0.5, Number(a.speed) || 1));
  const est = estDurationMs(text, speed);

  if (!text) return { ok: false, mode: 'text-only', durationMs: 0, reason: '空文本' };

  const c = pickConfig(a.config);
  if (!configured(a.config)) {
    return { ok: false, mode: 'text-only', durationMs: est, reason: '未配置 TTS（不影响播控，只是不出声）' };
  }

  const format = String(a.format || c.format || 'mp3').replace(/^\./, '');
  const voice = String(a.voice || c.defaultVoice || '');
  const dir = cacheDir(a.dataDir);
  const key = cacheKey({ t: text, v: voice, s: speed, f: format, p: c.provider, m: c.model });

  if (!a.noCache) {
    const hit = readCache(dir, key, format);
    if (hit) {
      const real = parseDurationMs(hit.buf, format);
      return { ok: true, mode: 'audio', file: hit.file, bytes: hit.bytes, durationMs: real || est, durationReal: !!real, provider: c.provider, cached: true };
    }
  }
  // 只探缓存：平台统一充扣费前用它判断「这次要不要真调厂商」，未命中不产生任何费用
  if (a.cacheOnly) return { ok: false, mode: 'cache-miss', durationMs: est, reason: '缓存未命中' };

  const fn = IMPL[c.provider];
  if (!fn) return { ok: false, mode: 'text-only', durationMs: est, reason: '未知 TTS 供应商：' + c.provider };

  let lastErr = null;
  for (let attempt = 0; attempt <= c.retries; attempt++) {
    try {
      const buf = await withTimeout(() => fn(text, { voice, speed, format }, c), c.timeoutMs);
      if (!buf || !buf.length) throw new Error('TTS 返回空音频');
      const file = writeCache(dir, key, format, buf);
      const real = parseDurationMs(buf, format);
      return {
        ok: true, mode: 'audio', file, bytes: buf.length,
        durationMs: real || est, durationReal: !!real, provider: c.provider, cached: false,
      };
    } catch (e) {
      lastErr = e;
      if (attempt < c.retries) await sleep(500 * Math.pow(3, attempt));
    }
  }

  return {
    ok: false, mode: 'text-only', durationMs: est,
    reason: 'TTS 合成失败：' + (lastErr && lastErr.message ? lastErr.message : '未知错误'),
  };
}

/** 给前端看的能力描述（不泄露 key） */
function describe(raw) {
  const c = pickConfig(raw);
  return {
    configured: configured(raw),
    provider: c.provider || '',
    model: c.model || '',
    voice: c.defaultVoice || '',
    format: c.format,
    timeoutMs: c.timeoutMs,
    hint: configured(raw) ? '' : '未配置 TTS：播控与话术照常可用，但不会出声。填 ttsProvider + ttsApiKey 后可合成音频。',
  };
}

module.exports = {
  PROVIDERS,
  pickConfig,
  configured,
  describe,
  estDurationMs,
  parseDurationMs,
  synthesize,
  cacheDir,
  _internal: { pickConfig, cacheKey, synthOpenai, synthAliyun, synthVolc, synthCustom },
};
