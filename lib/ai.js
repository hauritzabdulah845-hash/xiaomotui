/**
 * 全域智营 · AI 双通道适配器
 * ------------------------------------------------------------
 * 规则：配置了 OpenAI 兼容密钥就走真实大模型；没配置、超时或报错，
 *       自动回落到本地模板引擎，业务不中断。
 * 因此返回 { content, source }，source 为 'ai' | 'local'，
 * 前端可以把「本次由 AI 生成 / 本地模板生成」如实展示给用户。
 */
const DB_REF = { get: null }; // 由 server.js 注入，避免循环依赖

function settings() {
  try { return (DB_REF.get && DB_REF.get().settings) || {}; } catch (e) { return {}; }
}

function configured() {
  const s = settings();
  return !!(s.aiProvider && s.aiProvider !== 'local' && s.aiApiKey);
}

/** 调用 OpenAI 兼容的 /chat/completions，失败返回 null */
async function chat({ system = '', user = '', temperature = 0.7, maxTokens = 1200, timeout = 20000 }) {
  if (!configured()) return null;
  const s = settings();
  const base = String(s.aiBaseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const model = s.aiModel || 'gpt-4o-mini';
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeout);
  try {
    const r = await fetch(base + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.aiApiKey },
      body: JSON.stringify({
        model, temperature, max_tokens: maxTokens,
        messages: [system ? { role: 'system', content: system } : null, { role: 'user', content: user }].filter(Boolean)
      }),
      signal: ctl.signal
    });
    const text = await r.text();
    let j; try { j = JSON.parse(text); } catch (e) { throw new Error('返回非 JSON：' + text.slice(0, 120)); }
    if (!r.ok) throw new Error((j.error && j.error.message) || ('HTTP ' + r.status));
    const c = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    return c ? String(c).trim() : null;
  } catch (e) {
    chat.lastError = e.name === 'AbortError' ? 'AI 请求超时，已回落本地引擎' : (e.message || 'AI 调用失败');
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
  const ai = await chat(p);
  if (ai) return { content: ai, source: 'ai', model: settings().aiModel || '' };
  const content = await local();
  return { content, source: 'local', reason: chat.lastError || '' };
}

/** 连通性自检：返回 { ok, ms, message } */
async function test() {
  if (!configured()) return { ok: false, message: '未配置 AI 服务（当前使用本地模板引擎）' };
  const t0 = Date.now();
  const r = await chat({ system: '你是连通性测试助手。', user: '只回复两个字：正常', maxTokens: 16, timeout: 15000 });
  if (r) return { ok: true, ms: Date.now() - t0, message: '连接正常，模型回复：' + r.slice(0, 40) };
  return { ok: false, ms: Date.now() - t0, message: chat.lastError || '连接失败' };
}

/** 统一的提示词：让模型输出贴合中文营销场景的纯文本 */
const SYS = {
  script: '你是一位资深直播操盘手，擅长写能直接照读的中文直播话术。要求口语化、有节奏、有互动引导，分【开场】【产品介绍】【互动】【逼单】【收尾】五段，不要 Markdown 标题符号。',
  copy: '你是一位中文营销文案专家，输出自然、具体、不堆砌形容词的短文案。每条独立成行，不要编号和解释。',
  article: '你是一位新媒体主编，擅长结构化长文，有观点有案例。输出纯文本，用小标题分段，不要 Markdown 符号。',
  opinion: '你是一位品牌舆情分析师，输出客观、分点、有结论的分析报告，包含声量判断、风险点、行动建议三部分。纯文本。'
};

module.exports = { chat, generate, test, configured, SYS, setDB: (fn) => { DB_REF.get = fn; } };
