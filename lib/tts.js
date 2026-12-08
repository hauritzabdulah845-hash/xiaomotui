/**
 * TTS 适配层（零第三方依赖）
 * ─────────────────────────────────────────────────────────────
 * 目标：把「一句文字」变成「一个能播的音频」，并且**在没有配任何 key 时也能工作**。
 *
 * 四类供应商，按优先级自动挑选：
 *   1. openai   —— OpenAI 兼容 /v1/audio/speech（火山方舟、硅基流动、Azure、本地 vLLM 都走这个）
 *   2. aliyun   —— DashScope CosyVoice 同步合成（默认 cosyvoice-v3-flash，支持系统音色；
 *                 cosyvoice-v3.5-flash 不支持系统音色，只能用复刻/设计音色）
 *   3. volc     —— 火山引擎 openspeech /api/v1/tts
 *   4. custom   —— 任意 URL，POST {text,voice,speed,language,dialect} → {url} | {base64} | 二进制
 *
 * 关键设计（对照同行踩过的坑）：
 *   - **降级不抛错**：未配置时返回 mode='text-only'，播控照常推进，只是不出声；
 *   - **内容寻址缓存**：text+voice+speed+format+language+dialect 哈希做文件名，同一句话反复播不重复花钱；
 *   - **方言/语种/多音字透传**：支持 9+ 方言口音指令与多国语种提示，支持自定义多音字纠音替换；
 *   - **时长先估算后校准**：合成前就能算出大概多长（用于排时间轴），合成后返回真实值与云端计费字符数；
 *   - **超时与重试**：单次默认 12 秒，失败按 500ms→1.5s 重试 2 次，仍失败则降级。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** 中文按 4 字/秒、英文按 2.8 词/秒估算，再除以语速倍率 */
const CN_CHARS_PER_SEC = 4;
const EN_WORDS_PER_SEC = 2.8;

const PROVIDERS = ['openai', 'aliyun', 'volc', 'custom'];

const DEFAULT_ALIYUN_MODEL = 'cosyvoice-v3-flash'; // 系统音色合成模型
const DEFAULT_ALIYUN_CLONE_MODEL = 'cosyvoice-v3.5-flash'; // 克隆目标/克隆音色合成模型（便宜；不支持系统音色）
/** 默认兜底系统音色（须与系统合成模型同版本：v3-flash 用 _v3 后缀 ID） */
const DEFAULT_ALIYUN_VOICE = 'longxiaochun_v3';

/** 从阿里复刻 voice_id 前缀推断克隆目标模型，如 cosyvoice-v3.5-flash-zxab12-... */
function inferAliyunCloneModel(voiceId) {
  const m = String(voiceId || '').trim().match(/^(cosyvoice-v\d+(?:\.\d+)?(?:-(?:flash|plus))?)-/i);
  return m ? m[1].toLowerCase() : '';
}

/**
 * 双模型分流的模型解析（仅 aliyun）：
 * - system/default：cosyvoice-v3-flash（存量配置填 v3.5/v2 也纠正，避免系统音色被 418 拒绝）
 * - clone：音色记录模型 > voice_id 前缀推断 > 历史复刻配置（v2/v3.5）> v3.5-flash 兜底。
 *   无记录存量克隆历史上默认以 v3.5-flash 为目标，故最后兜底 v3.5；若实际是其它版本，
 *   合成失败会由 418 指引提示重新克隆，而不是静默改用系统模型冒充。
 */
function resolveAliyunSynthesisModel(opts) {
  const o = opts || {};
  if (o.voiceKind !== 'clone') return DEFAULT_ALIYUN_MODEL;
  const recorded = String(o.recordModel || '').trim();
  if (recorded) return recorded;
  const inferred = inferAliyunCloneModel(o.voiceId);
  if (inferred) return inferred;
  const configured = String(o.cloneTargetModel || '').trim();
  if (/^cosyvoice-v(?:2|3\.5-(?:flash|plus))$/i.test(configured)) return configured.toLowerCase();
  return DEFAULT_ALIYUN_CLONE_MODEL;
}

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

