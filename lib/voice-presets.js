'use strict';
/**
 * 智讯云播 · 系统预置音色目录（对标竞品「约 60 个系统音色」）
 * ------------------------------------------------------------
 * 设计原则（诚实口径）：
 * 1. 目录只描述「这个音色应该是什么样」（性别/语种/方言/风格标签），
 *    真正合成时用哪个厂商音色 ID，由 providerVoices 映射决定。
 * 2. providerVoices 只填有公开文档依据的厂商系统音色 ID：
 *    - aliyun：DashScope CosyVoice cosyvoice-v3-flash 系统音色（longxiaochun_v3 等 _v3 后缀 ID；
 *      cosyvoice-v3.5-flash 不支持系统音色，v1 无后缀 ID 与 v3 模型组合会被阿里以 418 拒绝）
 *    - openai：OpenAI TTS 官方 6 个音色（alloy/echo/fable/onyx/nova/shimmer）
 *    - volc：仅填代码既有默认 BV001_streaming，其余不编造
 * 3. 没有映射的音色一律标「待通道映射」：试听走浏览器朗读兜底并明确提示，
 *    绝不拿别的音色冒充合成结果。
 * 4. 预置音色落库为 voiceClones 记录（engine=系统内置，mode=builtin，
 *    带 presetId 稳定键），任务/向导引用方式与克隆音色完全一致。
 */

/** 语种选项集（对标对手 7 语种 + 本系统已支持的扩展语种） */
const LANGUAGES = ['中文', '英文', '法语', '德语', '日语', '韩语', '俄语', '泰语', '越南语', '马来语', '西班牙语'];

/** 方言选项集（17 种，与 H5/PC 表单同口径） */
const DIALECTS = ['普通话', '广东', '四川', '河南', '湖南', '湖北', '江西', '山东', '山西', '陕西', '甘肃', '贵州', '云南', '宁夏', '天津', '闽南', '上海'];

/** 场景标签集（P2-1：音色库按场景筛，如带货 / 温柔 / 磁性 / 热情） */
const SCENE_TAGS = ['带货', '温柔', '磁性', '热情', '甜美', '沉稳', '活泼', '清新'];

/**
 * 厂商音色 ID 白名单（P2-1 上架门：只允许有公开文档依据的 ID）。
 * aliyun：CosyVoice 系统音色以 long 开头，多语种音色以 loong 开头（如 loongkyong_v3）；openai：官方 6 个 TTS 音色；
 * volc：仅代码既有默认 BV001_streaming；custom：自建通道只要求非空，真实性由通道方负责。
 */
const PROVIDER_VOICE_ALLOWLIST = {
  aliyun: /^lo+ng[a-z0-9_]+$/,
  openai: new Set(['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer']),
  volc: new Set(['BV001_streaming']),
  custom: null,
};

/**
 * 各厂商对语种/方言的实际可用范围（给前端表单做提示，不做硬拦截：
 * 实际可用性以租户配置的模型为准，合成失败会走既有降级链）。
 */
const PROVIDER_COVERAGE = {
  aliyun: {
    label: '阿里 DashScope CosyVoice',
    languages: ['中文', '英文', '日语', '韩语', '法语', '德语', '俄语'],
    dialectNote: '中文方言靠口音指令实现（广东/四川等），效果随模型版本变化',
  },
  volc: {
    label: '火山引擎',
    languages: ['中文', '英文', '日语', '韩语'],
    dialectNote: '以普通话与粤语为主，其余方言靠音色本身口音',
  },
  openai: {
    label: 'OpenAI 兼容',
    languages: ['中文', '英文', '法语', '德语', '日语', '韩语', '俄语', '泰语', '越南语', '马来语', '西班牙语'],
    dialectNote: '方言靠语种提示与文本口语化，无专用方言音色',
  },
  custom: {
    label: '自建通道',
    languages: LANGUAGES.slice(),
    dialectNote: '以自建服务实际能力为准',
  },
};

/**
 * 预置音色目录。字段：
 * presetId 稳定键 / name 展示名 / gender / language / dialect / style 分组 /
 * tags 风格标签 / role 建议用途 / providerVoices 厂商映射（可为空 = 待通道映射）
 */
