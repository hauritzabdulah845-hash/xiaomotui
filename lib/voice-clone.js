'use strict';
/**
 * 智讯云播 · 真实音色克隆（零第三方依赖，只用内置 fetch）
 *
 * 背景：v2.3 之前 `trainVoice` 只写一条本地记录并 4 秒后把状态改成「训练完成」，
 * 不产生任何真实音色 —— 这是对标小魔推 AI 闪播时最大的功能缺口。
 *
 * 本模块把「录音样本 → 云端复刻 → 拿到可合成 voice_id」这条链路补齐：
 *
 *   1. uploadSample()  把用户录的音频落盘到 data/voice-samples，返回可公开访问的 URL
 *   2. createVoice()   调服务商「声音复刻」接口，拿 voiceId
 *   3. queryVoice()    轮询复刻状态（OK / UNDEPLOYED / 处理中）
 *   4. listVoices()    查询账号下已有音色
 *   5. deleteVoice()   删除音色
 *   6. buildClone()    对外统一入口：判断走真实还是演示模式，返回归一结果
 *
 * 支持的服务商（复用 settings.ttsProvider，与 TTS 同一套 key）：
 *   - aliyun  DashScope voice-enrollment（cosyvoice-v1/v2、qwen-audio-3.0-tts）→ 真复刻
 *   - volc    火山引擎声音复刻（需单独开通）→ 真复刻
 *   - custom  自建复刻服务 → 透传
 *   - 其它 / 未配 key → 演示模式（demo），接口形状完全一致，前端不区分
 * create / query / list / delete 四家齐备（v2.4.2 起 volc、custom 也有状态查询，
 * 不会再出现「音色永远停在训练中」）；openai 只做合成，不做复刻。
 *
 * 设计原则：
 *   - 网络失败不抛到业务层，返回 { ok:false, mode:'demo', reason } 降级；
 *   - 每次调用都记 requestId，便于对账与排障；
 *   - 不落 API key 到日志。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ttsLib = require('./tts');
const { pickConfig, configured } = ttsLib;

/** 复刻状态机（对外统一口径） */
const STATUS = {
  PENDING: '训练中',
  READY: '训练完成',
  FAILED: '训练失败',
};

/** 样本要求（写进前端提示，和各家服务商取交集） */
const SAMPLE_RULE = {
  minSeconds: 5,
  maxSeconds: 30,
  recommendSeconds: 10,
  formats: ['mp3', 'wav', 'm4a', 'aac', 'ogg'],
  maxBytes: 8 * 1024 * 1024,
  tip: '安静环境、单人、无背景音乐，5–30 秒；10 秒左右效果最好。',
};

const ALIYUN_ENDPOINT = '/api/v1/services/audio/tts/customization';

/* ------------------------------------------------------------------ */
/* 样本落盘                                                            */
/* ------------------------------------------------------------------ */

/** 样本目录（与 tts 缓存分开，便于单独备份 / 清理） */
function sampleDir(dataDir) {
  return path.join(String(dataDir || path.join(__dirname, '..', 'data')), 'voice-samples');
}

function ensureDir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* ignore */ }
  return dir;
}

/** 只允许安全后缀，防目录穿越 */
function safeExt(name) {
  const ext = String(path.extname(String(name || '')) || '').toLowerCase().replace(/^\./, '');
  return SAMPLE_RULE.formats.includes(ext) ? ext : 'mp3';
}

/**
 * 把 dataURL / base64 音频落盘。
 * @param {object} arg
 * @param {string} arg.dataUrl   data:audio/mp3;base64,xxxx 或裸 base64
 * @param {string} [arg.ext]     后缀，缺省从 dataUrl 推断
 * @param {string} arg.dataDir   数据根目录
 * @param {string} [arg.tag]     文件名标签（如租户 id）
 * @returns {{ok:boolean, file?:string, bytes?:number, ext?:string, reason?:string}}
 */
