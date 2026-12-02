/**
 * 智讯云播 · 直播话术与合规助手
 * ------------------------------------------------------------
 * 能力来源：同用户的另一套产品「智讯语音」（E:/直播语音/智讯语音）里的
 *   server/script.js、server/reception.js、server/private-ai-scene.json。
 * 借的是「方法与结构」，代码按本项目的多租户 / 算力 / 审计体系重写：
 *
 *   1. 结构化话术：场景骨架 + 多版本 + 语义分段 + 变量密度替换（本地即可用，不耗算力）
 *   2. 话术合规自检：医疗功效 / 收益承诺 / 层级计酬 / 虚假背书 / 工具越界 / 紧迫施压 六类
 *   3. 弹幕七层过滤：NFKC + 同形字还原（加Ⅴ / 徽信 / vx）+ 联系方式 / 刷屏 / 负面 / 违规
 *   4. 接待话术：进场 / 关注 / 点赞 / 礼物 / 评论承接，多分支模板 + 建议间隔
 *   5. 回复建议：FAQ 优先 → 意图模板 → 安全兜底（绝不编造价格与承诺）
 *
 * 纯函数，无第三方依赖，不读写数据库；频率/刷屏状态按「租户+场次」隔离。
 */
'use strict';

const PRIVATE_TEMPLATE = (() => {
  try { return require('./templates/private-ai.json'); } catch (e) { return null; }
})();

/* ================================================================== */
/* 一、平台风格                                                        */
/* ================================================================== */

const PLATFORMS = {
  douyin: {
    label: '抖音',
    style: '节奏紧凑、口语化、强留人和促单，多用短句和互动指令',
    hooks: ['先别划走', '扣个 1 让我看到', '最后 30 秒', '想要的扣「要」'],
    cta: ['点下方小黄车', '点个关注不迷路', '右上角点进来']
  },
  shipinhao: {
    label: '视频号',
    style: '亲切可信、重私域沉淀、强调品质和售后，语速舒缓',
    hooks: ['老朋友都懂', '点了关注就不会错过', '慢慢听我讲清楚'],
    cta: ['关注后进粉丝群', '点关注领专属福利', '转发给需要的朋友']
  },
  kuaishou: {
    label: '快手',
    style: '实在、接地气、重老铁信任，少套路多讲人话',
    hooks: ['老铁们看过来', '咱不整虚的', '今天给老铁们安排'],
    cta: ['点关注不迷路', '下方小黄车直接拍', '进粉丝群聊']
  },
  xiaohongshu: {
    label: '小红书',
    style: '真诚分享、重体验感和细节，弱促销强种草',
    hooks: ['姐妹们先收藏', '这个真的用了很久', '先说结论'],
    cta: ['主页看更多', '评论区问我', '收藏起来慢慢看']
  }
};

const platformOf = (key) => PLATFORMS[key] || PLATFORMS.douyin;

/* ================================================================== */
/* 二、话术骨架                                                        */
/* ================================================================== */

const SKELETON = [
  { key: 'hook', name: '开场留人', build: (v, p) => `${pick(v.seed + 'hook', p.hooks)}，今天给直播间的朋友准备了${v.product}的专属内容，停留三分钟有收获。` },
  { key: 'intro', name: '产品亮相', build: (v) => `今天讲的是${v.product}。${v.selling ? '它最大的特点是' + v.selling + '，' : ''}很多朋友问过我，今天一次性讲清楚。` },
  { key: 'value', name: '价值塑造', build: (v) => `先说值不值。${v.selling ? v.selling + '，' : ''}你平时接触同类型要花多少时间？今天在这里，我把方法直接讲透。` },
  { key: 'price', name: '报价促单', build: (v, p) => `${v.price ? '价格直接说：' + v.price + '。' : '价格和活动我放在页面上了，以页面显示为准。'}${pick(v.seed + 'cta', p.cta)}，需要的现在看。` },
  { key: 'trust', name: '信任背书', build: () => `我自己也在用，觉得值才拿出来讲。有售后问题找我，我负责到底，大家放心。` },
  { key: 'interact', name: '互动暖场', build: (v, p) => `直播间有没有老粉？老粉扣个「老粉」让我看到。新来的朋友${pick(v.seed + 'cta2', p.cta)}，接着聊。` },
  { key: 'close', name: '收尾引导', build: (v, p) => `今天就聊到这里，${pick(v.seed + 'close', p.cta)}。下次开播我们接着讲，感谢大家陪伴。` }
];

const NORMAL_LINES = [
  (v) => `老朋友都懂，今天不卖货，就聊聊天。`,
  (v) => `今天想跟大家聊聊${v.product || '最近的事'}，${v.selling ? '顺便说说我的看法：' + v.selling + '。' : ''}`,
  () => `这个话题其实挺有意思，我自己也琢磨了很久，慢慢讲给大家听。`,
  () => `有不同想法的朋友可以在评论区说说，我看到会认真回。`,
  () => `新来的朋友点个关注，以后开播你都能收到提醒，不着急走。`,
  () => `刚才有位朋友问的问题挺好的，我这里再展开讲两句。`,
  () => `今天就聊到这里，感谢大家陪我聊这么久，下次开播接着聊。`
];

