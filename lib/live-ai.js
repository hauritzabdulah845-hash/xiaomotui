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

/**
 * 清理 Markdown 符号与多余换行（只去符号、不改文字）。
 * 播控改文与所有送 TTS 的路径共用这一份：加粗 **、标题 ###、分隔线 ---、
 * 列表符号（- / * / + / 1.）都会被去掉，避免 TTS 把符号读出来或合成异常。
 */
function cleanSpokenText(raw) {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    // 分隔线整行：--- / *** / ___（含带空格写法 - - -）
    .replace(/^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*$/gm, '')
    // 列表符号：行首 - / * / + 或 1. / 1、（要求符号后有空格，避免误伤「-5元」「1.5元」）
    .replace(/^[ \t]*[-*+][ \t]+/gm, '')
    .replace(/^[ \t]*\d+[.、)][ \t]+/gm, '')
    .replace(/[*#`_~>]+/g, '')
    .replace(/\[[^\]]+\]\([^)]+\)/g, '')
    .replace(/\n+/g, ' ')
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
  // 小魔推口径的录入依据：核销规则 / 售后信息（生成的稿子里必须讲真实的核销与售后）
  if (prod.rules) parts.push('核销规则：' + String(prod.rules).trim());
  if (prod.afterSales) parts.push('售后信息：' + String(prod.afterSales).trim());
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

  // 1) 四维屏蔽前置检查（主播回避 / 屏蔽用户 / 问题词屏蔽）+ 七层过滤
  if (o.guards && typeof live.checkBarrageGuard === 'function') {
    const g = live.checkBarrageGuard({ nickname, content: question, guards: o.guards });
    if (!g.pass) {
      return { reply: '', source: 'guard', blocked: true, layer: g.layer, reason: g.reason };
    }
  }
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
        const replyText = checked.text.slice(0, 220);
        if (o.guards && typeof live.checkReplyGuard === 'function') {
          const rg = live.checkReplyGuard({ reply: replyText, guards: o.guards });
          if (!rg.pass) return { reply: '', source: 'reply-guard', blocked: true, reason: rg.reason };
        }
        return { reply: replyText, source: 'ai', blocked: false, grounded: !!grounded };
      }
    } catch (e) { /* 回落到本地素材/模板 */ }
  }

  // 3) 未配大模型或大模型异常/触发合规拦截时，回落到精确素材或本地意图模板
  const applyReplyGuard = (txt, src) => {
    const out = String(txt || '').trim();
    if (!out) return { reply: '', source: 'none', blocked: false };
    if (o.guards && typeof live.checkReplyGuard === 'function') {
      const rg = live.checkReplyGuard({ reply: out, guards: o.guards });
      if (!rg.pass) return { reply: '', source: 'reply-guard', blocked: true, reason: rg.reason };
    }
    return { reply: out, source: src, blocked: false };
  };
  if (grounded) return applyReplyGuard(grounded.slice(0, 200), 'product-grounding');
  if (typeof o.localSuggest === 'function') {
    const loc = String(o.localSuggest(question, nickname) || '').trim();
    if (loc) return applyReplyGuard(loc.slice(0, 180), 'local-template');
  }
  return { reply: '', source: 'none', blocked: false };
}

/**
 * 解析大模型返回的分段话术（支持 JSON 数组、---段落--- 或 【第N段 · XXX】 格式）
 */
