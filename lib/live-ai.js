'use strict';
/**
 * 智讯云播 · 实时大模型播控与海外多语种引擎（带合规护栏）
 * ─────────────────────────────────────────────────────────────
 * 补齐同行「星辰语音」实时改文 / DeepSeek 弹幕客服 / 出海 6 国自动翻译能力，
 * 并用本仓库独有的「六类合规红线自检 + 商品素材 Grounding」兜底，防止大模型乱吐违禁词。
 */

const live = require('./live-assist');

const LANG_MAP = {
  中文: { code: 'zh-CN', label: '中文', target: '简体中文' },
  普通话: { code: 'zh-CN', label: '中文', target: '简体中文' },
  英文: { code: 'en-US', label: '英文', target: 'natural conversational English' },
  英语: { code: 'en-US', label: '英文', target: 'natural conversational English' },
  日语: { code: 'ja-JP', label: '日语', target: '自然な日本語の話し言葉' },
  韩语: { code: 'ko-KR', label: '韩语', target: '자연스러운 한국어 구어체' },
  泰语: { code: 'th-TH', label: '泰语', target: 'ภาษาไทยที่เป็นธรรมชาติสำหรับไลฟ์สด' },
  越南语: { code: 'vi-VN', label: '越南语', target: 'tiếng Việt tự nhiên khi livestream' },
  马来语: { code: 'ms-MY', label: '马来语', target: 'Bahasa Melayu perbualan semula jadi untuk siaran langsung' },
  法语: { code: 'fr-FR', label: '法语', target: 'français oral naturel' },
  德语: { code: 'de-DE', label: '德语', target: 'natürliches gesprochenes Deutsch' },
  俄语: { code: 'ru-RU', label: '俄语', target: 'естественная русская устная речь' },
};

function resolveLang(lang) {
  const key = String(lang || '中文').trim();
  return LANG_MAP[key] || { code: 'zh-CN', label: key || '中文', target: key || '简体中文' };
}

function isForeignLanguage(lang) {
  const l = resolveLang(lang);
  return l.code !== 'zh-CN';
}