const PRESETS = [
  /* ---- 带货女声 ---- */
  { presetId: 'pv-dh-f-01', name: '带货女·温柔', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['温柔', '亲和'], role: '主播', providerVoices: { aliyun: 'longxiaochun_v3', openai: 'nova' } },
  { presetId: 'pv-dh-f-02', name: '带货女·激情', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['激情', '热情', '促单'], role: '主播', providerVoices: { aliyun: 'longanxuan_v3' } },
  { presetId: 'pv-dh-f-03', name: '带货女·磁性', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['磁性', '御姐'], role: '主播', providerVoices: { aliyun: 'longyue_v3' } },
  { presetId: 'pv-dh-f-04', name: '带货女·活泼', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['活泼', '元气'], role: '主播', providerVoices: { aliyun: 'longanqin_v3', openai: 'shimmer' } },
  { presetId: 'pv-dh-f-05', name: '带货女·知性', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['知性', '干货'], role: '主播', providerVoices: { aliyun: 'longanwen_v3', openai: 'fable' } },
  { presetId: 'pv-dh-f-06', name: '带货女·甜美', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['甜美', '少女感'], role: '主播', providerVoices: { aliyun: 'longhua_v3' } },
  { presetId: 'pv-dh-f-07', name: '带货女·可爱', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['可爱', '软萌'], role: '助播', providerVoices: { aliyun: 'longfeifei_v3' } },
  { presetId: 'pv-dh-f-08', name: '带货女·优雅', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['优雅', '高端'], role: '主播', providerVoices: { aliyun: 'longanya_v3' } },
  { presetId: 'pv-dh-f-09', name: '带货女·亲切邻家', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['亲切', '邻家'], role: '助播', providerVoices: { aliyun: 'longxing_v3' } },
  { presetId: 'pv-dh-f-10', name: '带货女·快节奏', gender: '女声', language: '中文', dialect: '普通话', style: '带货女声', tags: ['快节奏', '连珠炮'], role: '主播', providerVoices: { aliyun: 'longanhuan_v3' } },

  /* ---- 带货男声 ---- */
  { presetId: 'pv-dh-m-01', name: '带货男·沉稳', gender: '男声', language: '中文', dialect: '普通话', style: '带货男声', tags: ['沉稳', '可靠'], role: '主播', providerVoices: { aliyun: 'longshu_v3', volc: 'BV001_streaming', openai: 'onyx' } },
  { presetId: 'pv-dh-m-02', name: '带货男·磁性', gender: '男声', language: '中文', dialect: '普通话', style: '带货男声', tags: ['磁性', '低音'], role: '主播', providerVoices: { aliyun: 'longtian_v3' } },
  { presetId: 'pv-dh-m-03', name: '带货男·沙哑', gender: '男声', language: '中文', dialect: '普通话', style: '带货男声', tags: ['沙哑', '沧桑'], role: '主播', providerVoices: { aliyun: 'longsanshu_v3' } },
  { presetId: 'pv-dh-m-04', name: '带货男·激情', gender: '男声', language: '中文', dialect: '普通话', style: '带货男声', tags: ['激情', '热情', '喊麦感'], role: '主播', providerVoices: { aliyun: 'longfei_v3' } },
  { presetId: 'pv-dh-m-05', name: '带货男·幽默', gender: '男声', language: '中文', dialect: '普通话', style: '带货男声', tags: ['幽默', '接地气'], role: '助播', providerVoices: { aliyun: 'longanyang' } },
  { presetId: 'pv-dh-m-06', name: '带货男·儒雅', gender: '男声', language: '中文', dialect: '普通话', style: '带货男声', tags: ['儒雅', '书卷气'], role: '主播', providerVoices: { aliyun: 'longxiu_v3' } },

  /* ---- 普通话女声 ---- */
  { presetId: 'pv-pt-f-01', name: '普通话女·温柔', gender: '女声', language: '中文', dialect: '普通话', style: '普通话女声', tags: ['温柔', '播音'], role: '主播', providerVoices: { aliyun: 'longwan_v3' } },
  { presetId: 'pv-pt-f-02', name: '普通话女·甜美', gender: '女声', language: '中文', dialect: '普通话', style: '普通话女声', tags: ['甜美', '清新'], role: '助播', providerVoices: { aliyun: 'longyingxiao_v3', openai: 'nova' } },
  { presetId: 'pv-pt-f-03', name: '普通话女·知性', gender: '女声', language: '中文', dialect: '普通话', style: '普通话女声', tags: ['知性', '讲解'], role: '主播', providerVoices: { aliyun: 'longyingmu_v3' } },
  { presetId: 'pv-pt-f-04', name: '普通话女·清新', gender: '女声', language: '中文', dialect: '普通话', style: '普通话女声', tags: ['清新', '自然'], role: '助播', providerVoices: { aliyun: 'longyan_v3' } },
  { presetId: 'pv-pt-f-05', name: '普通话女·端庄', gender: '女声', language: '中文', dialect: '普通话', style: '普通话女声', tags: ['端庄', '政企'], role: '主播', providerVoices: { aliyun: 'longxiaoxia_v3' } },
  { presetId: 'pv-pt-f-06', name: '普通话女·活力', gender: '女声', language: '中文', dialect: '普通话', style: '普通话女声', tags: ['活力', '年轻'], role: '助播', providerVoices: { aliyun: 'longanran_v3', openai: 'shimmer' } },

  /* ---- 普通话男声 ---- */
  { presetId: 'pv-pt-m-01', name: '普通话男·沉稳', gender: '男声', language: '中文', dialect: '普通话', style: '普通话男声', tags: ['沉稳', '播音'], role: '主播', providerVoices: { aliyun: 'longanzhi_v3' } },
  { presetId: 'pv-pt-m-02', name: '普通话男·磁性', gender: '男声', language: '中文', dialect: '普通话', style: '普通话男声', tags: ['磁性', '旁白'], role: '主播', providerVoices: { aliyun: 'longnan_v3', openai: 'echo' } },
  { presetId: 'pv-pt-m-03', name: '普通话男·阳光', gender: '男声', language: '中文', dialect: '普通话', style: '普通话男声', tags: ['阳光', '少年感'], role: '助播', providerVoices: { aliyun: 'longanyang' } },
  { presetId: 'pv-pt-m-04', name: '普通话男·儒雅', gender: '男声', language: '中文', dialect: '普通话', style: '普通话男声', tags: ['儒雅', '讲解'], role: '主播', providerVoices: { aliyun: 'longcheng_v3' } },
  { presetId: 'pv-pt-m-05', name: '普通话男·低音炮', gender: '男声', language: '中文', dialect: '普通话', style: '普通话男声', tags: ['低音炮', '厚重'], role: '主播', providerVoices: { aliyun: 'longsanshu_v3', openai: 'onyx' } },

  /* ---- 方言音色 ---- */
  { presetId: 'pv-dy-gd-f', name: '粤语女·地道', gender: '女声', language: '中文', dialect: '广东', style: '方言音色', tags: ['粤语', '地道'], role: '主播', providerVoices: { aliyun: 'longjiaxin_v3' } },
  { presetId: 'pv-dy-gd-m', name: '粤语男·沉稳', gender: '男声', language: '中文', dialect: '广东', style: '方言音色', tags: ['粤语', '沉稳'], role: '主播', providerVoices: { aliyun: 'longanyue_v3' } },
  { presetId: 'pv-dy-sc-f', name: '四川女·亲切', gender: '女声', language: '中文', dialect: '四川', style: '方言音色', tags: ['川味', '亲切'], role: '主播', providerVoices: { aliyun: 'longanhuan_v3' } },
  { presetId: 'pv-dy-sc-m', name: '四川男·幽默', gender: '男声', language: '中文', dialect: '四川', style: '方言音色', tags: ['川味', '幽默'], role: '助播', providerVoices: {} },
  { presetId: 'pv-dy-hn-f', name: '河南女·爽朗', gender: '女声', language: '中文', dialect: '河南', style: '方言音色', tags: ['河南', '爽朗'], role: '主播', providerVoices: { aliyun: 'longanhuan_v3' } },
  { presetId: 'pv-dy-hu-f', name: '湖南女·热情', gender: '女声', language: '中文', dialect: '湖南', style: '方言音色', tags: ['湘味', '热情'], role: '主播', providerVoices: { aliyun: 'longanhuan_v3' } },
  { presetId: 'pv-dy-hb-m', name: '湖北男·实在', gender: '男声', language: '中文', dialect: '湖北', style: '方言音色', tags: ['湖北', '实在'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-sh-f', name: '上海女·精致', gender: '女声', language: '中文', dialect: '上海', style: '方言音色', tags: ['沪语', '精致'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-mn-f', name: '闽南女·亲和', gender: '女声', language: '中文', dialect: '闽南', style: '方言音色', tags: ['闽南', '亲和'], role: '主播', providerVoices: { aliyun: 'longanmin_v3' } },
  { presetId: 'pv-dy-sd-m', name: '山东男·豪爽', gender: '男声', language: '中文', dialect: '山东', style: '方言音色', tags: ['山东', '豪爽'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-tj-m', name: '天津男·相声感', gender: '男声', language: '中文', dialect: '天津', style: '方言音色', tags: ['天津', '相声感'], role: '助播', providerVoices: {} },
  { presetId: 'pv-dy-jx-f', name: '江西女·朴实', gender: '女声', language: '中文', dialect: '江西', style: '方言音色', tags: ['江西', '朴实'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-sx-m', name: '山西男·厚道', gender: '男声', language: '中文', dialect: '山西', style: '方言音色', tags: ['山西', '厚道'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-gs-f', name: '甘肃女·淳朴', gender: '女声', language: '中文', dialect: '甘肃', style: '方言音色', tags: ['甘肃', '淳朴'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-gz-f', name: '贵州女·热情', gender: '女声', language: '中文', dialect: '贵州', style: '方言音色', tags: ['贵州', '热情'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-yn-f', name: '云南女·清新', gender: '女声', language: '中文', dialect: '云南', style: '方言音色', tags: ['云南', '清新'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-nx-m', name: '宁夏男·稳重', gender: '男声', language: '中文', dialect: '宁夏', style: '方言音色', tags: ['宁夏', '稳重'], role: '主播', providerVoices: {} },
  { presetId: 'pv-dy-sn-m', name: '陕西男·秦腔感', gender: '男声', language: '中文', dialect: '陕西', style: '方言音色', tags: ['陕西', '秦腔感'], role: '主播', providerVoices: { aliyun: 'longshange_v3' } },

  /* ---- 多语种 ---- */
  { presetId: 'pv-ml-en-f', name: '英文女·温柔', gender: '女声', language: '英文', dialect: '普通话', style: '多语种', tags: ['English', '温柔'], role: '主播', providerVoices: { aliyun: 'loongava_v3', openai: 'nova' } },
  { presetId: 'pv-ml-en-m', name: '英文男·沉稳', gender: '男声', language: '英文', dialect: '普通话', style: '多语种', tags: ['English', '沉稳'], role: '主播', providerVoices: { aliyun: 'loongdavid_v3', openai: 'echo' } },
  { presetId: 'pv-ml-en-f2', name: '英文女·活力', gender: '女声', language: '英文', dialect: '普通话', style: '多语种', tags: ['English', '活力'], role: '助播', providerVoices: { aliyun: 'loongannie_v3', openai: 'shimmer' } },
  { presetId: 'pv-ml-ja-f', name: '日语女·甜美', gender: '女声', language: '日语', dialect: '普通话', style: '多语种', tags: ['日本語', '甜美'], role: '主播', providerVoices: { aliyun: 'loongyuuna_v3' } },
  { presetId: 'pv-ml-ja-m', name: '日语男·沉稳', gender: '男声', language: '日语', dialect: '普通话', style: '多语种', tags: ['日本語', '沉稳'], role: '主播', providerVoices: { aliyun: 'loongtomoya_v3' } },
  { presetId: 'pv-ml-ko-f', name: '韩语女·清新', gender: '女声', language: '韩语', dialect: '普通话', style: '多语种', tags: ['한국어', '清新'], role: '主播', providerVoices: { aliyun: 'loongkyong_v3' } },
  { presetId: 'pv-ml-ko-m', name: '韩语男·磁性', gender: '男声', language: '韩语', dialect: '普通话', style: '多语种', tags: ['한국어', '磁性'], role: '主播', providerVoices: { aliyun: 'loongjihun_v3' } },
  { presetId: 'pv-ml-fr-f', name: '法语女·优雅', gender: '女声', language: '法语', dialect: '普通话', style: '多语种', tags: ['Français', '优雅'], role: '主播', providerVoices: { openai: 'nova' } },
  { presetId: 'pv-ml-de-m', name: '德语男·严谨', gender: '男声', language: '德语', dialect: '普通话', style: '多语种', tags: ['Deutsch', '严谨'], role: '主播', providerVoices: { openai: 'echo' } },
  { presetId: 'pv-ml-ru-f', name: '俄语女·沉稳', gender: '女声', language: '俄语', dialect: '普通话', style: '多语种', tags: ['Русский', '沉稳'], role: '主播', providerVoices: { openai: 'nova' } },
  { presetId: 'pv-ml-th-f', name: '泰语女·亲和', gender: '女声', language: '泰语', dialect: '普通话', style: '多语种', tags: ['ภาษาไทย', '亲和'], role: '主播', providerVoices: { openai: 'shimmer' } },
  { presetId: 'pv-ml-vi-f', name: '越南语女·清新', gender: '女声', language: '越南语', dialect: '普通话', style: '多语种', tags: ['Tiếng Việt', '清新'], role: '主播', providerVoices: { openai: 'nova' } },
  { presetId: 'pv-ml-ms-f', name: '马来语女·温柔', gender: '女声', language: '马来语', dialect: '普通话', style: '多语种', tags: ['Bahasa Melayu', '温柔'], role: '主播', providerVoices: { openai: 'nova' } },
  { presetId: 'pv-ml-es-f', name: '西班牙语女·热情', gender: '女声', language: '西班牙语', dialect: '普通话', style: '多语种', tags: ['Español', '热情'], role: '主播', providerVoices: { openai: 'shimmer' } },

  /* ---- 特色 ---- */
  { presetId: 'pv-sp-kid-f', name: '童声女·天真', gender: '女声', language: '中文', dialect: '普通话', style: '特色音色', tags: ['童声', '天真'], role: '助播', providerVoices: { aliyun: 'longhuhu_v3' } },
  { presetId: 'pv-sp-kid-m', name: '童声男·活泼', gender: '男声', language: '中文', dialect: '普通话', style: '特色音色', tags: ['童声', '活泼'], role: '助播', providerVoices: { aliyun: 'longniuniu_v3' } },
  { presetId: 'pv-sp-story-m', name: '评书男·江湖气', gender: '男声', language: '中文', dialect: '普通话', style: '特色音色', tags: ['评书', '江湖气'], role: '主播', providerVoices: { aliyun: 'longxiu_v3' } },
];

const PRESET_BY_ID = new Map(PRESETS.map((p) => [p.presetId, p]));

/**
 * 旧版（cosyvoice-v1 时代）无后缀系统音色 ID → cosyvoice-v3-flash 官方 ID。
 * 存量租户库里预置音色的 providerVoices、以及平台池里填的默认兜底音色可能还是旧 ID，
 * 与 v3 模型组合会被阿里以 418 拒绝；解析时归一到 v3 ID，不要求用户逐个改库。
 * longjing / longyiyun 在官方 v3-flash 列表无对应项，分别换龙安温（优雅知性女）/
 * 龙修（博才说书男），与 PRESETS 目录口径一致。
 */
const LEGACY_ALIYUN_VOICE_MAP = {
  longxiaochun: 'longxiaochun_v3',
  longxiaoxia: 'longxiaoxia_v3',
  longyue: 'longyue_v3',
  longmiao: 'longmiao_v3',
  longjing: 'longanwen_v3',
  longling: 'longling_v3',
  longshu: 'longshu_v3',
  longyichen: 'longyichen_v3',
  longhan: 'longhan_v3',
  longjielidou: 'longjielidou_v3',
  longyiyun: 'longxiu_v3',
};

/** 旧无后缀 ID 归一到 v3 ID；其余（已是 _v3、复刻 voice_id、longanyang 等）原样返回 */
function normalizeAliyunVoiceId(id) {
  const v = String(id || '').trim();
  return LEGACY_ALIYUN_VOICE_MAP[v] || v;
}

/** 某预置音色在指定厂商下是否有映射（决定能否真实合成/试听） */
function mappedVoiceId(presetOrRecord, provider) {
  const pv = (presetOrRecord && presetOrRecord.providerVoices) || {};
  const p = String(provider || '').toLowerCase();
  const id = String(pv[p] || '');
  return p === 'aliyun' ? normalizeAliyunVoiceId(id) : id;
}

/** 该记录是否已映射到任一厂商 */
function isMapped(presetOrRecord) {
  const pv = (presetOrRecord && presetOrRecord.providerVoices) || {};
  return Object.keys(pv).some((k) => String(pv[k] || '').trim());
}

/**
 * 新增音色上架前校验（P2-1：合规与试听门）。
 * - 结构：presetId 为 pv- 开头的稳定键、展示名非空、语种/方言在目录内、至少 1 个场景标签
 * - 映射：providerVoices 只允许白名单内的厂商音色 ID，不编造不存在的音色
 * - 试听：已映射 → 走厂商合成试听；未映射 → 明确走浏览器朗读兜底（H5 对未映射音色
 *   标注“暂不可试听”，不拿别的音色冒充合成结果）
 * @returns {{ok:boolean, errors:string[], preview:'provider'|'speech-fallback'}}
 */
function validatePreset(preset) {
  const errors = [];
  const p = preset || {};
  if (!/^pv-[a-z0-9]+(-[a-z0-9]+)*$/.test(String(p.presetId || ''))) errors.push('presetId 须为 pv- 开头的稳定键');
  if (!String(p.name || '').trim()) errors.push('缺少展示名');
  if (!LANGUAGES.includes(p.language)) errors.push('语种不在目录内：' + String(p.language || ''));
  if (!DIALECTS.includes(p.dialect)) errors.push('方言不在目录内：' + String(p.dialect || ''));
  if (!Array.isArray(p.tags) || !p.tags.some((t) => String(t || '').trim())) errors.push('至少需要 1 个场景标签');
  const pv = p.providerVoices || {};
  for (const [provider, id] of Object.entries(pv)) {
    const rule = PROVIDER_VOICE_ALLOWLIST[provider];
    if (rule === undefined) { errors.push('未知厂商映射：' + provider); continue; }
    if (rule === null) {
      if (!String(id || '').trim()) errors.push(provider + ' 映射为空');
      continue;
    }
    const ok = rule instanceof RegExp ? rule.test(String(id)) : rule.has(String(id));
    if (!ok) errors.push(provider + ' 映射不是有据可查的厂商音色 ID：' + String(id));
  }
  return { ok: errors.length === 0, errors, preview: isMapped(p) ? 'provider' : 'speech-fallback' };
}

/** 通过上架门校验的预置音色（存量全部通过，门不误伤存量；新增走 registerPreset） */
function listablePresets() {
  return PRESETS.filter((p) => validatePreset(p).ok);
}

/**
 * 新增音色上架（P2-1：先过合规与试听校验再上架）。
 * 调用方须随附合规与试听承诺：rightsConfirmed（本人声音或已获书面授权、非公众人物/
 * 无版权音色）、previewChecked（已试听确认）、reviewer（负责人）。缺一不可，缺失即抛错。
 * @returns {object} 上架后的预置音色
 */
function registerPreset(candidate, attestation) {
  const a = attestation || {};
  const reasons = [];
  if (a.rightsConfirmed !== true) reasons.push('合规未确认：须确认是本人声音或已获书面授权，且非公众人物/无版权音色');
  if (a.previewChecked !== true) reasons.push('试听未确认：须先试听确认再上架');
  if (!String(a.reviewer || '').trim()) reasons.push('缺少负责人（reviewer）');
  const checked = validatePreset(candidate);
  if (!checked.ok) reasons.push(...checked.errors);
  if (candidate && PRESET_BY_ID.has(candidate.presetId)) reasons.push('presetId 重复，已存在：' + candidate.presetId);
  if (reasons.length) throw new Error('音色上架被拒：' + reasons.join('；'));
  const preset = {
    presetId: candidate.presetId,
    name: String(candidate.name).trim(),
    gender: candidate.gender || '女声',
    language: candidate.language,
    dialect: candidate.dialect,
    style: candidate.style || '',
    tags: [...new Set((candidate.tags || []).map((t) => String(t).trim()).filter(Boolean))],
    role: candidate.role || '主播',
    providerVoices: Object.assign({}, candidate.providerVoices || {}),
  };
  PRESETS.push(preset);
  PRESET_BY_ID.set(preset.presetId, preset);
  return preset;
}

/** 目录条目 → voiceClones 落库记录 */
function toRecord(preset, uidFn, nowFn) {
  return {
    id: uidFn(),
    presetId: preset.presetId,
    name: preset.name,
    role: preset.role || '主播',
    gender: preset.gender || '女声',
    language: preset.language || '中文',
    dialect: preset.dialect || '普通话',
    style: preset.style || '',
    tags: Array.isArray(preset.tags) ? preset.tags.slice() : [],
    engine: '系统内置',
    scope: '公开',
    duration: '系统内置',
    sampleFile: '',
    sampleSeconds: 0,
    provider: '',
    providerVoiceId: '',
    providerVoices: Object.assign({}, preset.providerVoices || {}),
    requestId: '',
    mode: 'builtin',
    status: '训练完成',
    statusMessage: isMapped(preset) ? '系统预置音色（已映射厂商音色）' : '系统预置音色',
    failReason: '',
    trainCount: 0,
    samples: [],
    createdAt: nowFn(),
    trainedAt: '',
  };
}

/**
 * 把缺失的预置音色补进某租户的 voiceClones 列表（按 presetId 去重，幂等）。
 * @returns {number} 新增条数
 */
function ensurePresets(list, uidFn, nowFn) {
  if (!Array.isArray(list)) return 0;
  const have = new Set(list.map((v) => v && v.presetId).filter(Boolean));
  let added = 0;
  for (const p of listablePresets()) {
    if (have.has(p.presetId)) continue;
    list.push(toRecord(p, uidFn, nowFn));
    added++;
  }
  // 存量预置记录按 presetId 同步目录最新映射（性别/风格错位修正、补齐映射、
  // 旧无后缀 ID 归一都靠这一步落到老租户；克隆音色无 presetId，不受影响）。
  // 返回值含刷新条数，调用方据此落库。二次调用无变化返回 0，保持幂等。
  for (const v of list) {
    if (!v || !v.presetId) continue;
    const preset = PRESET_BY_ID.get(v.presetId);
    if (!preset) continue;
    const want = Object.assign({}, preset.providerVoices || {});
    const cur = v.providerVoices || {};
    const same = Object.keys(want).length === Object.keys(cur).length
      && Object.keys(want).every((k) => String(cur[k] || '') === String(want[k] || ''));
    if (!same) {
      v.providerVoices = want;
      v.statusMessage = isMapped(preset) ? '系统预置音色（已映射厂商音色）' : '系统预置音色';
      added++;
    }
  }
  return added;
}

/** 音色筛选（前端同口径的纯函数，便于测试）：source ∈ all|builtin|clone */
function filterVoices(list, filter = {}) {
  const f = filter || {};
  return (Array.isArray(list) ? list : []).filter((v) => {
    if (!v) return false;
    if (f.language && f.language !== '全部' && (v.language || '中文') !== f.language) return false;
    if (f.dialect && f.dialect !== '全部' && (v.dialect || '普通话') !== f.dialect) return false;
    if (f.style && f.style !== '全部' && (v.style || '') !== f.style) return false;
    if (f.tag && f.tag !== '全部') {
      const tags = Array.isArray(v.tags) ? v.tags : [];
      if (!tags.includes(f.tag) && !String(v.style || '').includes(f.tag)) return false;
    }
    if (f.gender && f.gender !== '全部' && (v.gender || '') !== f.gender) return false;
    if (f.source === 'builtin' && v.engine !== '系统内置') return false;
    if (f.source === 'clone' && v.engine === '系统内置') return false;
    if (f.keyword) {
      const kw = String(f.keyword).toLowerCase();
      const hay = [v.name, v.style, v.dialect, v.language, ...(Array.isArray(v.tags) ? v.tags : [])].join(' ').toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  });
}

module.exports = {
  LANGUAGES,
  DIALECTS,
  PROVIDER_COVERAGE,
  SCENE_TAGS,
  PROVIDER_VOICE_ALLOWLIST,
  PRESETS,
  PRESET_BY_ID,
  mappedVoiceId,
  LEGACY_ALIYUN_VOICE_MAP,
  normalizeAliyunVoiceId,
  isMapped,
  validatePreset,
  listablePresets,
  registerPreset,
  toRecord,
  ensurePresets,
  filterVoices,
};
