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
    target_model: a.targetModel || 'cosyvoice-v3.5-flash', // 分流：克隆走便宜的 v3.5-flash，不跟随系统音色合成模型 c.model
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
 * volc 复刻接口根地址（V3 官方现行接口，V1 mega_tts 已停止迭代）。
 * ttsBaseUrl 既可能填根域名（https://openspeech.bytedance.com），也可能填 TTS
 * 的完整地址（.../api/v1/tts）——统一取 origin 再拼 V3 路径。
 */
function volcRoot(c) {
  const raw = String(c.baseUrl || 'https://openspeech.bytedance.com').trim().replace(/\/+$/, '');
  try { return new URL(raw).origin; } catch (e) { return raw.replace(/\/+$/, ''); }
}

function volcCloneUrl(c) {
  return volcRoot(c) + '/api/v3/tts/voice_clone';
}

/** V3 鉴权头：新版控制台 API Key（X-Api-Key）+ 请求 UUID */
function volcHeaders(c) {
  return {
    'Content-Type': 'application/json',
    'X-Api-Key': c.apiKey || '',
    'X-Api-Request-Id': crypto.randomUUID(),
  };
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
 * volc / custom 的 query / list / delete 协议说明：
 * - custom：POST <ttsBaseUrl> { action, voice_id, ... } → { status | voice_list | ok }
 *   （自建适配网关的约定协议，响应字段按「扁平 / data / output」三种常见形状兼容）
 * - volc：走官方 V3 接口（见 volcQuery / volcList / volcDelete），不再走自创 action 协议。
 */
async function postAction(provider, action, payload, c) {
  const url = String(c.baseUrl || '').trim();
  if (!url) throw new Error('缺少复刻接口地址（ttsBaseUrl）');
  const body = Object.assign({ action }, payload);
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

/**
 * 火山引擎声音复刻 V3（官方现行接口）：
 *   创建 POST /api/v3/tts/voice_clone  { speaker_id | custom_speaker_id, audio:{data,format}, language }
 *   查询 POST /api/v3/tts/get_voice    { speaker_id | custom_speaker_id } → status 0 未找到 / 2 成功 / 4 已激活
 * 音色槽位两种买法：预付费先在控制台下单拿到 S_xxx 槽位（填 settings.voiceCloneSpeakerId）；
 * 后付费走 custom_speaker_id 自定义代号（speaker_id 固定填 'custom_speaker_id'），本实现默认后者，
 * 代号以 zx_ 前缀生成，查询时据此区分。
 */
async function volcCreate(a, c) {
  // V3 要音频字节（base64），不接受 URL。优先直读本地样本文件（服务端已落盘），
  // 避免自拉签名 URL（签名 key 按租户隔离，未登录路由算不出同一签名）；无本地文件时再拉 URL。
  let buf = null;
  if (a.sampleFile && a.dataDir) {
    try { buf = fs.readFileSync(path.join(sampleDir(a.dataDir), path.basename(String(a.sampleFile)))); } catch (e) { buf = null; }
  }
  if (!buf) {
    const sr = await fetch(a.url);
    if (!sr.ok || typeof sr.arrayBuffer !== 'function') throw new Error('样本下载失败 ' + (sr.status || ''));
    buf = Buffer.from(await sr.arrayBuffer());
  }
  if (!buf.length) throw new Error('样本为空');
  if (buf.length > 10 * 1024 * 1024) throw new Error('样本超过火山 10MB 上限');

  const slot = String(c.speakerId || '').trim();
  const customName = slot ? '' : 'zx_' + crypto.randomBytes(6).toString('hex');
  const body = {
    speaker_id: slot || 'custom_speaker_id',
    audio: { data: buf.toString('base64'), format: a.ext || 'mp3' },
    language: 0,
    extra_params: { enable_audio_denoise: !!a.denoise },
  };
  if (customName) body.custom_speaker_id = customName;

  const r = await fetch(volcCloneUrl(c), {
    method: 'POST',
    headers: volcHeaders(c),
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    throw new Error('声音复刻返回 ' + r.status + ' ' + (j.message || j.code || JSON.stringify(j).slice(0, 160)));
  }
  return { voiceId: slot || customName, requestId: j.request_id || '', status: STATUS.PENDING };
}

async function volcQuery(voiceId, c) {
  const id = String(voiceId || '');
  const body = id.startsWith('zx_')
    ? { speaker_id: 'custom_speaker_id', custom_speaker_id: id }
    : { speaker_id: id };
  const r = await fetch(volcRoot(c) + '/api/v3/tts/get_voice', {
    method: 'POST',
    headers: volcHeaders(c),
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('声音复刻查询返回 ' + r.status + ' ' + (j.message || JSON.stringify(j).slice(0, 160)));
  const st = Number(j.status);
  return {
    voiceId: id,
    requestId: j.request_id || '',
    // 枚举：0 未找到 / 1 训练中 / 2 成功 / 3 失败 / 4 已激活；2、4 可合成
    status: (st === 2 || st === 4) ? STATUS.READY : ((st === 0 || st === 3) ? STATUS.FAILED : STATUS.PENDING),
    raw: { status: String(j.status == null ? '' : j.status), demoAudio: j.demo_audio || '' },
  };
}

/** 火山 V3 未提供音色列表接口：返回空列表（本地音色库仍完整） */
async function volcList() { return []; }

/** 火山 V3 未提供删除接口：明确报错，调用方仅本地移除并提示去控制台删 */
async function volcDelete() { throw new Error('火山 V3 未提供删除音色接口，请到火山控制台删除该音色'); }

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
/* volc 走官方 V3 接口；custom 走自建网关 action 协议 */
const QUERY_IMPL = {
  aliyun: aliyunQuery,
  volc: volcQuery,
  custom: (id, c) => actionQuery('custom', id, c),
};
const LIST_IMPL = {
  aliyun: aliyunList,
  volc: volcList,
  custom: (c) => actionList('custom', c),
};
const DELETE_IMPL = {
  aliyun: aliyunDelete,
  volc: volcDelete,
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
      ok: true, mode: 'demo', status: STATUS.PENDING,
      voiceId: '', provider: c.provider || '',
      // 租户侧中性文案：不暴露平台配置状态（演示/真实由 mode 字段内部区分，运营侧看日志与平台告警）
      reason: '样本已建档；尚未配置真实复刻通道，不能作为专属音色开播',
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
        prefix: a.prefix, sampleFile: a.sampleFile, dataDir: a.dataDir,
      }, c), Math.max(20000, c.timeoutMs * 2));
      return {
        ok: true, mode: 'real', provider: c.provider,
        voiceId: r.voiceId, status: r.status || STATUS.PENDING,
        targetModel: c.provider === 'aliyun' ? (a.targetModel || 'cosyvoice-v3.5-flash') : (a.targetModel || ''),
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
      : '录制 5–30 秒样本即可生成专属音色。',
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