/** 清理模型吐出的 Markdown 符号与多余换行 */
function cleanSpokenText(raw) {
  return String(raw || '')
    .replace(/[*#`_~>]+/g, '')
    .replace(/\[[^\]]+\]\([^)]+\)/g, '')
    .replace(/\r?\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** 对 AI 输出跑六类合规红线自检：命中硬红线立即拦下，避免直播间挨刀 */
function sanitizeAndAudit(text) {
  const cleaned = cleanSpokenText(text);
  if (!cleaned) return { ok: false, text: '', reason: '空文本' };
  const audit = live.auditText(cleaned);
  if (audit.hardCount > 0) {
    return {
      ok: false,
      text: cleaned,
      audit,
      reason: '命中合规红线：' + audit.hits.filter((h) => h.level === 'hard').slice(0, 3).map((h) => h.word).join('、'),
    };
  }
  return { ok: true, text: cleaned, audit };
}

/** 格式化商品素材供提示词注入 */
function formatProductContext(prod) {
  if (!prod) return '';
  const points = (Array.isArray(prod.sellingPoints) ? prod.sellingPoints : [])
    .map((x) => String(x).replace(/^[0-9]+[.、)\s]*/, '').trim())
    .filter(Boolean);
  const parts = ['商品名称：' + (prod.name || '')];
  if (prod.price != null) {
    parts.push('直播间价格：' + prod.price + '元' + (prod.unit ? '/' + prod.unit : '') +
      (prod.originPrice > prod.price ? '（原价 ' + prod.originPrice + ' 元）' : ''));
  }
  if (prod.stock != null) parts.push('库存：' + prod.stock + (prod.unit || '件'));
  if (points.length) parts.push('核心卖点：' + points.join('；'));
  if (prod.params) parts.push('规格参数：' + String(prod.params).trim());
  if (prod.notes) parts.push('商家特别规则/禁忌：' + String(prod.notes).trim());
  return parts.join('\n');
}

/** 本地无大模型时的安全轻量改写 / 变量展开 */
function localRewrite(text, opts) {
  const o = opts || {};
  const prod = o.product || null;
  const vars = prod ? {
    product: prod.name || '',
    price: prod.price != null ? (prod.price + '元') : '',
    selling: Array.isArray(prod.sellingPoints) ? prod.sellingPoints.slice(0, 2).join('，') : '',
  } : {};
  let out = live.applyVars(String(text || ''), vars, 1, String(o.seed || Date.now()));
  const mode = String(o.mode || 'off');
  if (mode === 'humanized') {
    const leads = ['大家听我说啊，', '说白了就是，', '很多老粉都知道，', '重点看这里，', ''];
    const tails = ['', '，大家可以留意一下。', '，有需要的公屏扣 1。'];
    const l = live.pick(String(o.seed || '') + 'h_lead', leads);
    const t = live.pick(String(o.seed || '') + 'h_tail', tails);
    if (l && !out.startsWith(l)) out = l + out;
    if (t && !/[。！？!?]$/.test(out)) out = out + t;
  } else if (mode === 'semi') {
    const leads = ['接下来讲一下，', '这里补充一句，', '顺便跟大家说下，', ''];
    const l = live.pick(String(o.seed || '') + 's_lead', leads);
    if (l && !out.startsWith(l)) out = l + out;
  }
  return cleanSpokenText(out);
}

/**
 * 播控实时改文 / 跨语种口播改写：
 *   - off 模式且中文：仅做 {a|b} 多分支变量替换，原样读稿
 *   - free / semi / humanized 或非中文语种：若已配大模型，实时改写并做合规校验；失败自动回落本地
 */
async function rewriteLiveLine(opts) {
  const o = opts || {};
  const baseText = String(o.text || '').trim();
  const mode = String(o.mode || 'off');
  const language = String(o.language || '中文');
  const foreign = isForeignLanguage(language);
  const langInfo = resolveLang(language);

  if (!baseText && mode !== 'free') return { text: '', source: 'local', translated: false };

  // 关闭模式且中文原语：不耗 LLM，只展开 {变量|分支}
  if (mode === 'off' && !foreign) {
    return { text: localRewrite(baseText, o), source: 'local', translated: false };
  }

  const ai = o.ai;
  if (!ai || typeof ai.configured !== 'function' || !ai.configured() || typeof ai.chat !== 'function') {
    return { text: localRewrite(baseText, o), source: 'local', translated: false };
  }

  const prodCtx = formatProductContext(o.product);
  const custPrompt = String(o.customerPrompt || '').trim();
  const modeDirective = {
    free: '请结合商品信息与参考要点，进行自然流畅的自由口播发挥，保持口语感与成交节奏，但绝不能编造不存在的价格或参数。',
    semi: '请保留原意和核心事实，将下面参考话术改写成更自然、带直播口语节奏的一段话，避免与原句逐字雷同。',
    humanized: '请采用全拟人直播口吻改写（可带自然过渡、轻量口语词如“其实啊/你看”），保留事实与价格准确，读起来像真人现场聊天。',
    off: '请忠实原文语义输出，不要增删关键卖点和价格。',
  }[mode] || '请将话术润色成自然流畅的直播口播。';

  const langDirective = foreign
    ? `请直接翻译并本地化成地道口语化的 ${langInfo.target}（目标语种：${langInfo.label}），只输出可直接朗读的译文，不要附带中文解释。`
    : '请使用简体中文口语输出。';

  const system = [
    '你是专业直播语音播控助手。',
    modeDirective,
    langDirective,
    '合规要求：严禁使用医疗功效（包治/根治/抗癌）、收益承诺（稳赚/保本/躺赚）、绝对化用语（全网第一/最便宜/永久）和虚假背书。',
    '输出要求：纯口播文本，不要 Markdown 符号、不要标题、不要编号，控制在 180 字或对应外语 90 词以内。',
  ].join('\n');

  const userParts = [];
  if (prodCtx) userParts.push('【商品素材（唯一事实依据）】\n' + prodCtx);
  if (custPrompt) userParts.push('【主播/商家专属规则】\n' + custPrompt);
  if (baseText) userParts.push('【本段参考话术】\n' + baseText);
  else userParts.push('【任务】请围绕以上商品信息开场或讲解一个核心卖点。');

  try {
    const raw = await ai.chat({
      system,
      user: userParts.join('\n\n'),
      temperature: mode === 'free' ? 0.78 : 0.65,
      maxTokens: 320,
      timeout: Number(o.timeoutMs) || 4500,
    });
    if (!raw) return { text: localRewrite(baseText, o), source: 'local-fallback', translated: false };

    const checked = sanitizeAndAudit(raw);
    if (!checked.ok) {
      return {
        text: localRewrite(baseText, o),
        source: 'compliance-fallback',
        rejectedReason: checked.reason,
        translated: false,
      };
    }
    return { text: checked.text, source: 'ai', translated: foreign };
  } catch (e) {
    return { text: localRewrite(baseText, o), source: 'local-fallback', translated: false };
  }
}

/** 实时插话翻译（海外直播时主播打中文，自动翻成外语再合成语音） */
async function translateForLive(opts) {
  const o = opts || {};
  const text = String(o.text || '').trim();
  const language = String(o.targetLanguage || o.language || '中文');
  if (!text || !isForeignLanguage(language)) {
    return { text, translated: false, source: 'raw' };
  }
  const ai = o.ai;
  if (!ai || typeof ai.configured !== 'function' || !ai.configured() || typeof ai.chat !== 'function') {
    return { text, translated: false, source: 'unconfigured' };
  }
  const langInfo = resolveLang(language);
  try {
    const raw = await ai.chat({
      system: `你是直播实时同声传译。请把主播的中文插话直接翻译成地道、口语化、适合直接播报的 ${langInfo.target}（${langInfo.label}）。只输出译文纯文本，不要任何解释、引号或括号。`,
      user: text,
      temperature: 0.35,
      maxTokens: 240,
      timeout: Number(o.timeoutMs) || 4000,
    });
    const checked = sanitizeAndAudit(raw);
    if (!checked.ok) return { text, translated: false, source: 'compliance-fallback', rejectedReason: checked.reason };
    return { text: checked.text, translated: true, source: 'ai' };
  } catch (e) {
    return { text, translated: false, source: 'error' };
  }
}

/**
 * 实时弹幕语义应答（带七层过滤 + 商品素材 Grounding + 商家提示词 + 大模型 + 合规闸门）
 */
async function replyBulletWithAI(opts) {
  const o = opts || {};
  const question = String(o.question || '').trim();
  const nickname = String(o.nickname || '观众').trim();
  const language = String(o.language || '中文');
  const foreign = isForeignLanguage(language);
  const langInfo = resolveLang(language);
  if (!question) return { reply: '', source: 'empty', blocked: false };

  // 1) 七层过滤：联系方式 / 刷屏 / 负面 / 违规弹幕先拦截
  const filtered = live.filterText(question, {
    skipMeaningless: false,
    skipContact: true,
    skipNegative: true,
    skipSec: true,
    dupScope: o.dupScope || '',
  });
  if (!filtered.pass) {
    return { reply: '', source: 'filtered', blocked: true, layer: filtered.layer, reason: filtered.reason };
  }

  const grounded = typeof o.groundFn === 'function' ? String(o.groundFn(question) || '').trim() : '';
  const custPrompt = String(o.customerPrompt || '').trim();
  const prodCtx = formatProductContext(o.product);

  // 2) 若配置了真实大模型：让 AI 结合商品素材 + 商家专属提示词（如尾号规则、禁词约束）做口语化解答
  const ai = o.ai;
  if (ai && typeof ai.configured === 'function' && ai.configured() && typeof ai.chat === 'function') {
    const sys = [
      '你是直播间真人感很强的智能助播，正在直接用语音回复观众弹幕。',
      '回答要求：极度口语化、像真人聊天、简短利落（控制在 15–70 字），不要客服套话，不要 Markdown。',
      '事实边界：价格、库存、规格参数必须严格以【商品素材】和【精确查库结果】为准，没有写的参数绝不编造，诚实说以页面或客服确认为准。',
      '合规边界：严禁出现医疗功效、收益承诺、绝对化用语或引导加微信/私下转账。',
      foreign ? `语言要求：必须使用地道自然的 ${langInfo.target}（${langInfo.label}）回答观众。` : '语言要求：使用简体中文口语。',
    ].join('\n');

    const usr = [
      prodCtx ? '【商品素材】\n' + prodCtx : '',
      grounded ? '【精确查库结果（务必一致）】\n' + grounded : '',
      custPrompt ? '【商家客服专属规则】\n' + custPrompt : '',
      `【观众「${nickname}」弹幕】\n${question}`,
    ].filter(Boolean).join('\n\n');

    try {
      const raw = await ai.chat({
        system: sys,
        user: usr,
        temperature: 0.55,
        maxTokens: 200,
        timeout: Number(o.timeoutMs) || 4000,
      });
      const checked = sanitizeAndAudit(raw);
      if (checked.ok) {
        return { reply: checked.text.slice(0, 220), source: 'ai', blocked: false, grounded: !!grounded };
      }
    } catch (e) { /* 回落到本地素材/模板 */ }
  }

  // 3) 未配大模型或大模型异常/触发合规拦截时，回落到精确素材或本地意图模板
  if (grounded) return { reply: grounded.slice(0, 200), source: 'product-grounding', blocked: false };
  if (typeof o.localSuggest === 'function') {
    const loc = String(o.localSuggest(question, nickname) || '').trim();
    if (loc) return { reply: loc.slice(0, 180), source: 'local-template', blocked: false };
  }
  return { reply: '', source: 'none', blocked: false };
}

module.exports = {
  LANG_MAP,
  resolveLang,
  isForeignLanguage,
  cleanSpokenText,
  sanitizeAndAudit,
  formatProductContext,
  localRewrite,
  rewriteLiveLine,
  translateForLive,
  replyBulletWithAI,
};
