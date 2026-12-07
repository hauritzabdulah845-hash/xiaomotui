/**
 * 智讯云播 · AI 双通道适配器
 * ------------------------------------------------------------
 * 规则：
 *   1. 优先使用租户自配 OpenAI 兼容密钥（sourceMode: 'tenant'）；
 *   2. 若租户未配置且允许平台托管密钥池（allowPlatformKeyPool !== false），
 *      自动回落到平台全局托管池或环境变量 ZX_AI_*（sourceMode: 'platform'）；
 *   3. 均未配置、超时或报错时，自动回落到本地模板引擎（source: 'local'），业务不中断。
 * 因此返回 { content, source, sourceMode }，前端可如实展示来源并支持零消耗五档探测。
 */
const DB_REF = { get: null };
const PLATFORM_REF = { get: null };

function settings() {
  try { return (DB_REF.get && DB_REF.get().settings) || {}; } catch (e) { return {}; }
}

function platformSettings() {
  try {
    const p = (PLATFORM_REF.get && PLATFORM_REF.get()) || {};
    return {
      aiProvider: p.aiProvider || process.env.ZX_AI_PROVIDER || '',
      aiBaseUrl: p.aiBaseUrl || process.env.ZX_AI_BASE_URL || '',
      aiModel: p.aiModel || process.env.ZX_AI_MODEL || '',
      aiApiKey: p.aiApiKey || process.env.ZX_AI_API_KEY || '',
    };
  } catch (e) { return {}; }
}