/** 语种别名 → 标准 BCP-47 / DashScope language_hints */
const LANG_HINTS = {
  中文: 'zh', 普通话: 'zh', zh: 'zh', 'zh-cn': 'zh',
  英文: 'en', 英语: 'en', en: 'en', 'en-us': 'en',
  日语: 'ja', ja: 'ja', 'ja-jp': 'ja',
  韩语: 'ko', ko: 'ko', 'ko-kr': 'ko',
  泰语: 'th', th: 'th',
  越南语: 'vi', vi: 'vi',
  马来语: 'ms', ms: 'ms',
  法语: 'fr', fr: 'fr',
  德语: 'de', de: 'de',
  俄语: 'ru', ru: 'ru',
};

function normalizeLanguageHint(lang, dialect) {
  const d = String(dialect || '').trim();
  const raw = String(lang || '').trim();
  if ((!raw || raw === '中文' || raw === '普通话') && (d === '粤语' || d === '广东' || d === '粤')) {
    return 'yue';
  }
  if (!raw) return 'zh';
  return LANG_HINTS[raw] || LANG_HINTS[raw.toLowerCase()] || raw.toLowerCase();
}

/**
 * 解析并应用多音字/自定义读音规则：
 * 支持格式：
 *   - 文本行 / 逗号 / 分号分隔：`重=chong, 长=zhang` 或 `银行=>yin hang\n重量=zhong liang` 或 `银行:银航`
 *   - JSON 数组：`[{"from":"银行","to":"银航"}]`
 */
function parsePolyphoneRules(rules) {
  if (!rules) return [];
  if (Array.isArray(rules)) {
    return rules
      .map((x) => ({ from: String((x && (x.from || x.word)) || '').trim(), to: String((x && (x.to || x.pronounce || x.replace)) || '').trim() }))
      .filter((x) => x.from && x.to && x.from !== x.to);
  }
  const str = String(rules).trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const arr = JSON.parse(str);
      if (Array.isArray(arr)) return parsePolyphoneRules(arr);
    } catch (e) { /* fall through to text parser */ }
  }
  const out = [];
  const items = str.split(/[\n,;；，]+/).map((s) => s.trim()).filter(Boolean);
  for (const item of items) {
    const m = /^(.+?)(?:=>|->|=|:|：)(.+)$/.exec(item);
    if (!m) continue;
    const from = m[1].trim();
    const to = m[2].trim();
    if (from && to && from !== to) out.push({ from, to });
  }
  // 长词优先匹配，避免短词误拆长词
  out.sort((a, b) => b.from.length - a.from.length);
  return out;
}

function applyPolyphoneRules(text, rules) {
  const src = String(text == null ? '' : text);
  const parsed = parsePolyphoneRules(rules);
  if (!src || !parsed.length) return { text: src, applied: 0 };
  let out = src;
  let applied = 0;
  for (const r of parsed) {
    if (out.includes(r.from)) {
      out = out.split(r.from).join(r.to);
      applied++;
    }
  }
  return { text: out, applied };
}

/**
 * 估算供应商真实计费字符数：
 *   - 阿里百炼 CosyVoice / Qwen-TTS 官方口径：1 个汉字 = 2 个字符，其余 1 个字符 = 1
 *   - 火山 / OpenAI / 其他：1 个字符 = 1
 */
function billableChars(text, provider, model) {
  const s = String(text == null ? '' : text);
  if (!s) return 0;
  const p = String(provider || '').toLowerCase();
  const m = String(model || '').toLowerCase();
  const isBailianDouble = p === 'aliyun' && (!m || /cosyvoice|qwen/.test(m));
  if (!isBailianDouble) return s.length;
  const hanzi = (s.match(/[\u4e00-\u9fff]/g) || []).length;
  return (s.length - hanzi) + hanzi * 2;
}