const SCENES = {
  goods: { key: 'goods', label: '带货直播', hint: '成交漏斗：开场留人 → 卖点证明 → 价格锚定 → 催单收口', skeleton: ['开场留人', '产品亮相', '价值塑造', '报价促单', '信任背书', '互动暖场', '收尾引导'] },
  groupbuy: { key: 'groupbuy', label: '团购直播', hint: '突出套餐内容、到店核销、有效期与多人成团', skeleton: ['开场留人', '套餐介绍', '到店核销', '有效期说明', '成团福利', '互动答疑', '收尾引导'] },
  normal: { key: 'normal', label: '普通直播', hint: '互动聊天为主，不报价、不催单、不造紧迫', skeleton: ['开场留人', '今日话题', '内容分享', '观众互动', '观点交流', '氛围维护', '收尾引导'] },
  private_ai: { key: 'private_ai', label: '私域引流', hint: '8 个可循环口播块，唯一目标是让人进群看说明', skeleton: (PRIVATE_TEMPLATE && PRIVATE_TEMPLATE.skeleton) || ['开场定调', '为什么做私域', '私域不是加好友', 'AI 帮上哪几件活', '一套能跑通的流程', '说明在群里', '边界与合规', '收尾引导'] }
};

/* ================================================================== */
/* 三、变量与确定性伪随机                                               */
/* ================================================================== */