function parseSegmentedScript(raw, defaultNames) {
  const s = String(raw || '').trim();
  if (!s) return null;

  // 1) JSON 数组格式
  const jsonMatch = s.match(/\[[\s\S]*\]/);
  if (jsonMatch) {
    try {
      const arr = JSON.parse(jsonMatch[0]);
      if (Array.isArray(arr) && arr.length >= 3) {
        const out = arr.map((x, idx) => {
          const clean = cleanSpokenText((x && (x.text || x.content)) || '');
          const fixed = live.autoFixCompliance(clean).text;
          return {
            key: 'p' + (idx + 1),
            name: String((x && (x.name || x.title)) || (defaultNames && defaultNames[idx]) || ('第' + (idx + 1) + '段')).trim().slice(0, 24),
            text: fixed,
            loop: idx >= 1 && idx <= 5,
          };
        }).filter((x) => x.text);
        if (out.length >= 3) return out;
      }
    } catch (e) { /* 继续用正则分段 */ }
  }

  // 2) 【第1段 · 开场留人】 或 ### 段落标题 格式
  const blocks = s.split(/(?=【第?\d*段?[·\s\-:：]*[^】\n]+】)/g).map((b) => b.trim()).filter(Boolean);
  if (blocks.length >= 3) {
    const out = blocks.map((b, idx) => {
      const m = b.match(/^【([^】]+)】\s*([\s\S]*)$/);
      const title = m ? m[1].replace(/^第\d+段\s*[·:：\-]?\s*/, '').trim() : ((defaultNames && defaultNames[idx]) || ('第' + (idx + 1) + '段'));
      const body = cleanSpokenText(m ? m[2] : b);
      return { key: 'p' + (idx + 1), name: title.slice(0, 24), text: live.autoFixCompliance(body).text, loop: idx >= 1 && idx <= 5 };
    }).filter((x) => x.text);
    if (out.length >= 3) return out;
  }

  // 3) 按空行切段兜底
  const paras = s.split(/\n{2,}/).map((x) => cleanSpokenText(x)).filter(Boolean);
  if (paras.length >= 3) {
    return paras.slice(0, 8).map((p, idx) => ({
      key: 'p' + (idx + 1),
      name: (defaultNames && defaultNames[idx]) || ('第' + (idx + 1) + '段'),
      text: live.autoFixCompliance(p).text,
      loop: idx >= 1 && idx <= 5,
    }));
  }
  return null;
}

/**
 * 大模型结构化直播话术生成（未配置 AI 或异常时自动降级到深度行业模板引擎）
 */
async function generateStructuredScriptWithAI(opts) {
  const o = opts || {};
  const brief = o.brief || {};
  const count = Math.max(1, Math.min(3, Number(o.count) || 3));
  const ai = o.ai;
  const fallback = () => ({
    source: 'local',
    versions: live.variants(brief, count),
  });

  if (brief.useAi === false || !ai || typeof ai.configured !== 'function' || !ai.configured() || typeof ai.chat !== 'function') {
    return fallback();
  }

  const sceneInfo = live.SCENES[brief.scene] || live.SCENES.goods;
  const platInfo = live.PLATFORMS[brief.platform] || live.PLATFORMS.douyin;
  const industry = String(brief.industry || '通用电商').trim();
  const styles = ['passion', 'expert', 'chatty', 'store'];
  const baseStyle = brief.style && live.STYLE_PROFILES[brief.style] ? brief.style : '';
  const prodCtx = formatProductContext(o.product);
  const segNames = sceneInfo.skeleton || ['开场留人', '产品亮相', '价值塑造', '报价促单', '信任售后', '互动暖场', '收尾引导'];

  const tasks = [];
  for (let i = 0; i < count; i++) {
    const styleKey = baseStyle || styles[i % styles.length];
    const st = live.STYLE_PROFILES[styleKey] || live.STYLE_PROFILES.passion;
    const sys = [
      '你是拥有千万级 GMV 操盘经验的直播运营总监与金牌主播，负责创作可直接上播开麦念的直播逐字稿。',
      '输出要求：严格返回 JSON 数组，每项包含 "name"（段落名称）和 "text"（口播正文，每段 80-160 字，总计 650-1000 字），共 ' + segNames.length + ' 段。',
      '口播风格：极度口语化、有呼吸感与停顿感、像真人在直播间对镜头说话；可用 {词A|词B} 少量防重变量词（不要使用 Markdown/星号/emoji）。',
      '合规底线：严禁医疗治愈功效、绝对化广告词（全网最低/第一/绝对）、收益承诺、私下加微信导流。',
    ].join('\n');
    const usr = [
      `平台：${platInfo.label}（${platInfo.style}）`,
      `场景：${sceneInfo.label}（${sceneInfo.hint}）`,
      `行业：${industry}`,
      `主播风格：${st.label}（${st.toneHint}）`,
      `版本序号：第 ${i + 1} 版（请采用与常规完全不同的开场切入角与句式结构）`,
      `段落骨架依次为：${segNames.join(' → ')}`,
      brief.product ? `主推商品/主题：${brief.product}` : '',
      brief.selling ? `核心卖点：${brief.selling}` : '',
      brief.price ? `价格与福利：${brief.price}` : '',
      brief.rules ? `核销规则（稿子里必须准确原样讲清楚：${brief.rules}，不得编造或改写）` : '',
      brief.afterSales ? `售后信息（稿子里必须准确原样讲清楚：${brief.afterSales}，不得编造或改写）` : '',
      brief.customerPrompt ? `商家特别要求：${brief.customerPrompt}` : '',
      // 小魔推式：当前开播任务上下文（平台/时段/多品队列），用于生成时段化话术
      brief.taskContext ? `当前任务上下文：${brief.taskContext}（按此时段与队列生成，不得编造其他商品）` : '',
      prodCtx ? `商品库档案（价格/参数必须严格一致）：\n${prodCtx}` : '',
    ].filter(Boolean).join('\n');

    tasks.push((async () => {
      try {
        const raw = await ai.chat({
          system: sys,
          user: usr,
          temperature: 0.78 + i * 0.05,
          maxTokens: 1600,
          timeout: Number(o.timeoutMs) || 12000,
        });
        const paras = parseSegmentedScript(raw, segNames);
        if (paras && paras.length >= 3) {
          return {
            version: i + 1,
            style: st.key,
            styleLabel: st.label,
            mode: 'ai',
            chars: paras.reduce((s, p) => s + p.text.length, 0),
            paras,
            source: 'ai',
          };
        }
      } catch (e) { /* 单版本失败回落本地 */ }
      const loc = live.variants(Object.assign({}, brief, { style: st.key, seed: (brief.product || '') + '|ai-fb|' + i }), 1)[0];
      return Object.assign({}, loc, { version: i + 1, source: 'local' });
    })());
  }

  const versions = await Promise.all(tasks);
  const aiHits = versions.filter((v) => v.source === 'ai').length;
  return {
    source: aiHits > 0 ? 'ai' : 'local',
    aiCount: aiHits,
    versions,
  };
}