function uploadSample(arg) {
  const a = arg || {};
  let s = String(a.dataUrl || '').trim();
  if (!s) return { ok: false, reason: '样本为空' };

  let ext = a.ext ? safeExt('x.' + a.ext) : '';
  const m = s.match(/^data:audio\/([a-zA-Z0-9.+-]+);base64,/);
  if (m) {
    if (!ext) ext = safeExt('x.' + m[1].replace('mpeg', 'mp3'));
    s = s.slice(m[0].length);
  }
  if (!ext) ext = 'mp3';

  let buf;
  try { buf = Buffer.from(s, 'base64'); } catch (e) { return { ok: false, reason: '样本不是合法 base64' }; }
  if (!buf.length) return { ok: false, reason: '样本为空' };
  if (buf.length > SAMPLE_RULE.maxBytes) {
    return { ok: false, reason: '样本超过 ' + Math.round(SAMPLE_RULE.maxBytes / 1048576) + 'MB，请压缩后再传' };
  }

  const dir = ensureDir(sampleDir(a.dataDir));
  const name = 'vs-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex') + '.' + ext;
  const fp = path.join(dir, name);
  try {
    fs.writeFileSync(fp, buf);
  } catch (e) {
    return { ok: false, reason: '样本落盘失败：' + e.message };
  }
  return { ok: true, file: name, bytes: buf.length, ext, fullPath: fp };
}

/** 样本对外 URL（播放器/服务商拉取用） */
function sampleUrl(file) {
  return '/api/voice/sample/' + encodeURIComponent(path.basename(String(file || '')));
}