function resolveConfig(overrideSettings) {
  const s = overrideSettings || settings();
  if (s.aiProvider !== 'local' && s.aiApiKey) {
    return {
      provider: String(s.aiProvider || 'openai').trim(),
      baseUrl: String(s.aiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      model: String(s.aiModel || 'gpt-4o-mini').trim(),
      apiKey: String(s.aiApiKey).trim(),
      sourceMode: 'tenant',
    };
  }
  if (s.allowPlatformKeyPool !== false) {
    const ps = platformSettings();
    if (ps.aiProvider !== 'local' && ps.aiApiKey) {
      return {
        provider: String(ps.aiProvider || 'openai').trim(),
        baseUrl: String(ps.aiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''),
        model: String(ps.aiModel || 'gpt-4o-mini').trim(),
        apiKey: String(ps.aiApiKey).trim(),
        sourceMode: 'platform',
      };
    }
  }
  return { provider: 'local', baseUrl: '', model: '', apiKey: '', sourceMode: 'local' };
}

function configured(overrideSettings) {
  return resolveConfig(overrideSettings).sourceMode !== 'local';
}

/** 平台托管池是否配了可用密钥（平台超管在 /api/platform/hosted-keys 填入，或 ZX_AI_* 环境变量）。不含任何密钥值，只返回布尔值。 */
function hostedConfigured() {
  const ps = platformSettings();
  return !!(ps.aiProvider && ps.aiProvider !== 'local' && ps.aiApiKey);
}

/** 租户自配是否配了可用密钥。 */
function tenantConfigured(overrideSettings) {
  const s = overrideSettings || settings();
  return !!(s.aiProvider && s.aiProvider !== 'local' && s.aiApiKey);
}

const REWRITE_SOURCE_LABELS = {
  tenant: '租户自配模型',
  platform: '平台托管模型',
  local: '本地规则改写（未接模型）',
};

function rewriteSourceLabel(sourceMode) {
  return REWRITE_SOURCE_LABELS[sourceMode] || REWRITE_SOURCE_LABELS.local;
}

/**
 * v2.6 P0-3 服务端自带话术改写模型：改写通道的状态说明。
 * 通道优先级已在 resolveConfig 里：租户自配 > 平台托管池 > 本地模板。
 * 本函数只做“如实说明”，不改优先级、不返回密钥、不伪装来源。
 */
function describeRewrite(overrideSettings) {
  const c = resolveConfig(overrideSettings);
  const hosted = hostedConfigured();
  const tenant = tenantConfigured(overrideSettings);
  return {
    sourceMode: c.sourceMode,
    source: c.sourceMode === 'local' ? 'local' : 'ai',
    sourceLabel: rewriteSourceLabel(c.sourceMode),
    model: c.model || '',
    tenantConfigured: tenant,
    hostedAvailable: hosted,
    hostedConfigured: hosted,
    configured: c.sourceMode !== 'local',
    notice: c.sourceMode === 'local'
      ? '当前未配置大模型：租户与平台托管池均无可用 Key，本次为本地规则改写（只做过渡语/同义替换/段落重排，非语义改写）。平台超管可在平台托管密钥池（/api/platform/hosted-keys）填入托管模型 Key，填入后全站改写自动走平台托管模型，无需各租户自配。'
      : ('本次改写走' + rewriteSourceLabel(c.sourceMode) + (c.model ? '（' + c.model + '）' : '') + '。'),
  };
}

/** 调用 OpenAI 兼容的 /chat/completions，失败返回 null。images 为可选图片（data URL 或 http(s) 链接），走多模态 content parts */
async function chat({ system = '', user = '', images = [], temperature = 0.7, maxTokens = 1200, timeout = 20000, settings: overrideSettings } = {}) {
  const c = resolveConfig(overrideSettings);
  if (c.sourceMode === 'local') return null;
  const imgs = (Array.isArray(images) ? images : []).filter((u) => typeof u === 'string' && u);
  const userContent = imgs.length
    ? [{ type: 'text', text: user }, ...imgs.map((u) => ({ type: 'image_url', image_url: { url: u } }))]
    : user;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(c.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + c.apiKey },
      body: JSON.stringify({
        model: c.model, temperature, max_tokens: maxTokens,
        messages: [system ? { role: 'system', content: system } : null, { role: 'user', content: userContent }].filter(Boolean)
      }),
      signal: ctl.signal
    });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch (e) { throw new Error('返回非 JSON：' + text.slice(0, 120)); }
    if (!r.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
    const out = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return out ? String(out).trim() : null;
  } catch (e) {
    chat.lastError = e.name === 'AbortError' ? 'AI 请求超时，已回落本地引擎' : (e.message || 'AI 调用失败');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * v2.6 P1-5 流式改写：OpenAI 兼容的 SSE 流式对话。
 * 返回完整文本；过程中每收到一段增量就调 onDelta(delta, fullSoFar)。
 * 服务商不支持 stream 或中途失败时返回 null（调用方回落到非流式 chat / 本地模板，
 * 不静默谎称“流式成功”）。
 */
async function chatStream({ system = '', user = '', temperature = 0.7, maxTokens = 1200, timeout = 30000, onDelta, settings: overrideSettings } = {}) {
  const c = resolveConfig(overrideSettings);
  if (c.sourceMode === 'local') return null;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(c.baseUrl + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + c.apiKey },
      body: JSON.stringify({
        model: c.model, temperature, max_tokens: maxTokens, stream: true,
        messages: [system ? { role: 'system', content: system } : null, { role: 'user', content: user }].filter(Boolean)
      }),
      signal: ctl.signal
    });
    if (!r.ok || !r.body) {
      chat.lastError = '流式接口返回 HTTP ' + r.status;
      return null;
    }
    let full = '';
    let buf = '';
    let sawAny = false;
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += Buffer.from(value).toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const event = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        for (const line of event.split('\n')) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          const payload = t.slice(5).trim();
          if (payload === '[DONE]') continue;
          let j; try { j = JSON.parse(payload); } catch (e) { continue; }
          const delta = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
          if (delta) {
            sawAny = true;
            full += delta;
            if (typeof onDelta === 'function') { try { onDelta(delta, full); } catch (e) { /* 忽略回调异常 */ } }
          }
        }
      }
    }
    if (!sawAny) {
      // 有的网关忽略 stream:true 直接返回完整 JSON：当作非流式成功处理
      chat.lastError = '网关未返回流式增量';
      return null;
    }
    return full.trim() ? full.trim() : null;
  } catch (e) {
    chat.lastError = e.name === 'AbortError' ? 'AI 流式请求超时' : (e.message || 'AI 流式调用失败');
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 生成内容：AI 优先，失败回落
 * @param {object} p  {system, user}
 * @param {function} local 本地模板生成函数，返回字符串
 */
async function generate(p, local) {
  const c = resolveConfig(p && p.settings);
  const ai = await chat(p);
  if (ai) return { content: ai, source: 'ai', sourceMode: c.sourceMode, model: c.model || '' };
  const content = await local();
  return { content, source: 'local', sourceMode: 'local', reason: chat.lastError || '' };
}

/**
 * 零消耗五档链路探测（不消耗 Token 额度）：
 * unconfigured | configured_unverified | ready | quota_exhausted | unreachable
 */
async function probe(arg1 = {}, arg2 = {}) {
  const hasTenant = arg1 && arg1.settings && typeof arg1.settings === 'object' && Object.keys(arg1.settings).length > 0;
  const isTenantDb = arg1 && ('settings' in arg1) && !('quick' in arg1) && !('verify' in arg1) && !('timeoutMs' in arg1);
  const overrideSettings = isTenantDb ? arg1.settings : arg1.settings;
  const opts = isTenantDb ? (arg2 || {}) : (arg1 || {});
  const c = resolveConfig(overrideSettings);
  if (c.sourceMode === 'local') {
    return {
      ok: false, state: 'unconfigured', tier: 'unconfigured', sourceMode: 'local', model: '',
      zeroCost: true, message: '未配置大模型密钥（当前使用本地话术引擎）',
    };
  }
  if (opts.quick || opts.verify === false) {
    return {
      ok: true, state: 'configured_unverified', tier: 'configured_unverified', sourceMode: c.sourceMode, model: c.model,
      zeroCost: true, message: '已就绪密钥（' + (c.sourceMode === 'platform' ? '平台托管池' : '租户自配') + '），可点击零消耗探测',
    };
  }
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Number(opts.timeoutMs) || 8000);
  try {
    const r = await fetch(c.baseUrl + '/models', {
      method: 'GET',
      headers: { 'Authorization': 'Bearer ' + c.apiKey },
      signal: ctl.signal,
    });
    const ms = Date.now() - t0;
    const rawText = await r.text().catch(() => '');
    let parsed = null;
    try { parsed = rawText ? JSON.parse(rawText) : null; } catch (e) { /* ignore */ }
    if (r.ok) {
      const models = parsed && Array.isArray(parsed.data) ? parsed.data.map((m) => m && m.id).filter(Boolean).slice(0, 30) : [];
      return {
        ok: true, state: 'ready', tier: 'ready', sourceMode: c.sourceMode, model: c.model,
        models, ms, zeroCost: true,
        message: '零消耗探测正常（' + (c.sourceMode === 'platform' ? '平台托管池' : '自配密钥') + ' · ' + ms + 'ms）',
      };
    }
    if (r.status === 402 || r.status === 429) {
      return {
        ok: false, state: 'quota_exhausted', tier: 'quota_exhausted', sourceMode: c.sourceMode, model: c.model,
        ms, zeroCost: true, message: '额度耗尽或触发限流 (HTTP ' + r.status + ')',
      };
    }
    if (r.status === 401 || r.status === 403) {
      return {
        ok: false, state: 'unreachable', tier: 'unreachable', sourceMode: c.sourceMode, model: c.model,
        ms, zeroCost: true, message: '密钥鉴权失败 (HTTP ' + r.status + ')',
      };
    }
    if (r.status === 404 || r.status === 405) {
      return {
        ok: true, state: 'configured_unverified', tier: 'configured_unverified', sourceMode: c.sourceMode, model: c.model,
        ms, zeroCost: true, message: '网关可达但未开放 /models（HTTP ' + r.status + '），需实发对话验证',
      };
    }
    return {
      ok: false, state: 'unreachable', tier: 'unreachable', sourceMode: c.sourceMode, model: c.model,
      ms, zeroCost: true, message: '模型网关返回异常 HTTP ' + r.status,
    };
  } catch (e) {
    return {
      ok: false, state: 'unreachable', tier: 'unreachable', sourceMode: c.sourceMode, model: c.model,
      ms: Date.now() - t0, zeroCost: true,
      message: e.name === 'AbortError' ? '连接模型网关超时' : ('网络不可达：' + (e.message || '未知错误')),
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 连通性自检（真实对话测试）：返回 { ok, ms, sourceMode, message } */
async function test(opts = {}) {
  const c = resolveConfig(opts.settings);
  if (c.sourceMode === 'local') return { ok: false, state: 'unconfigured', tier: 'unconfigured', message: '未配置 AI 服务（当前使用本地模板引擎）' };
  const t0 = Date.now();
  const r = await chat({ system: '你是连通性测试助手。', user: '只回复两个字：正常', maxTokens: 16, timeout: 15000, settings: opts.settings });
  if (r) return { ok: true, state: 'ready', tier: 'ready', sourceMode: c.sourceMode, ms: Date.now() - t0, message: '连接正常，模型回复：' + r.slice(0, 40) };
  return { ok: false, state: 'unreachable', tier: 'unreachable', sourceMode: c.sourceMode, ms: Date.now() - t0, message: chat.lastError || '连接失败' };
}

/** 统一的提示词：让模型输出贴合中文营销场景的纯文本 */
const SYS = {
  script: '你是一位资深直播操盘手，擅长写能直接照读的中文直播话术。要求口语化、有节奏、有互动引导，分【开场】【产品介绍】【互动】【逼单】【收尾】五段，不要 Markdown 标题符号。',
  copy: '你是一位中文营销文案专家，输出自然、具体、不堆砌形容词的短文案。每条独立成行，不要编号和解释。',
  article: '你是一位新媒体主编，擅长结构化长文，有观点有案例。输出纯文本，用小标题分段，不要 Markdown 符号。',
  opinion: '你是一位品牌舆情分析师，输出客观、分点、有结论的分析报告，包含声量判断、风险点、行动建议三部分。纯文本。'
};

module.exports = {
  chat, chatStream, generate, test, probe, configured, resolveConfig, SYS,
  hostedConfigured, tenantConfigured, rewriteSourceLabel, describeRewrite,
  setDB: (fn) => { DB_REF.get = fn; },
  setPlatformDB: (fn) => { PLATFORM_REF.get = fn; },
};