/**
 * 大模型同义泛化防重（将一段话改写为 count 条可直接轮播的异构表达）
 */
async function generalizeWithAI(opts) {
  const o = opts || {};
  const text = String(o.text || '').trim();
  const count = Math.max(2, Math.min(5, Number(o.count) || 3));
  const ai = o.ai;
  const localOut = () => Object.assign({ source: 'local' }, live.generalizeVariants(text, { count }));

  if (!text || !ai || typeof ai.configured !== 'function' || !ai.configured() || typeof ai.chat !== 'function') {
    return localOut();
  }

  const prodCtx = formatProductContext(o.product);
  const sys = [
    '你是直播间防重改写专家。请把用户提供的原口播话术改写成 ' + count + ' 条“意思、价格、核心卖点完全一致，但句式、切入角度和用词明显不同”的版本，用于直播间循环轮播避免重复被平台判定同质化。',
    '要求：直接输出 JSON 字符串数组，例如 ["版本1...", "版本2...", "版本3..."]；每条自然口语，禁止出现违禁极限词/医疗词/加微信。',
  ].join('\n');
  const usr = (prodCtx ? `商品参考：\n${prodCtx}\n\n` : '') + `原话术：\n${text}`;

  try {
    const raw = await ai.chat({
      system: sys,
      user: usr,
      temperature: 0.85,
      maxTokens: 1000,
      timeout: Number(o.timeoutMs) || 8000,
    });
    const m = String(raw || '').match(/\[[\s\S]*\]/);
    if (m) {
      const arr = JSON.parse(m[0]);
      if (Array.isArray(arr) && arr.length >= 2) {
        const cleaned = arr
          .map((x) => live.autoFixCompliance(cleanSpokenText(String(x || ''))).text)
          .filter(Boolean)
          .slice(0, count);
        if (cleaned.length >= 2) {
          return {
            source: 'ai',
            variants: cleaned,
            pooledText: cleaned.join(' ||| '),
            count: cleaned.length,
          };
        }
      }
    }
  } catch (e) { /* fall back */ }
  return localOut();
}

/* ================================================================== */
/* 变量化改写向导（E2）：原文 → {a|b} 分支变量 + {产品}/{价格} 占位符   */
/* ================================================================== */

/** 本地规则改写的同义分支表（只包首次出现，避免把话术改得满篇花括号） */
const VAR_SYNONYMS = [
  ['欢迎新进来的朋友', ['欢迎新进来的朋友', '新进来的朋友欢迎你们', '刚进来的朋友看过来']],
  ['欢迎来到直播间', ['欢迎来到直播间', '欢迎走进直播间', '感谢来到直播间']],
  ['欢迎来到', ['欢迎来到', '欢迎走进', '感谢来到']],
  ['点击下方', ['点击下方', '点开下方', '戳一下下方']],
  ['小黄车', ['小黄车', '购物车', '下方链接']],
  ['不要错过', ['不要错过', '别错过', '千万别错过']],
  ['数量有限', ['数量有限', '库存不多', '手慢无']],
  ['抓紧时间', ['抓紧时间', '抓紧', '别犹豫']],
  ['赶紧', ['赶紧', '抓紧', '赶快']],
  ['朋友们', ['朋友们', '大家', '家人们']],
  ['今天', ['今天', '本场', '这一场']],
  ['现在', ['现在', '这会儿', '马上']],
  ['非常', ['非常', '特别', '真的']],
  ['特别', ['特别', '非常', '格外']],
];