/* ------------------------------------------------------------------ */
/* 各服务商实现                                                        */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withTimeout(fn, ms) {
  let timer = null;
  try {
    return await Promise.race([
      fn(),
      new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('声音复刻请求超时 ' + ms + 'ms')), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** 阿里 DashScope 声音复刻：create_voice / query_voice / list_voice / delete_voice */
async function aliyunVoice(action, payload, c) {
  const base = (c.baseUrl || 'https://dashscope.aliyuncs.com').replace(/\/+$/, '');
  const url = /\/audio\/tts\/customization$/.test(base) ? base : base + ALIYUN_ENDPOINT;
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + c.apiKey },
    body: JSON.stringify({ model: 'voice-enrollment', input: Object.assign({ action }, payload) }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (j && (j.message || (j.error && j.error.message))) || JSON.stringify(j).slice(0, 200);
    throw new Error('声音复刻返回 ' + r.status + ' ' + msg);
  }
  return { j, requestId: j.request_id || '' };
}

async function aliyunCreate(a, c) {
  const { j, requestId } = await aliyunVoice('create_voice', {
    target_model: a.targetModel || c.model || 'cosyvoice-v2',
    prefix: a.prefix || ('zx' + crypto.randomBytes(3).toString('hex')),
    url: a.url,
    max_prompt_audio_length: Math.min(30, Math.max(3, Number(a.sampleSeconds) || SAMPLE_RULE.recommendSeconds)),
    enable_preprocess: !!a.denoise,
  }, c);
  const voiceId = (j.output && j.output.voice_id) || '';
  if (!voiceId) throw new Error('声音复刻未返回 voice_id');
  return { voiceId, requestId, status: STATUS.PENDING };
}

async function aliyunQuery(voiceId, c) {
  const { j, requestId } = await aliyunVoice('query_voice', { voice_id: voiceId }, c);
  const o = j.output || {};
  const st = String(o.status || '').toUpperCase();
  return {
    voiceId,
    requestId,
    status: st === 'OK' ? STATUS.READY : (st === 'UNDEPLOYED' ? STATUS.FAILED : STATUS.PENDING),
    raw: { status: st, gmtCreate: o.gmt_create || '', gmtModified: o.gmt_modified || '' },
  };
}

async function aliyunList(c) {
  const { j } = await aliyunVoice('list_voice', { page_index: 0, page_size: 100 }, c);
  const list = (j.output && j.output.voice_list) || [];
  return list.map((x) => ({
    voiceId: x.voice_id, name: x.voice_id,
    status: String(x.status || '').toUpperCase() === 'OK' ? STATUS.READY : STATUS.PENDING,
    gmtCreate: x.gmt_create || '',
  }));
}

async function aliyunDelete(voiceId, c) {
  await aliyunVoice('delete_voice', { voice_id: voiceId }, c);
  return { ok: true };
}

/**
 * volc 复刻接口根地址。
 * ttsBaseUrl 既可能填根域名（https://openspeech.bytedance.com），也可能填 TTS
 * 的完整地址（.../api/v1/tts）——后者直接拼复刻后缀会 404，所以统一取 origin
 * 再拼路径，让 create / query / list / delete 落在同一个地址上。
 */
function volcCloneUrl(c) {
  const raw = String(c.baseUrl || 'https://openspeech.bytedance.com').trim().replace(/\/+$/, '');
  let root = raw;
  try { root = new URL(raw).origin; } catch (e) { /* 非标准 URL 就原样使用 */ }
  return root.replace(/\/+$/, '') + '/api/v1/mega_tts/voice_clone';
}

function cloneHeaders(c) {
  if (!c.apiKey) return { 'Content-Type': 'application/json' };
  return {
    'Content-Type': 'application/json',
    Authorization: c.provider === 'volc' ? 'Bearer;' + c.apiKey : 'Bearer ' + c.apiKey,
  };
}

/** 各家状态字符串归一到对外三态，未知状态按「训练中」处理 */
function normalizeStatus(raw) {
  const s = String(raw == null ? '' : raw).trim().toUpperCase();
  if (['OK', 'READY', 'SUCCESS', 'SUCCEEDED', 'DEPLOYED', 'AVAILABLE', '训练完成', '可用'].includes(s)) return STATUS.READY;
  if (['UNDEPLOYED', 'FAILED', 'FAIL', 'ERROR', 'DELETED', '训练失败'].includes(s)) return STATUS.FAILED;
  return STATUS.PENDING;
}

/**
 * volc / custom 的 query / list / delete 走同一套 action 协议：
 *   POST <复刻地址> { action, voice_id, ... } → { status | voice_list | ok }
 * 地址与 create 完全同源：volc 用 volcCloneUrl(c)，custom 用 ttsBaseUrl 原样。
 * 真实火山若账号接口路径或字段不同，把 ttsBaseUrl 指向自建适配网关即可，
 * 不必改代码。响应字段按「扁平 / data / output」三种常见形状都兼容。
 */
async function postAction(provider, action, payload, c) {
  const url = provider === 'volc' ? volcCloneUrl(c) : String(c.baseUrl || '').trim();
  if (!url) throw new Error('缺少复刻接口地址（ttsBaseUrl）');
  const body = Object.assign({ action }, payload);
  if (provider === 'volc') {
    body.app = { appid: c.model || '', cluster: 'volcano_tts' };
    body.user = { uid: 'zhixun' };
  }
  const r = await fetch(url, { method: 'POST', headers: cloneHeaders(c), body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('声音复刻返回 ' + r.status + ' ' + JSON.stringify(j).slice(0, 160));
  return { j, requestId: j.request_id || j.requestId || j.reqid || '' };
}

async function actionQuery(provider, voiceId, c) {
  const { j, requestId } = await postAction(provider, 'query_voice', { voice_id: String(voiceId) }, c);
  const o = j.output || j.data || j || {};
  const raw = o.status || o.voice_status || o.state || j.status || (o.voice && o.voice.status) || '';
  return { voiceId, requestId, status: normalizeStatus(raw), raw: { status: String(raw || 'PENDING') } };
}

async function actionList(provider, c) {
  const { j } = await postAction(provider, 'list_voice', { page_index: 0, page_size: 100 }, c);
  const o = j.output || j.data || j || {};
  const raw = o.voice_list || o.voices || j.voice_list || j.voices || [];
  return (Array.isArray(raw) ? raw : []).map((x) => ({
    voiceId: x.voice_id || x.voiceId || x.id || '',
    name: x.name || x.voice_id || x.voiceId || '',
    status: normalizeStatus(x.status),
    gmtCreate: x.gmt_create || x.createdAt || '',
  }));
}

async function actionDelete(provider, voiceId, c) {
  await postAction(provider, 'delete_voice', { voice_id: String(voiceId) }, c);
  return { ok: true };
}

/** 火山引擎声音复刻（接口形态与 TTS 一致，路径可配） */
async function volcCreate(a, c) {
  const url = volcCloneUrl(c);
  const r = await fetch(url, {
    method: 'POST',
    headers: cloneHeaders(c),
    body: JSON.stringify({
      app: { appid: c.model || '', cluster: 'volcano_tts' },
      user: { uid: 'zhixun' },
      audio: { url: a.url, format: a.ext || 'mp3' },
      request: { reqid: crypto.randomUUID(), model_type: 1 },
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('声音复刻返回 ' + r.status + ' ' + JSON.stringify(j).slice(0, 200));
  const voiceId = j.voice_id || (j.data && j.data.voice_id) || (j.speaker_id) || '';
  if (!voiceId) throw new Error('声音复刻未返回 voice_id');
  return { voiceId, requestId: j.reqid || '', status: STATUS.PENDING };
}

/** 自建服务：POST {url, name, ...} → {voiceId|voice_id} */
async function customCreate(a, c) {
  const r = await fetch(c.baseUrl, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, c.apiKey ? { Authorization: 'Bearer ' + c.apiKey } : {}),
    body: JSON.stringify({ action: 'create_voice', url: a.url, name: a.name, targetModel: a.targetModel, sampleSeconds: a.sampleSeconds }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('声音复刻返回 ' + r.status);
  const voiceId = j.voiceId || j.voice_id || (j.data && (j.data.voiceId || j.data.voice_id)) || '';
  if (!voiceId) throw new Error('声音复刻未返回 voice_id');
  return { voiceId, requestId: j.requestId || '', status: STATUS.PENDING };
}

const CREATE_IMPL = { aliyun: aliyunCreate, volc: volcCreate, custom: customCreate };
/* v2.4.2：query / list / delete 补齐 volc 与 custom，避免音色永远停在「训练中」 */
const QUERY_IMPL = {
  aliyun: aliyunQuery,
  volc: (id, c) => actionQuery('volc', id, c),
  custom: (id, c) => actionQuery('custom', id, c),
};
const LIST_IMPL = {
  aliyun: aliyunList,
  volc: (c) => actionList('volc', c),
  custom: (c) => actionList('custom', c),
};
const DELETE_IMPL = {
  aliyun: aliyunDelete,
  volc: (id, c) => actionDelete('volc', id, c),
  custom: (id, c) => actionDelete('custom', id, c),
};

/* ------------------------------------------------------------------ */
/* 对外统一入口                                                        */
/* ------------------------------------------------------------------ */

/**
 * 是否为「真实复刻」模式。
 * 注意：custom 只要有 baseUrl 就算已配置；aliyun / volc 必须有 key。
 */
function realCapable(settings) {
  const c = pickConfig(settings);
  if (!c.provider) return false;
  if (!CREATE_IMPL[c.provider]) return false;
  return configured(settings);
}

/**
 * 创建音色（真实优先，自动降级演示）。
 * @param {object} arg
 * @param {string} arg.name        音色名称
 * @param {string} arg.url         样本公网 URL（可传相对路径，配合 publicBaseUrl 拼全）
 * @param {string} [arg.publicBaseUrl] 站点公网地址，用于把相对样本路径拼成绝对 URL
 * @param {number} [arg.sampleSeconds]
 * @param {boolean}[arg.denoise]
 * @param {string} [arg.targetModel]
 * @param {object} arg.settings    租户设置（含 ttsProvider / ttsApiKey / ttsBaseUrl / ttsModel）
 * @returns {Promise<{ok:boolean, mode:'real'|'demo', voiceId?:string, status:string,
 *                    provider?:string, requestId?:string, reason?:string, url?:string}>}
 */
async function buildClone(arg) {
  const a = arg || {};
  const c = pickConfig(a.settings);

  let url = String(a.url || '');
  if (url && url.startsWith('/') && a.publicBaseUrl) {
    url = String(a.publicBaseUrl).replace(/\/+$/, '') + url;
  }

  if (!realCapable(a.settings)) {
    return {
      ok: true, mode: 'demo', status: STATUS.READY,
      voiceId: '', provider: c.provider || '',
      reason: c.provider
        ? '演示模式：未配置 ' + c.provider + ' 的复刻 key，仅本地建档，不产生真实音色'
        : '演示模式：未配置 TTS 服务商，仅本地建档；配置后可真实复刻',
      url,
    };
  }
  if (!url) {
    return { ok: false, mode: 'real', status: STATUS.FAILED, reason: '缺少样本 URL（服务商要求公网可访问）' };
  }
  if (!/^https?:\/\//.test(url)) {
    return { ok: false, mode: 'real', status: STATUS.FAILED, reason: '样本必须是公网 http(s) 地址，当前：' + url };
  }

  const fn = CREATE_IMPL[c.provider];
  let lastErr = null;
  for (let attempt = 0; attempt <= 1; attempt++) {
    try {
      const r = await withTimeout(() => fn({
        url, name: a.name, ext: a.ext, denoise: a.denoise,
        sampleSeconds: a.sampleSeconds, targetModel: a.targetModel,
        prefix: a.prefix,
      }, c), Math.max(20000, c.timeoutMs * 2));
      return {
        ok: true, mode: 'real', provider: c.provider,
        voiceId: r.voiceId, status: r.status || STATUS.PENDING,
        requestId: r.requestId || '', url,
      };
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await sleep(800);
    }
  }
  return {
    ok: false, mode: 'real', provider: c.provider, status: STATUS.FAILED,
    reason: (lastErr && lastErr.message) || '声音复刻失败',
  };
}

/** 查询复刻状态（未配置 / 不支持复刻的 provider 返回 null，调用方保持原状态） */
async function queryClone(voiceId, settings) {
  const c = pickConfig(settings);
  const fn = QUERY_IMPL[c.provider];
  if (!fn || !realCapable(settings) || !voiceId) return null;
  try {
    return await withTimeout(() => fn(String(voiceId), c), Math.max(8000, c.timeoutMs));
  } catch (e) {
    return { voiceId, status: STATUS.PENDING, error: e.message };
  }
}

/** 列出账号下已有音色 */
async function listClones(settings) {
  const c = pickConfig(settings);
  const fn = LIST_IMPL[c.provider];
  if (!fn || !realCapable(settings)) return [];
  try {
    return await withTimeout(() => fn(c), Math.max(8000, c.timeoutMs));
  } catch (e) {
    return [];
  }
}

/** 删除音色 */
async function deleteClone(voiceId, settings) {
  const c = pickConfig(settings);
  const fn = DELETE_IMPL[c.provider];
  if (!fn || !realCapable(settings) || !voiceId) return { ok: false, reason: '当前服务商不支持远程删除，已仅本地移除' };
  try {
    await withTimeout(() => fn(String(voiceId), c), Math.max(8000, c.timeoutMs));
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: e.message };
  }
}

/** 给前端看的能力描述（不泄露 key） */
function describe(settings) {
  const c = pickConfig(settings);
  const real = realCapable(settings);
  return {
    real,
    mode: real ? 'real' : 'demo',
    provider: c.provider || '',
    model: c.model || '',
    sample: SAMPLE_RULE,
    hint: real
      ? '真实复刻已就绪：录制 5–30 秒样本即可生成专属音色。'
      : '当前为演示模式：音色只在本地建档，不会真实复刻。配置 TTS 服务商 key（阿里 DashScope / 火山 / 自建）后自动切换为真实复刻。',
  };
}

module.exports = {
  STATUS,
  SAMPLE_RULE,
  sampleDir,
  uploadSample,
  sampleUrl,
  realCapable,
  buildClone,
  queryClone,
  listClones,
  deleteClone,
  describe,
  _internal: {
    pickConfig, configured, safeExt, withTimeout,
    CREATE_IMPL, QUERY_IMPL, LIST_IMPL, DELETE_IMPL,
    volcCloneUrl, cloneHeaders, normalizeStatus, postAction,
    actionQuery, actionList, actionDelete,
  },
};