function hash(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const pick = (seed, arr) => (arr && arr.length ? arr[hash(seed) % arr.length] : '');

/**
 * 变量替换
 *   {产品} {价格} {卖点} {昵称} {问题} {行业} {群名}  → 取 vars
 *   {欢迎|感谢|谢谢}                                  → 多分支，按 seed 确定性选
 *   [昵称] [问题] [答案]                              → 接待模板语法
 * density 0~1：占位符替换比例，确定性（同输入同结果），0 全保留、1 全替换
 */
const VAR_ALIAS = {
  '产品': 'product', '价格': 'price', '卖点': 'selling', '福利': 'price',
  '昵称': 'nickname', '问题': 'question', '答案': 'answer', '行业': 'industry', '群名': 'group'
};

function applyVars(text, vars = {}, density = 1, seed = '') {
  const d = Math.max(0, Math.min(1, Number(density)));
  const v = vars || {};
  let out = String(text == null ? '' : text).replace(/\{([^{}]+)\}/g, (m, inner) => {
    const opts = String(inner).split('|').filter(Boolean);
    if (opts.length > 1) return pick(seed + '|' + inner, opts);
    const val = v[inner] !== undefined && v[inner] !== null
      ? v[inner]
      : (VAR_ALIAS[inner] ? v[VAR_ALIAS[inner]] : undefined);
    if (val === undefined || val === null || val === '') return m;
    if (d <= 0) return m;
    // 确定性分布：同一个占位符在同样的 density 下是否替换是固定的
    if (d < 1 && (hash(seed + '|' + inner + '|' + String(val)) % 100) / 100 >= d) return m;
    return String(val);
  });
  out = out.replace(/\[昵称\]/g, v.nickname || '朋友')
    .replace(/\[问题\]/g, v.question || '这个问题')
    .replace(/\[答案\]/g, v.answer || '我确认一下再回你');
  return out;
}

/* ================================================================== */
/* 四、分段与改写                                                      */
/* ================================================================== */

/** 语义分段：按句末标点切，超长单句保持整段，不改写原文 */
function segmentSemantic(text, targetLen = 300) {
  const sents = String(text || '').split(/(?<=[。！？!?；;])/).filter(x => x.trim());
  const out = [];
  let cur = '';
  for (const sent of sents) {
    if (cur.length + sent.length > targetLen && cur) { out.push(cur.trim()); cur = ''; }
    cur += sent;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.filter(Boolean);
}

/** 硬切分段：约 targetLen 字一段，优先在标点断句，超长单句才按字数切，不改写原文 */
function segmentHard(text, targetLen = 300) {
  const s = String(text || '').trim();
  if (!s) return [];
  const parts = s.split(/(?<=[。！？!?；;])/).filter(Boolean);
  const out = [];
  let cur = '';
  for (const part of parts) {
    if (part.length > targetLen) {
      if (cur) { out.push(cur); cur = ''; }
      let rest = part;
      while (rest.length > targetLen) { out.push(rest.slice(0, targetLen)); rest = rest.slice(targetLen); }
      cur = rest;
      continue;
    }
    if (cur.length + part.length > targetLen && cur) { out.push(cur); cur = ''; }
    cur += part;
  }
  if (cur.trim()) out.push(cur);
  return out.map(x => x.trim()).filter(Boolean);
}

const segment = (text, len = 300, mode = 'semantic') => (mode === 'hard' ? segmentHard(text, len) : segmentSemantic(text, len));

const LEADS = ['接下来', '再说一个重点', '很多朋友问到', '这里划个重点', '言归正传'];

/** 三种改写模式：整篇原样 / 逐句加过渡语 / 中段随机编排（首尾固定） */
function rewrite(paras, mode = 'whole', seed = '') {
  if (mode === 'sentence') {
    return paras.map((p, i) => Object.assign({}, p, { text: (i ? pick(seed + 'lead' + i, LEADS) + '，' : '') + p.text }));
  }
  if (mode === 'random' && paras.length > 3) {
    const head = paras[0];
    const tail = paras[paras.length - 1];
    const mid = paras.slice(1, -1);
    for (let i = mid.length - 1; i > 0; i--) {
      const j = hash(seed + 'shuffle' + i) % (i + 1);
      [mid[i], mid[j]] = [mid[j], mid[i]];
    }
    return [head, ...mid, tail];
  }
  return paras;
}

/* 拟人化：给稿子加口语语气词、停顿与轻微重复，确定性（同 seed 同结果） */
const FILLERS = ['嗯', '啊', '就是说', '你看', '对吧', '其实'];
function humanize(text, seed = '') {
  const sents = String(text || '').split(/(?<=[。！？!?；;])/).filter(x => x.trim());
  if (!sents.length) return String(text || '');
  return sents.map((s, i) => {
    let t = s.trim();
    // 每 2-3 句在句首加一个语气词（确定性挑词）
    if (i > 0 && hash(seed + 'hz' + i) % 3 !== 0) {
      t = pick(seed + 'filler' + i, FILLERS) + '，' + t;
    }
    // 长句中间加一次停顿标记（TTS 会读成自然停顿）
    if (t.length > 24) {
      const mid = Math.floor(t.length / 2);
      const cut = t.indexOf('，', mid - 6);
      if (cut > 0 && cut < t.length - 4) t = t.slice(0, cut + 1) + '……' + t.slice(cut + 1);
    }
    return t;
  }).join('');
}

/* ================================================================== */
/* 五、话术生成                                                        */
/* ================================================================== */

function privateAiBlocks(v) {
  // 私域场景刻意不报价、不承诺，留空时用安全默认值，绝不在稿子里留 {占位符} 让主播照读
  const vv = Object.assign({}, v);
  if (!vv.selling) vv.selling = '一套统一说明和一套可复制的流程';
  if (!vv.price) vv.price = '以群内说明为准';
  const tpl = PRIVATE_TEMPLATE;
  if (tpl && Array.isArray(tpl.script) && tpl.script.length) {
    return tpl.script.map(s => ({
      key: s.key, name: s.name, minutes: s.minutes || '', loop: !!s.loop,
      text: applyVars(s.text, vv, 1, v.seed + s.key),
      cta: (s.cta || []).map(c => applyVars(c, vv, 1, v.seed + s.key))
    }));
  }
  // 模板缺失时的通用 8 块骨架（不依赖外部文件，保证功能可用）
  const names = SCENES.private_ai.skeleton;
  const generic = [
    '刚进来的朋友先别急着划走，我先说清今天讲什么：不报价、不劝你买，只讲方法和资料在哪拿。',
    '为什么现在要把重心从「到处找人」挪到「服务好已经认识的人」，这里面的差别讲清楚。',
    '私域不是加个好友就完事，是能长期联系、能反复触达的关系。',
    'AI 在这件事上真正帮得上的是三件：整理内容、节省时间、把重复回答标准化。',
    '一套能跑通的流程：准备说明 → 固定输出 → 有人问就指向同一份资料。',
    '更细的说明我都放在{群名}里了，群公告第一份就是，自己看、不用回我。',
    '这里说清边界：不承诺收益、不承诺效果，涉及费用与规则一律以书面说明为准。',
    '今天就讲到这里，想看完整说明的进{群名}自取，按你自己的节奏来。'
  ];
  return names.map((name, i) => ({ key: 'p' + (i + 1), name, minutes: '', loop: i > 0 && i < 7, text: applyVars(generic[i] || '', vv, 1, v.seed + i), cta: [] }));
}

/**
 * 生成话术段落
 * brief: { scene, platform, product, selling, price, tone, audience, industry, group, seed }
 * 返回 [{ key, name, text, minutes?, loop?, cta? }]
 */
function buildScript(brief = {}) {
  const sceneKey = SCENES[brief.scene] ? brief.scene : 'goods';
  const p = platformOf(brief.platform);
  const v = {
    product: String(brief.product || '').trim() || '今天的内容',
    selling: String(brief.selling || '').trim(),
    price: String(brief.price || '').trim(),
    industry: String(brief.industry || '').trim() || '你所在的行业',
    group: String(brief.group || '').trim() || '粉丝群',
    nickname: String(brief.nickname || '').trim() || '朋友',
    seed: String(brief.seed || (brief.product || '') + '|' + sceneKey + '|' + (brief.selling || ''))
  };

  if (sceneKey === 'private_ai') return privateAiBlocks(v);

  if (sceneKey === 'normal') {
    return NORMAL_LINES.map((fn, i) => ({
      key: SKELETON[i].key, name: SCENES.normal.skeleton[i] || SKELETON[i].name,
      text: applyVars(fn(v), v, 1, v.seed + i)
    })).filter(x => x.text);
  }

  return SKELETON.map((seg, i) => {
    let text = applyVars(seg.build(v, p), v, 1, v.seed + seg.key);
    if (sceneKey === 'groupbuy') {
      text = text.replace(/今天讲的是/g, '今天带大家看的是');
      if (seg.key === 'price' && v.price) text = `团购价直接说：${v.price}。到店核销很方便，趁现在多囤几份。`;
      const names = SCENES.groupbuy.skeleton;
      if (names[i]) return { key: seg.key, name: names[i], text: text.trim() };
    }
    return { key: seg.key, name: seg.name, text: text.trim() };
  }).filter(x => x.text);
}

/** 多版本：每版换钩子/收尾，并用不同的改写模式，降低重复率 */
function variants(brief = {}, count = 3) {
  const modes = ['whole', 'sentence', 'random'];
  const out = [];
  for (let i = 0; i < Math.max(1, Math.min(5, count)); i++) {
    const b = Object.assign({}, brief, { seed: String(brief.seed || brief.product || '') + '|v' + i });
    const paras = buildScript(b);
    out.push({
      version: i + 1,
      mode: modes[i % modes.length],
      chars: paras.reduce((s, p) => s + p.text.length, 0),
      paras: rewrite(paras, modes[i % modes.length], b.seed)
    });
  }
  return out;
}

/** 把段落拼成适合提词器/复制粘贴的纯文本 */
function scriptToText(paras, withMinutes = true) {
  return (paras || []).map((p, i) => {
    const head = `【第${i + 1}段 · ${p.name}】` + (withMinutes && p.minutes ? p.minutes : '');
    const body = p.text + ((p.cta && p.cta.length) ? '\n（可换：' + p.cta.join(' / ') + '）' : '');
    return head + '\n' + body;
  }).join('\n\n');
}

/* ================================================================== */
/* 六、合规词库与话术自检                                              */
/* ================================================================== */

/**
 * 六类风险表述。
 *   hard = 硬红线，出现在对外话术里就可能被判违规/虚假宣传
 *   soft = 施压/紧迫类，平台允许但容易引起反感，提示即可
 */
const RISK_GROUPS = [
  {
    key: 'medical', label: '医疗功效', level: 'hard',
    words: ['治疗', '治好', '治愈', '根治', '降压', '降糖', '降脂', '降尿酸', '三高', '通血管', '排毒', '消炎', '防癌', '调理', '修复', '见效', '保证能好', '停药', '减药', '无副作用', '人人适用', '神药', '包治百病', '权威认证', '免检', 'fda']
  },
  {
    key: 'income', label: '收益承诺', level: 'hard',
    words: ['保证赚钱', '躺赚', '轻松赚', '稳赚', '包赚', '回本', '零风险', '兜底', '日加百人', '日加千人', '爆粉', '送钱', '暴利', '马上到手', '干了就给', '年入', '月入', '复购率90', '利润85', '无理由退款', '被动收入', '管道收益']
  },
  {
    key: 'pyramid', label: '层级计酬', level: 'hard',
    words: ['双轨', '太阳线', '拉人头', '下级', '伞下', '平级', '返利', '返点', '波比', '分红', '级差', '排线', '滑落', '公共线', '奖金制度', '晋升承诺', '总经销商', '原始股', '上市']
  },
  {
    key: 'endorse', label: '虚假背书', level: 'hard',
    words: ['专家研发', '医生推荐', '医院在用', '国医大师', '四大央媒', '央企背书', '绝不外传', '老师很牛']
  },
  {
    key: 'tool', label: '工具越界', level: 'hard',
    words: ['自动加人', '自动成交', '自动发消息', '代发', '保证出单', '包出单', '手把手带赚', '跟着做就赚', '加群就赚', '进群领钱', '进群就送钱', '扫码就有', '零成本躺赚']
  },
  {
    key: 'urgency', label: '紧迫施压', level: 'soft',
    words: ['限时', '名额', '最后机会', '最后几个', '群满即止', '抢位', '占位', '错过再等', '不进就亏', '今晚必须定', '赶紧', '趁热打铁', '免费送', '内部名额', '挑人', '听话照做', '进了就有']
  }
];

const RISK_INDEX = (() => {
  const m = new Map();
  for (const g of RISK_GROUPS) {
    for (const w of g.words) {
      const key = String(w).toLowerCase();
      if (!m.has(key)) m.set(key, g);   // 同一个词先出现的分组优先（hard 在前）
    }
  }
  return m;
})();

const RISK_WORDS = [...RISK_INDEX.keys()];

/**
 * 话术合规自检
 * 返回 { pass, level, hardCount, softCount, groups, hits }
 */
function auditText(text, opts = {}) {
  const s = String(text || '');
  const lower = s.toLowerCase();
  const hits = [];
  const seen = new Set();
  for (const [word, group] of RISK_INDEX) {
    let idx = lower.indexOf(word);
    while (idx >= 0 && hits.length < 200) {
      const key = word + '@' + idx;
      if (!seen.has(key)) {
        seen.add(key);
        hits.push({
          word, group: group.key, groupLabel: group.label, level: group.level, index: idx,
          snippet: s.slice(Math.max(0, idx - 10), Math.min(s.length, idx + word.length + 10))
        });
      }
      idx = lower.indexOf(word, idx + word.length);
    }
  }
  hits.sort((a, b) => a.index - b.index);
  const hard = hits.filter(h => h.level === 'hard');
  const soft = hits.filter(h => h.level === 'soft');
  const hardGroups = [...new Set(hard.map(h => h.groupLabel))];
  const softGroups = [...new Set(soft.map(h => h.groupLabel))];
  const ignoreSoft = opts.ignoreSoft === true;
  return {
    pass: hard.length === 0 && (ignoreSoft || soft.length === 0),
    level: hard.length ? 'hard' : (soft.length ? 'soft' : 'ok'),
    hardCount: hard.length,
    softCount: soft.length,
    groups: hardGroups,
    softGroups,
    hits,
    summary: hard.length
      ? `发现 ${hard.length} 处硬红线表述（${hardGroups.join('、')}），建议改写后再使用`
      : (soft.length ? `发现 ${soft.length} 处紧迫/施压类表述（${softGroups.join('、')}），建议弱化` : '未发现风险表述')
  };
}

/** 把自检结果转成给人看的几行提示 */
function riskReport(audit) {
  if (!audit || !audit.hits.length) return '合规自检：未发现风险表述 ✓';
  const lines = audit.hits.slice(0, 8).map(h => `· 「${h.word}」(${h.groupLabel}) …${h.snippet}…`);
  return `合规自检：${audit.summary}\n` + lines.join('\n') + (audit.hits.length > 8 ? `\n· 其余 ${audit.hits.length - 8} 处略` : '');
}

const DISCLAIMER = [
  '今天讲的是方法与工具，不构成任何收益、效果或结果承诺；涉及费用、权益、退出与合作规则，一律以书面说明和正式协议为准。',
  'AI 只做内容整理与建议，所有消息由使用者本人确认后发出；我们不代发、不自动加人、不获取通讯录，也不提供规避平台规则的方法。',
  '个案与演示不构成结果保证；是否继续了解、是否参与，均按你自己的节奏决定，我们不做催促。'
];

const PREFLIGHT = [
  '话术里有没有出现收益、见效天数、收入数字或复购率',
  '有没有出现制度、层级、返利、晋升、原始股',
  '有没有出现限时、名额、最后机会之类的话',
  '有没有把「进群」包装成带义务的福利或收益',
  '有没有承诺 AI 会自动加人、自动成交、自动发消息',
  '群公告/群文件里有没有同等口径的免责说明',
  '口头经不经得起录音、文字经不经得起截图',
  '所有回复是否仍由人工确认后才发出'
];

/* ================================================================== */
/* 七、弹幕过滤（七层链）                                              */
/* ================================================================== */

const HOMOGRAPH = {
  'а': 'a', 'е': 'e', 'о': 'o', 'р': 'p', 'с': 'c', 'у': 'y', 'х': 'x', 'і': 'i', 'ј': 'j',
  'ѕ': 's', 'ԁ': 'd', 'ɡ': 'g', 'α': 'a', 'ο': 'o', 'ρ': 'p', 'χ': 'x', 'ι': 'i', 'κ': 'k',
  'ν': 'v', '徽': '微'
};

const CONTACT_PATTERNS = [/加微/, /微信/, /私聊/, /私信我/, /扣扣/, /qq/, /电话/, /联系方式/, /加v/, /vx/, /wx/, /\d{11}/, /公众号/, /群号/];
const NEGATIVE_PATTERNS = [/傻/, /蠢/, /垃圾/, /骗子/, /滚蛋/, /去死/, /假货/, /举报/, /12315/, /骗人/];
const SEC_WORDS = ['洗钱', '刷单', '套现', '代开发票', '毒品', '枪支', '违禁品', '色情', '裸聊', '赌博', '站外'];
const MEANINGLESS_MAX = 6;

/** NFKC 规范化 + 同形字还原 + 剥离标点符号/emoji，输出小写 */
function normalizeText(input) {
  let s = String(input == null ? '' : input);
  if (typeof s.normalize === 'function') { try { s = s.normalize('NFKC'); } catch (e) { /* 忽略 */ } }
  const isPureLatin = /^[a-z]{3,}$/i.test(s);
  s = s.replace(/vx|wx/gi, '微信');
  const chars = Array.from(s);
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    let ch = HOMOGRAPH[chars[i]] || chars[i];
    if (ch === 'v' && !isPureLatin) {
      const prev = /[a-z]/i.test(chars[i - 1] || '');
      const next = /[a-z]/i.test(chars[i + 1] || '');
      if (!prev && !next) { out += '微信'; continue; }
    }
    const cp = ch.codePointAt(0) || 0;
    const isPunctOrSymbol =
      cp <= 47 || (cp >= 58 && cp <= 64) || (cp >= 91 && cp <= 96) || (cp >= 123 && cp <= 127) ||
      (cp >= 8192 && cp <= 8303) || (cp >= 8592 && cp <= 11263) || (cp >= 12288 && cp <= 12351) ||
      (cp >= 65024 && cp <= 65039) || (cp >= 65280 && cp <= 65381) || (cp >= 65504 && cp <= 65510) ||
      (cp >= 126976 && cp <= 129791);
    if (!isPunctOrSymbol) out += ch;
  }
  return out.toLowerCase();
}

/* 刷屏状态：tenant|session -> Map(文本 -> 最近时间戳[]) */
const DUP_STORE = new Map();
function recordDup(scope, text, windowMs, threshold) {
  const key = String(scope || 'default');
  let bucket = DUP_STORE.get(key);
  if (!bucket) { bucket = new Map(); DUP_STORE.set(key, bucket); }
  const t = Date.now();
  const arr = (bucket.get(text) || []).filter(x => t - x <= windowMs);
  arr.push(t);
  bucket.set(text, arr);
  if (bucket.size > 500) {
    for (const k of bucket.keys()) {
      const a = bucket.get(k) || [];
      if (!a.length || t - a[a.length - 1] > windowMs) bucket.delete(k);
    }
  }
  return arr.length >= threshold;
}
function clearDup(scope) {
  if (scope) DUP_STORE.delete(String(scope));
  else DUP_STORE.clear();
}

/**
 * 七层过滤：空 → 自己回显 → 无意义 → 联系方式 → 关键词 → 重复刷屏 → 负面 → 内容安全 → 通过
 * options: { selfEcho, skipMeaningless, skipContact, keywords:[{words,reply}], dupScope, dupWindow, dupThreshold, skipNegative, skipSec, secWords, extraRisk }
 */
function filterText(text, options = {}) {
  const raw = String(text == null ? '' : text).trim();
  if (!raw) return { pass: false, reason: '空内容', layer: 'empty' };
  if (options.selfEcho) return { pass: false, reason: '自己回显', layer: 'selfEcho' };

  const normalized = normalizeText(raw);
  const compact = normalized.replace(/\s/g, '');

  if (options.skipMeaningless !== false) {
    if (!compact) return { pass: false, reason: '无意义内容', layer: 'meaningless', normalized };
    if (compact.length <= MEANINGLESS_MAX && /^[\d]+$/u.test(compact)) {
      return { pass: false, reason: '无意义内容', layer: 'meaningless', normalized };
    }
  }

  if (options.skipContact !== false && CONTACT_PATTERNS.some(re => re.test(normalized))) {
    return { pass: false, reason: '含联系方式', layer: 'contact', normalized };
  }

  if (Array.isArray(options.keywords)) {
    for (const rule of options.keywords) {
      const words = Array.isArray(rule.words) ? rule.words : (rule.word ? [rule.word] : []);
      if (words.some(w => w && normalized.includes(String(w).toLowerCase()))) {
        return { pass: true, handled: true, layer: 'keyword', reply: String(rule.reply || ''), normalized, text: raw };
      }
    }
  }

  if (options.dupScope) {
    const windowMs = Number(options.dupWindow) || 5000;
    const threshold = Number(options.dupThreshold) || 3;
    if (recordDup(options.dupScope, compact, windowMs, threshold)) {
      return { pass: false, reason: '重复刷屏', layer: 'dup', normalized };
    }
  }

  if (options.skipNegative !== false && NEGATIVE_PATTERNS.some(re => re.test(normalized))) {
    return { pass: false, reason: '负面评论', layer: 'negative', normalized };
  }

  if (options.skipSec !== false) {
    const extra = Array.isArray(options.secWords) ? options.secWords : [];
    const extraRisk = Array.isArray(options.extraRisk) ? options.extraRisk : [];
    if ([...SEC_WORDS, ...extra, ...extraRisk].some(w => normalized.includes(String(w).toLowerCase()))) {
      return { pass: false, reason: '含违规内容', layer: 'sec', normalized };
    }
  }

  return { pass: true, text: raw, normalized, layer: 'pass' };
}

/* ================================================================== */
/* 八、接待话术                                                        */
/* ================================================================== */

const MAX_VARIANTS = 3;

const RECEPTION = {
  welcome: {
    key: 'welcome', label: '进场欢迎', hint: '观众进入时给一句欢迎，顺势把「说明在群里」讲清楚', minInterval: 30,
    lines: [
      '{欢迎|热烈欢迎|很高兴见到}「[昵称]」{来到|进入}直播间，先别急着走，重点马上讲到。',
      '「[昵称]」来了，{扣个 1|打个招呼}让我看到你，有问题直接打在公屏上。',
      '{欢迎|欢迎欢迎}「[昵称]」，{想细看的|想看完整说明的}我放在{群名}里了，群公告第一份就是，自己看、不用回我。'
    ]
  },
  follow: {
    key: 'follow', label: '关注答谢', hint: '对方点关注后的一句答谢，不追问、不催单', minInterval: 15,
    lines: [
      '{感谢|谢谢}「[昵称]」的关注，{下次开播|后面开播}你就能收到提醒。',
      '「[昵称]」关注了，{感谢|谢谢}，有想了解的直接问，我看到就回，不着急。'
    ]
  },
  thumb: {
    key: 'thumb', label: '点赞答谢', hint: '点赞是最轻的互动，一句就够，别堆话', minInterval: 10,
    lines: [
      '{感谢|谢谢}「[昵称]」的点赞。',
      '「[昵称]」点了赞，{收到|看到了}，我{接着讲|继续往下说}。'
    ]
  },
  gift: {
    key: 'gift', label: '礼物答谢', hint: '逐条答谢，不做金额比较、不引导攀比', minInterval: 0,
    lines: [
      '{感谢|谢谢}「[昵称]」的{礼物|心意}，{太客气了|破费了}。',
      '「[昵称]」送的礼物收到了，{感谢|谢谢}，我{接着讲|继续}。'
    ]
  },
  reply: {
    key: 'reply', label: '评论承接', hint: '把答案套进模板；没有答案时只做承接，不编造', minInterval: 5,
    lines: [
      '「[昵称]」{问的|说的}这个，[答案]',
      '{看到|有}朋友问[问题]，「[昵称]」[答案]'
    ]
  }
};

const KIND_ORDER = ['welcome', 'follow', 'thumb', 'gift', 'reply'];

function receptionBuild(kind, input = {}) {
  const t = RECEPTION[kind] || RECEPTION.welcome;
  const nickname = String(input.nickname || '').trim().slice(0, 16) || '朋友';
  const vars = {
    nickname,
    question: String(input.question || '').trim().slice(0, 40),
    answer: String(input.answer || '').trim().slice(0, 120),
    group: String(input.group || '').trim().slice(0, 20) || '粉丝群'
  };
  const out = [];
  for (let i = 0; i < Math.min(MAX_VARIANTS, t.lines.length); i++) {
    const line = applyVars(t.lines[i].replace(/\{群名\}/g, vars.group), vars, 1, nickname + '|' + i);
    if (line && out.indexOf(line) < 0) out.push(line);
  }
  return { kind: t.key, label: t.label, reply: out[0] || '', variants: out, interval: t.minInterval, hint: t.hint };
}

/* 频率闸门：同租户+同场次+同观众+同类型，在建议间隔内不再重复给同一句 */
const GATE_STORE = new Map();
const GATE_MAX = 2000;

function gate(scope, kind, nickname, nowMs) {
  const t = RECEPTION[kind];
  if (!t || !t.minInterval) return { ok: true, interval: 0, waitMs: 0 };
  const key = String(scope || 'local') + '|' + kind + '|' + hash(String(nickname || ''));
  const now = Number(nowMs) || Date.now();
  const prev = GATE_STORE.get(key) || 0;
  const gap = t.minInterval * 1000;
  if (prev && now - prev < gap) return { ok: false, interval: t.minInterval, waitMs: gap - (now - prev) };
  GATE_STORE.set(key, now);
  if (GATE_STORE.size > GATE_MAX) GATE_STORE.clear();
  return { ok: true, interval: t.minInterval, waitMs: 0 };
}

const receptionKinds = () => KIND_ORDER.map(k => ({
  key: k, label: RECEPTION[k].label, hint: RECEPTION[k].hint,
  minInterval: RECEPTION[k].minInterval, count: RECEPTION[k].lines.length
}));

/* ================================================================== */
/* 九、回复建议                                                        */
/* ================================================================== */

const REPLY_INTENTS = [
  { key: 'group', label: '进群询问', words: ['怎么进群', '怎么加群', '进群', '加群', '群在哪', '群里有', '粉丝群', '群公告', '进粉丝群'], build: v => `点我头像进${v.group}，群公告写了资料顺序，群文件第一份就是说明；进群不用交钱、不用报名，看完觉得不合适可以退，按自己的节奏来。` },
  { key: 'price', label: '价格询问', words: ['多少钱', '价格', '价位', '几块', '多少', '优惠', '便宜'], build: v => `价格统一说一下：${v.price || '以直播间页面显示为准'}。下单前再看一眼规格和活动，别着急。` },
  { key: 'stock', label: '库存规格', words: ['有货', '库存', '还有吗', '卖完了', '补货', '规格', '尺码'], build: () => `库存和规格以页面显示为准，我看到问题先记下来，稍后统一回复大家。` },
  { key: 'shipping', label: '发货售后', words: ['发货', '快递', '几天到', '包邮', '运费', '退货', '换货', '售后'], build: () => `发货和售后按商品页规则来，下单前可以看详情；特殊情况我会再单独说明。` },
  { key: 'usage', label: '使用效果', words: ['怎么用', '使用', '效果', '适合', '好用吗', '介绍', '卖点'], build: v => `这个问题问得好。简单说，${v.selling || v.product || '今天讲的内容'}是我重点讲的；我一会儿再展开讲一遍。` },
  { key: 'source', label: '来源资质', words: ['哪里', '厂家', '正品', '真假', '品牌'], build: () => `来源和资质以页面信息为准，我这里不夸大；你把详情点开看，有问题我再补充说明。` },
  { key: 'where', label: '购买入口', words: ['怎么买', '下单', '小黄车', '链接', '哪里买'], build: () => `购买入口在直播间页面，按页面提示操作就行；看不清的地方我可以再讲一遍。` }
];

function detectIntent(normalized) {
  const s = String(normalized || '');
  for (const it of REPLY_INTENTS) if (it.words.some(w => s.includes(w))) return it;
  return null;
}

/**
 * 回复建议（人工确认式）
 * input: { kind, question, nickname, platform, product, selling, price, group,
 *          faq:[{q,a}|{words,reply}], scope, secWords, nowMs }
 */
function suggestReply(input = {}) {
  const question = String(input.question || '').trim();
  const nickname = String(input.nickname || '').trim();
  const kind = String(input.kind || 'chat');
  const platform = PLATFORMS[input.platform] ? input.platform : 'douyin';
  const v = {
    product: String(input.product || '').trim() || '今天的内容',
    selling: String(input.selling || '').trim(),
    price: String(input.price || '').trim(),
    nickname: nickname || '朋友',
    question,
    group: String(input.group || '').trim() || '粉丝群'
  };
  const scope = String(input.scope || 'local');

  // 1) 接待类：进场 / 关注 / 点赞 / 礼物 / 评论承接
  const receptionKindsList = ['welcome', 'enter', 'follow', 'thumb', 'gift', 'reply'];
  if (receptionKindsList.indexOf(kind) >= 0 || (kind === 'chat' && !question)) {
    const rk = (kind === 'chat' || kind === 'enter') ? 'welcome' : kind;
    const r = receptionBuild(rk, { nickname, question, answer: input.answer, group: v.group });
    const g = gate(scope, rk, nickname, input.nowMs);
    const out = {
      reply: r.reply, variants: r.variants, source: 'reception', intent: rk, label: r.label,
      platform, mode: 'manual', filtered: null, interval: r.interval, hint: r.hint, gated: false, waitMs: 0, note: ''
    };
    if (!g.ok) {
      out.gated = true;
      out.waitMs = g.waitMs;
      out.note = `「${nickname || '这位朋友'}」的${r.label}刚给过建议，建议 ${r.interval} 秒内不必重复；确实要再说，换个版本别照读同一句。`;
      const alt = r.variants.find(x => x !== r.reply);
      if (alt) out.reply = alt;
    }
    return out;
  }

  // 2) FAQ 优先
  const faq = Array.isArray(input.faq) ? input.faq : [];
  const keywords = faq.map(f => ({
    words: Array.isArray(f.words) ? f.words : (f.q ? [f.q] : []),
    reply: f.a || f.reply || ''
  })).filter(x => x.words.length && x.reply);

  const filtered = filterText(question, {
    skipMeaningless: false,
    skipContact: true,
    skipNegative: true,
    skipSec: true,
    secWords: Array.isArray(input.secWords) ? input.secWords : [],
    keywords
  });

  if (filtered.handled && filtered.reply) {
    const reply = applyVars(String(filtered.reply), v, 1, scope);
    return { reply, variants: [reply], source: 'faq', intent: 'faq', platform, mode: 'manual', filtered };
  }
  if (!filtered.pass) {
    const reply = '这个问题我先确认一下，稍后统一回复大家。';
    return { reply, variants: [reply], source: 'safe', intent: 'safe', platform, mode: 'manual', filtered };
  }

  const it = detectIntent(filtered.normalized);
  const body = it ? it.build(v) : `这个问题我记下了：${question.slice(0, 24)}${question.length > 24 ? '…' : ''}。我先说个简短结论，稍后再展开。`;
  const reply = applyVars(body, v, 1, scope);
  const alt = (it && it.key === 'price')
    ? `价格以页面显示为准，活动价我再说一遍：${v.price || '请看直播间页面'}。`
    : `简单回一下：${reply}`;
  return { reply, variants: [reply, alt], source: 'local', intent: it ? it.key : 'generic', platform, mode: 'manual', filtered };
}

/* ================================================================== */
/* 十、批量与格式化输出                                                */
/* ================================================================== */

/** 批量回复建议：直播时一次粘贴多条观众问题（上限 12 条） */
function suggestBatch(items, base = {}) {
  const list = (Array.isArray(items) ? items : []).slice(0, 12);
  if (!list.length) return { total: 0, results: [], note: '没有可处理的问题' };
  const results = list.map((it, i) => {
    const o = typeof it === 'string' ? { question: it } : (it || {});
    const r = suggestReply(Object.assign({}, base, o, { scope: String(base.scope || 'local') }));
    return Object.assign({ index: i, question: o.question || '', nickname: o.nickname || '' }, r);
  });
  return { total: results.length, engine: 'local', results, note: '以上均为建议，需人工确认后使用' };
}

const LEVEL_LABEL = { empty: '空内容', selfEcho: '自己回显', meaningless: '无意义', contact: '联系方式', keyword: '关键词命中', dup: '重复刷屏', negative: '负面评论', sec: '违规内容', pass: '通过' };
const layerLabel = (l) => LEVEL_LABEL[l] || l;

module.exports = {
  PLATFORMS, SCENES, SKELETON, RISK_GROUPS, RISK_WORDS, DISCLAIMER, PREFLIGHT,
  applyVars, hash, pick,
  segment, segmentSemantic, segmentHard, rewrite, humanize, LEADS,
  buildScript, variants, scriptToText,
  auditText, riskReport,
  normalizeText, filterText, clearDup, layerLabel,
  receptionBuild, receptionKinds, gate, RECEPTION,
  suggestReply, suggestBatch, REPLY_INTENTS,
  PRIVATE_TEMPLATE
};