/** 统计文本里 {a|b} 分支组数量 */
function countBranches(text) {
  const m = String(text || '').match(/\{[^{}]*\|[^{}]*\}/g);
  return m ? m.length : 0;
}

/**
 * 本地规则变量化改写（无模型通道时的诚实兜底）：
 * 1. 商品名 → {产品}，商品价 → {价格}（仅替换与商品价一致的数字）；
 * 2. 高频口播词 → {同义1|同义2|同义3} 分支（每词只包一次，最多 8 组）；
 * 3. 已有花括号内容不重复包裹。
 */
function variableRewriteLocal(text, opts = {}) {
  let out = String(text || '');
  const product = opts.product || null;
  const MAX_BRANCH = 8;
  let branches = countBranches(out);

  if (product && product.name && out.includes(product.name)) {
    out = out.split(product.name).join('{产品}');
  }
  if (product && Number(product.price) > 0) {
    const priceStr = String(Number(product.price));
    out = out.split(priceStr + '元').join('{价格}元').split('¥' + priceStr).join('¥{价格}').split('￥' + priceStr).join('￥{价格}');
  }
  for (const [word, optsArr] of VAR_SYNONYMS) {
    if (branches >= MAX_BRANCH) break;
    const idx = out.indexOf(word);
    if (idx < 0) continue;
    // 跳过已在花括号内的命中
    const before = out.slice(0, idx);
    if ((before.match(/\{/g) || []).length > (before.match(/\}/g) || []).length) continue;
    out = out.slice(0, idx) + '{' + optsArr.join('|') + '}' + out.slice(idx + word.length);
    branches++;
  }
  return { content: out, branchCount: branches };
}

/**
 * 变量化改写（AI 优先，本地规则兜底）：
 * 输出带 {a|b} 分支与 {产品}/{价格} 占位符的话术，播报时 applyVars 每轮随机抽分支，
 * 与 ||| 变体池互补（分支是句内随机，||| 是整段轮换）。
 */
async function variableRewriteWithAI(opts) {
  const o = opts || {};
  const text = String(o.text || '').trim();
  const ai = o.ai;
  const localOut = () => Object.assign({ source: 'local' }, variableRewriteLocal(text, { product: o.product }));

  if (!text || !ai || typeof ai.configured !== 'function' || !ai.configured() || typeof ai.chat !== 'function') {
    return localOut();
  }
  const prodCtx = formatProductContext(o.product);
  const sys = [
    '你是直播话术变量化改写专家。把用户的话术改写成「带随机分支变量」的版本，播报系统每轮会从每个 {选项1|选项2|选项3} 里随机抽一个，实现同义防重。',
    '要求：',
    '1. 保留原意、价格与卖点，不增删事实；',
    '2. 在 5–10 处关键表达（开场、转折、促单、互动）用 {选项1|选项2|选项3} 给出 2–3 个自然口语同义说法；',
    '3. 商品名统一写成 {产品}，商品价格数字写成 {价格}（如 {价格}元）；',
    '4. 直接输出改写后的话术全文，不要解释、不要 Markdown；禁止违禁极限词/医疗词/加微信。',
  ].join('\n');
  const usr = (prodCtx ? `商品参考：\n${prodCtx}\n\n` : '') + `原话术：\n${text}`;

  try {
    const raw = await ai.chat({
      system: sys,
      user: usr,
      temperature: 0.7,
      maxTokens: 1200,
      timeout: Number(o.timeoutMs) || 8000,
    });
    const cleaned = String(raw || '').replace(/```[a-z]*\n?/g, '').trim();
    if (cleaned && countBranches(cleaned) >= 2) {
      return { source: 'ai', content: cleaned, branchCount: countBranches(cleaned) };
    }
  } catch (e) { /* fall back */ }
  return localOut();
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
  generateStructuredScriptWithAI,
  generalizeWithAI,
  variableRewriteLocal,
  variableRewriteWithAI,
  countBranches,
};