function pickConfig(raw) {
  const s = raw || {};
  const provider = String(s.ttsProvider || s.provider || '').trim().toLowerCase();
  return {
    provider: PROVIDERS.includes(provider) ? provider : '',
    baseUrl: String(s.ttsBaseUrl || s.baseUrl || '').trim(),
    apiKey: String(s.ttsApiKey || s.apiKey || '').trim(),
    model: String(s.ttsModel || s.model || '').trim(),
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

// 官方支持 Instruct 的 cosyvoice-v3-flash 系统音色（其余音色带 instruction 会被拒）；
const ALIYUN_INSTRUCT_VOICES = new Set(['longanhuan_v3', 'longanhuan', 'longanyang', 'longhuhu_v3']);
// longanhuan_v3 方言指令支持的方言（官方格式：请用<方言>表达。）
const ALIYUN_DIALECT_INSTRUCT = { 广东: '广东话', 四川: '四川话', 河南: '河南话', 湖南: '湖南话', 陕西: '陕西话', 山东: '山东话', 安徽: '安徽话', 东北: '东北话' };

function buildAliyunInstruction(opts) {
  const voice = String(opts.voice || '').trim();
  if (!ALIYUN_INSTRUCT_VOICES.has(voice)) return '';
  const explicit = String(opts.instruction || '').trim();
  if (explicit) return explicit;
  const dialect = String(opts.dialect || '').trim();
  if (voice === 'longanhuan_v3' && ALIYUN_DIALECT_INSTRUCT[dialect]) {
    return '请用' + ALIYUN_DIALECT_INSTRUCT[dialect] + '表达。';
  }
  return '';
}

/**
 * 阿里 DashScope CosyVoice HTTP 合成（同步返回音频 URL）。
 * 官方接口：POST /api/v1/services/audio/tts/SpeechSynthesizer
 * （旧代码误用 Qwen-TTS 的 multimodal-generation 路径，CosyVoice 模型在该路径下被拒）。
 * 接口地址兼容：留空走官方域名；填域名或业务空间域名（*.maas.aliyuncs.com）自动补路径；
 * 填到 /api/v1 自动补后半段；填完整 SpeechSynthesizer 地址原样用；
 * 填的是旧 multimodal-generation 完整地址则改写为 SpeechSynthesizer（旧路径对 CosyVoice 无效）。
 */
function aliyunSynthUrl(baseUrl) {
  const base = String(baseUrl || 'https://dashscope.aliyuncs.com').replace(/\/+$/, '');
  if (/\/services\/audio\/tts\/SpeechSynthesizer$/.test(base)) return base;
  if (/\/services\/aigc\/multimodal-generation\/generation$/.test(base)) {
    return base.replace(/\/services\/aigc\/multimodal-generation\/generation$/, '/services/audio/tts/SpeechSynthesizer');
  }
  if (/\/api\/v1$/.test(base)) return base + '/services/audio/tts/SpeechSynthesizer';
  return base + '/api/v1/services/audio/tts/SpeechSynthesizer';
}

async function synthAliyun(text, opts, c) {
  const url = aliyunSynthUrl(c.baseUrl);
  const model = c.model || DEFAULT_ALIYUN_MODEL;
  let voice = opts.voice || c.defaultVoice || DEFAULT_ALIYUN_VOICE;
  // v3-flash 合成时，存量配置/预置记录里的旧无后缀系统音色 ID 归一到 _v3，
  // 否则与模型版本不匹配被阿里以 418 拒绝；复刻 voice_id 不在映射表内，不受影响。
  if (model === 'cosyvoice-v3-flash') {
    voice = require('./voice-presets').normalizeAliyunVoiceId(voice);
  }
  const input = {
    text,
    voice,
    format: opts.format || c.format,
    sample_rate: 24000,
    rate: Math.min(2, Math.max(0.5, Number(opts.speed) || 1)),
  };
  const langHint = (opts.language || opts.dialect) ? normalizeLanguageHint(opts.language, opts.dialect) : '';
  if (langHint && langHint !== 'zh') {
    input.language_hints = [langHint];
  }
  const instruction = buildAliyunInstruction(Object.assign({}, opts, { voice }));
  if (instruction) input.instruction = instruction;

  let r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey },
    body: JSON.stringify({ model, input }),
  });
  let j = await r.json().catch(() => ({}));
  // 兼容旧模型（如 cosyvoice-v1 / v2）不支持 instruction 参数时的回退重试
  if (!r.ok && input.instruction && (r.status === 400 || r.status === 428) && /instruction|parameter/i.test(JSON.stringify(j))) {
    const cleanInput = Object.assign({}, input);
    delete cleanInput.instruction;
    r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey },
      body: JSON.stringify({ model, input: cleanInput }),
    });
    j = await r.json().catch(() => ({}));
  }
  if (!r.ok) throw new Error('TTS 返回 ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
  const u = (j.output && (j.output.audio && j.output.audio.url || j.output.url)) || j.audio_url;
  if (!u) throw new Error('TTS 未返回音频地址');
  const ar = await fetch(u);
  if (!ar.ok) throw new Error('音频下载失败 ' + ar.status);
  return Buffer.from(await ar.arrayBuffer());
}

/** 火山引擎 openspeech */
async function synthVolc(text, opts, c) {
  // 地址归一：用户常只填域名或填到 /v1，自动补全完整接口路径（与 openai/aliyun 同口径）
  let url = (c.baseUrl || 'https://openspeech.bytedance.com/api/v1/tts').replace(/\/+$/, '');
  if (!/\/api\/v1\/tts$/.test(url)) {
    url = /\/api\/v1$/.test(url) ? url + '/tts' : url + '/api/v1/tts';
  }
  const langHint = (opts.language || opts.dialect) ? normalizeLanguageHint(opts.language, opts.dialect) : '';
  const audio = {
    voice_type: opts.voice || c.defaultVoice || 'BV001_streaming',
    encoding: (opts.format || c.format) === 'wav' ? 'wav' : 'mp3',
    speed_ratio: Math.min(2, Math.max(0.2, Number(opts.speed) || 1)),
  };
  if (langHint && langHint !== 'zh') audio.language = langHint;
  const body = {
    app: { appid: c.model || '', cluster: opts.cluster || 'volcano_tts' },
    user: { uid: 'omnigrowth' },
    audio,
    request: { reqid: crypto.randomUUID(), text, operation: 'query' },
  };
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
      language: opts.language || '中文',
      dialect: opts.dialect || '普通话',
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
 * @param {string} [arg.language] 语种（中文/英文/日语/韩语/泰语/越南语/马来语…）
 * @param {string} [arg.dialect]  方言口音（普通话/四川/广东/东北…）
 * @param {string|Array} [arg.polyphoneRules] 多音字纠音规则
 * @param {string} [arg.instruction] 自定义情感/风格指令
 * @param {object} [arg.config]   租户设置（含 ttsProvider/ttsApiKey/...）
 * @param {string} [arg.dataDir]  缓存根目录
 * @param {boolean}[arg.noCache]  跳过读缓存
 * @returns {Promise<{ok:boolean, mode:'audio'|'text-only', file?:string, bytes?:number,
 *                    durationMs:number, provider?:string, cached?:boolean,
 *                    rawChars?:number, billableChars?:number, appliedPolyphone?:number, reason?:string}>}
 */
async function synthesize(arg) {
  const a = arg || {};
  const rawText = String(a.text == null ? '' : a.text).trim();
  const poly = applyPolyphoneRules(rawText, a.polyphoneRules);
  const text = poly.text;
  const speed = Math.min(2, Math.max(0.5, Number(a.speed) || 1));
  const est = estDurationMs(text, speed);

  if (!text) return { ok: false, mode: 'text-only', durationMs: 0, reason: '空文本' };

  const c = pickConfig(a.config);
  if (a.model) c.model = String(a.model).trim();
  const modelName = c.model || (c.provider === 'aliyun' ? DEFAULT_ALIYUN_MODEL : '');
  const bChars = billableChars(text, c.provider, modelName);

  if (!configured(a.config)) {
    return {
      ok: false, mode: 'text-only', durationMs: est,
      rawChars: text.length, billableChars: bChars, appliedPolyphone: poly.applied,
      reason: '未配置 TTS（不影响播控，只是不出声）',
    };
  }

  const format = String(a.format || c.format || 'mp3').replace(/^\./, '');
  const voice = String(a.voice || c.defaultVoice || '');
  const language = String(a.language || '').trim();
  const dialect = String(a.dialect || '').trim();
  const instruction = String(a.instruction || '').trim();
  const dir = cacheDir(a.dataDir);
  const key = cacheKey({
    t: text, v: voice, s: speed, f: format, p: c.provider, m: modelName,
    l: language && language !== '中文' ? language : '',
    d: dialect && dialect !== '普通话' ? dialect : '',
    i: instruction,
  });

  if (!a.noCache) {
    const hit = readCache(dir, key, format);
    if (hit) {
      const real = parseDurationMs(hit.buf, format);
      return {
        ok: true, mode: 'audio', file: hit.file, bytes: hit.bytes,
        durationMs: real || est, durationReal: !!real,
        provider: c.provider, model: modelName, cached: true, rawChars: text.length, billableChars: 0,
        savedChars: bChars, appliedPolyphone: poly.applied,
      };
    }
  }

  const fn = IMPL[c.provider];
  if (!fn) return { ok: false, mode: 'text-only', durationMs: est, reason: '未知 TTS 供应商：' + c.provider };

  let lastErr = null;
  for (let attempt = 0; attempt <= c.retries; attempt++) {
    try {
      const buf = await withTimeout(
        () => fn(text, { voice, speed, format, language, dialect, instruction }, c),
        c.timeoutMs
      );
      if (!buf || !buf.length) throw new Error('TTS 返回空音频');
      const file = writeCache(dir, key, format, buf);
      const real = parseDurationMs(buf, format);
      return {
        ok: true, mode: 'audio', file, bytes: buf.length,
        durationMs: real || est, durationReal: !!real,
        provider: c.provider, model: modelName, cached: false,
        rawChars: text.length, billableChars: bChars, appliedPolyphone: poly.applied,
      };
    } catch (e) {
      lastErr = e;
      if (attempt < c.retries) await sleep(500 * Math.pow(3, attempt));
    }
  }

  return {
    ok: false, mode: 'text-only', durationMs: est,
    rawChars: text.length, billableChars: 0, appliedPolyphone: poly.applied,
    reason: 'TTS 合成失败：' + (lastErr && lastErr.message ? lastErr.message : '未知错误') + errorHint(c, lastErr),
  };
}

/** 按供应商与错误特征给一句可操作的排查指引（只拼提示，不改原始错误） */
function errorHint(c, err) {
  const msg = String((err && err.message) || '');
  const p = (c && c.provider) || '';
  if (/401|403|unauthor|invalid.*key|鉴权|签名/i.test(msg)) {
    return '（指引：多为 API Key 无效或未开通该服务，请到服务商控制台核对 Key 与开通状态）';
  }
  if (/404|not found/i.test(msg)) {
    if (p === 'volc') return '（指引：接口地址可能不对，火山需完整地址 https://openspeech.bytedance.com/api/v1/tts，或把接口地址留空用官方默认）';
    if (p === 'openai') return '（指引：接口地址应填到 /v1（如 https://api.openai.com/v1），不要带 /audio/speech 后缀）';
    if (p === 'aliyun') return '（指引：接口地址留空用官方默认即可，自建网关才需要填）';
    return '（指引：接口地址可能不对，请核对后重试）';
  }
  if (/timeout|timed out|超时|ECONN|ENOTFOUND|fetch failed/i.test(msg)) {
    return '（指引：网络不通或服务商无响应，请检查服务器出网与接口地址）';
  }
  if (/\b418\b|InvalidParameter/i.test(msg) && p === 'aliyun') {
    return '（指引：多为模型与音色版本不匹配——cosyvoice-v3.5-flash 不支持系统音色，系统音色请用 cosyvoice-v3-flash + _v3 后缀音色 ID（如 longxiaochun_v3）；复刻音色的合成模型须与复刻目标模型同版本）';
  }
  if (/voice|音色/i.test(msg)) {
    return '（指引：默认音色可能与所选服务商不匹配，请换该服务商的音色 ID）';
  }
  return '';
}

/** 给前端看的能力描述（不泄露 key） */
function describe(raw) {
  const c = pickConfig(raw);
  const model = c.model || (c.provider === 'aliyun' ? DEFAULT_ALIYUN_MODEL : '');
  return {
    configured: configured(raw),
    provider: c.provider || '',
    model,
    defaultAliyunModel: DEFAULT_ALIYUN_MODEL,
    voice: c.defaultVoice || '',
    format: c.format,
    timeoutMs: c.timeoutMs,
    hint: configured(raw) ? '' : '未配置 TTS：播控与话术照常可用，但不会出声。填 ttsProvider + ttsApiKey 后可合成音频。',
  };
}

/* ------------------------------------------------------------------ */
/* 声音复刻（v2.6 P0-2：TTS 层的统一入口）                             */
/* ------------------------------------------------------------------ */

/**
 * 提交一次声音复刻（server.js 的 trainVoice / retrainVoice 走这里）。
 *
 * 链路：样本（已落盘的 URL，或现传的 sampleDataUrl）→ lib/voice-clone.js buildClone()
 * → 真实模式调服务商复刻接口（阿里 CosyVoice voice-enrollment 等），同步返回
 * providerVoiceId，状态为「训练中」，再由 lib/voice-clone-poller.js 回查到「训练完成」；
 * 未配 key 时走演示模式：只建档，不发请求、不产生 providerVoiceId（调用方凭
 * providerVoiceId 为空区分，切勿把演示建档当成真复刻完成）。
 *
 * 循环依赖说明：voice-clone.js 顶部 require 了本模块，故这里用函数内懒加载，
 * 不在顶部 require，避免循环引用拿到未初始化的 exports。
 *
 * @param {object} arg
 * @param {string} [arg.name] 音色名称
 * @param {string} [arg.url] 已落盘样本的可访问 URL（相对路径需配 publicBaseUrl 拼成公网地址）
 * @param {string} [arg.sampleUrl] 同 url（别名）
 * @param {string} [arg.publicBaseUrl] 站点公网地址
 * @param {string} [arg.sampleDataUrl] 现传样本 dataURL/base64（有它时先落盘再提交）
 * @param {string} [arg.sampleExt] 样本后缀
 * @param {number} [arg.sampleSeconds] 样本时长（秒，服务商取 3–30 交集）
 * @param {boolean} [arg.denoise] 是否降噪（默认 true）
 * @param {string} [arg.targetModel] 复刻目标模型（默认 cosyvoice-v3.5-flash；克隆音色合成须用同一模型）
 * @param {object} [arg.config] 租户 TTS 设置（同 synthesize 的 config；settings 为别名）
 * @param {string} [arg.dataDir] 数据根目录（落盘样本用）
 * @returns {Promise<{ok:boolean, mode:'real'|'demo', status:string, provider:string,
 *                    voiceId:string, providerVoiceId:string, requestId:string,
 *                    reason:string, url:string, sampleFile:string}>}
 */
async function cloneVoice(arg) {
  const a = arg || {};
  const vc = require('./voice-clone');
  const config = a.config || a.settings || {};
  let url = String(a.url || a.sampleUrl || '');
  let sampleFile = String(a.sampleFile || '');

  if (!url && a.sampleDataUrl) {
    const up = vc.uploadSample({ dataUrl: a.sampleDataUrl, ext: a.sampleExt, dataDir: a.dataDir });
    if (!up.ok) {
      return {
        ok: false, mode: vc.realCapable(config) ? 'real' : 'demo',
        status: vc.STATUS.FAILED, provider: '', voiceId: '', providerVoiceId: '',
        requestId: '', reason: up.reason || '样本保存失败', url: '', sampleFile: '',
      };
    }
    sampleFile = up.file;
    url = vc.sampleUrl(up.file);
  }

  const r = await vc.buildClone({
    name: a.name, url, publicBaseUrl: a.publicBaseUrl,
    sampleFile, dataDir: a.dataDir,
    sampleSeconds: a.sampleSeconds, denoise: a.denoise !== false,
    targetModel: a.targetModel, settings: config,
  });
  return {
    ok: !!r.ok, mode: r.mode || 'demo', status: r.status || vc.STATUS.FAILED, targetModel: r.targetModel || a.targetModel || '',
    provider: r.provider || '', voiceId: r.voiceId || '', providerVoiceId: r.voiceId || '',
    requestId: r.requestId || '', reason: r.reason || '', url: r.url || url, sampleFile,
  };
}

/**
 * 回查一次复刻状态（server.js 的 queryVoice 与轮询器走这里）。
 * 未配置 / 不支持复刻的 provider 返回 null，调用方保持原状态。
 */
async function queryCloneVoice(voiceId, config) {
  const vc = require('./voice-clone');
  return vc.queryClone(voiceId, config || {});
}

module.exports = {
  PROVIDERS,
  DEFAULT_ALIYUN_MODEL,
  DEFAULT_ALIYUN_CLONE_MODEL,
  DEFAULT_ALIYUN_VOICE,
  inferAliyunCloneModel,
  resolveAliyunSynthesisModel,
  LANG_HINTS,
  normalizeLanguageHint,
  buildAliyunInstruction,
  parsePolyphoneRules,
  applyPolyphoneRules,
  billableChars,
  pickConfig,
  configured,
  describe,
  estDurationMs,
  parseDurationMs,
  synthesize,
  cloneVoice,
  queryCloneVoice,
  cacheDir,
  _internal: {
    pickConfig, cacheKey, buildAliyunInstruction,
    synthOpenai, synthAliyun, synthVolc, synthCustom, parseDurationMs, aliyunSynthUrl, errorHint,
  },
};
