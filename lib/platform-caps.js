'use strict';
/**
 * 平台能力兜底。
 *
 * 每个直播平台的开放能力不同，配置里"能打开"不等于"平台允许"：
 *   · 拼多多没有公屏文字位，自动发言和文字回复发出去就是违规；
 *   · 抖音普通直播、视频号没有商品弹窗；
 *   · 互动采集（进场/点赞/礼物事件流）目前只有抖音系能做；
 *   · 其余平台走通用能力。
 *
 * 这一层的作用：**保存配置时按平台能力强制关掉不支持项，并把"改了哪些"回报给前端**，
 * 而不是让运营在界面上打开一个永远不生效的开关（这是最容易变成投诉的那种"假开关"）。
 *
 * 与「配置合并」的分工：
 *   record-merge 保证不该丢的字段不丢；platform-caps 保证不该开的开关不开。
 *   两者都在写入路径上，顺序是：先合并 → 再按平台能力收敛。
 */

/** 能力开关的字段名 → 中文名，用于回报文案。 */
const CAP_LABELS = {
  textReplyEnabled: '公屏文字回复',
  voiceReplyEnabled: '语音回复',
  autoChatEnabled: '自动发言',
  productPopupEnabled: '商品自动弹窗',
  interactionEnabled: '互动采集',
  welcomeEnabled: '进场欢迎',
};

const ALL_ON = {
  textReplyEnabled: true,
  voiceReplyEnabled: true,
  autoChatEnabled: true,
  productPopupEnabled: true,
  interactionEnabled: true,
  welcomeEnabled: true,
};

const PLATFORMS = [
  { id: 'douyin', name: '抖音普通直播', alias: ['抖音', 'douyin'], caps: { productPopupEnabled: false } },
  { id: 'douyin_ecommerce', name: '抖音电商', alias: ['抖音电商'], caps: {} },
  { id: 'douyin_group', name: '抖音团购', alias: ['抖音团购'], caps: {} },
  { id: 'wechat_channels', name: '视频号', alias: ['视频号', '微信视频号'], caps: { productPopupEnabled: false, interactionEnabled: false } },
  { id: 'taobao', name: '淘宝直播', alias: ['淘宝'], caps: { interactionEnabled: false } },
  { id: 'pinduoduo', name: '拼多多达人', alias: ['拼多多'], caps: { textReplyEnabled: false, autoChatEnabled: false, interactionEnabled: false } },
  { id: 'pinduoduo_merchant', name: '拼多多商家', alias: ['拼多多商家'], caps: { textReplyEnabled: false, autoChatEnabled: false, interactionEnabled: false } },
  { id: 'jd', name: '京东直播', alias: ['京东'], caps: { interactionEnabled: false } },
  { id: 'xiaohongshu', name: '小红书', alias: ['小红书', '红书'], caps: { interactionEnabled: false } },
  { id: 'kuaishou', name: '快手普通直播', alias: ['快手'], caps: { productPopupEnabled: false, interactionEnabled: false } },
  { id: 'kuaishou_shop', name: '快手小店', alias: ['快手小店'], caps: { interactionEnabled: false } },
  { id: 'kuaishou_group', name: '快手团购', alias: ['快手团购'], caps: { interactionEnabled: false } },
  { id: 'bilibili', name: 'B站直播', alias: ['B站', 'bilibili'], caps: { productPopupEnabled: false, interactionEnabled: false } },
];

const BY_ID = new Map(PLATFORMS.map((p) => [p.id, p]));
const BY_ALIAS = new Map();
for (const p of PLATFORMS) {
  BY_ALIAS.set(p.id, p.id);
  BY_ALIAS.set(p.name, p.id);
  for (const a of p.alias) BY_ALIAS.set(a, p.id);
  BY_ALIAS.set(p.name.toLowerCase(), p.id);
}

/** 任意写法（id / 中文名 / 别名）→ 平台 id；认不出返回 null。 */
function resolvePlatform(input) {
  const raw = String(input == null ? '' : input).trim();
  if (!raw) return null;
  return BY_ALIAS.get(raw) || BY_ALIAS.get(raw.toLowerCase()) || (BY_ID.has(raw) ? raw : null);
}

function platformName(id) {
  const p = BY_ID.get(String(id || ''));
  return p ? p.name : '';
}

/** 该平台的能力表（未声明的按支持处理）。 */
function capsOf(platformId) {
  const p = BY_ID.get(String(platformId || ''));
  return Object.assign({}, ALL_ON, p ? p.caps : {});
}

/** 该平台的默认配置（新建时用）。 */
function defaultsFor(platformId) {
  const caps = capsOf(platformId);
  return {
    textReplyEnabled: caps.textReplyEnabled,
    voiceReplyEnabled: caps.voiceReplyEnabled,
    autoChatEnabled: caps.autoChatEnabled,
    productPopupEnabled: caps.productPopupEnabled,
    interactionEnabled: caps.interactionEnabled,
    welcomeEnabled: caps.welcomeEnabled,
    language: '中文',
    simulation: '标准',
    note: null,
  };
}

/**
 * 按平台能力收敛配置。
 * @returns {{config:object, enforced:Array<{key,label,from,to,reason}>}}
 */
function applyCaps(config, platformId) {
  const caps = capsOf(platformId);
  const name = platformName(platformId) || String(platformId || '未知平台');
  const out = Object.assign({}, config || {});
  const enforced = [];

  for (const key of Object.keys(CAP_LABELS)) {
    if (caps[key] === false && out[key] !== false && out[key] !== undefined && out[key] !== null) {
      // 只在用户显式想打开时才回报；本来就是 false 的不用提示
      if (out[key] === true || out[key] === 'true' || out[key] === 1 || out[key] === '1') {
        enforced.push({ key, label: CAP_LABELS[key], from: out[key], to: false, reason: `${name}不支持${CAP_LABELS[key]}` });
      }
      out[key] = false;
    }
    if (caps[key] === false) out[key] = false;
  }
  return { config: out, enforced };
}

/**
 * 行为迁移标记（对应参考系统 interactionDualResponseMigrated 的教训）。
 *
 * 参考系统踩过的坑：读取方约定「配置里没有标记 → 无视库里的值、一律按 true 读」，
 * 而网页端保存时从来不写这个标记，于是运营关掉的开关到手机端又被强行打开，
 * 手机端下一次自动保存还把 true 写回云端，形成"改了没生效 / 被自动调回去"。
 *
 * 我们这里的等价场景：老配置 / 导入配置里没有 configVersion，能力开关的语义
 * 和当前版本不一致。做法两条一起上，缺一不可：
 *   ① 读：没有标记的老配置，能力相关开关一律按能力表解释（显示的 == 生效的）；
 *   ② 写：每次保存恒写 configVersion，让之后的保存都尊重用户意图。
 */
const CONFIG_VERSION = 1;

/** 读取一份平台配置：老配置按迁移口径解释，新配置尊重存的值。 */
function readLiveConfig(raw, platformId) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const migrated = src.configVersion === CONFIG_VERSION;
  const out = Object.assign(defaultsFor(platformId), src);
  if (!migrated) {
    const c = capsOf(platformId);
    for (const key of Object.keys(CAP_LABELS)) {
      if (c[key] === false) out[key] = false;
    }
  }
  return applyCaps(out, platformId).config;
}

/** 保存前打标记：能力已收敛 + 版本已迁移。 */
function stampLiveConfig(config, platformId) {
  return Object.assign({}, applyCaps(config, platformId).config, {
    configVersion: CONFIG_VERSION,
    capabilitiesApplied: true,
  });
}

/**
 * 导流表述分平台风险口径表（可维护配置：平台规则变了只改这里）。
 * 口径依据平台公开规则与 2026-12-04 私域打法稿适配检查报告第三节：
 *   高   = 可能触发限流/警告/违规判定
 *   中高 = 有判定风险或需前提条件
 *   中   = 表述需收紧、降频
 * 只做风险提示，不自动改文。
 */
const DIVERSION_RISK = {
  douyin: { level: '高', note: '抖音对站外导流（加微信、进站外群、人拉人进群）判定严；站内粉丝群引导相对安全，但高频「进群免费领」仍可能被判营销导流，建议降频并优先站内粉丝群。' },
  douyin_ecommerce: { level: '高', note: '抖音电商同样严查站外导流；进群/加微信类引导建议降频，优先站内粉丝群，站外群只在群内说明。' },
  douyin_group: { level: '高', note: '抖音团购同样严查站外导流；进群/加微信类引导建议降频，优先站内粉丝群，站外群只在群内说明。' },
  wechat_channels: { level: '中高', note: '视频号在微信生态内引导进微信群相对宽容，但点名第三方社群工具并引导迁移仍有风险；「免费领取」类诱导表述敏感，建议弱化。' },
  kuaishou: { level: '中', note: '快手对站外导流有管控但口径相对宽松；高频进群/免费领取仍建议降频，避免被判营销刷屏。' },
  kuaishou_shop: { level: '中', note: '快手小店对站外导流有管控；高频进群/免费领取建议降频，避免被判营销刷屏。' },
  kuaishou_group: { level: '中', note: '快手团购对站外导流有管控；高频进群/免费领取建议降频，避免被判营销刷屏。' },
  xiaohongshu: { level: '中高', note: '小红书对站外导流、私信引流管控严；进群/加微信/免费领取类表述建议明显降频或改站内互动。' },
  taobao: { level: '中', note: '淘宝直播对站外导流有管控；进群/加微信类表述建议降频，优先站内粉丝群。' },
  jd: { level: '中', note: '京东直播对站外导流有管控；进群/加微信类表述建议降频，优先站内粉丝群。' },
  pinduoduo: { level: '中', note: '拼多多对站外导流有管控，且无公屏文字位；导流表述建议降频并优先站内。' },
  pinduoduo_merchant: { level: '中', note: '拼多多对站外导流有管控，且无公屏文字位；导流表述建议降频并优先站内。' },
  bilibili: { level: '中', note: 'B站对站外导流有管控；进群/加微信类表述建议降频，优先站内粉丝群。' },
};

/** 导流风险默认口径（未识别平台时用）。 */
const DIVERSION_RISK_DEFAULT = { level: '中', note: '未识别平台，按中风险提示：导流表述建议降频，优先平台站内粉丝群，站外群只在群内说明。' };

/** 某平台的导流表述风险口径（任意写法 id/中文名/别名均可）。 */
function diversionRiskOf(platformId) {
  const id = resolvePlatform(platformId) || String(platformId || '');
  const r = DIVERSION_RISK[id] || DIVERSION_RISK_DEFAULT;
  return { id: id || '', name: platformName(id) || String(platformId || '未知平台'), level: r.level, note: r.note };
}

/** 给前端用的平台清单（含能力表与能力中文名）。 */
function listPlatforms() {
  return PLATFORMS.map((p) => ({
    id: p.id,
    name: p.name,
    caps: capsOf(p.id),
    disabled: Object.keys(capsOf(p.id)).filter((k) => capsOf(p.id)[k] === false).map((k) => ({ key: k, label: CAP_LABELS[k] })),
  }));
}

/**
 * 把「平台 id → 配置」的整张表按能力表收敛一遍。
 * 用于 settings 整包写入（saveSettings / 导入配置）后兜底，
 * 保证不管从哪条路径写进来，库里都不会留下"打开了平台不支持项"的配置。
 */
function normalizeAll(map) {
  const out = {};
  const enforced = [];
  for (const [key, cfg] of Object.entries(map || {})) {
    const id = resolvePlatform(key) || String(key);
    const r = applyCaps(cfg || {}, id);
    out[id] = Object.assign({}, r.config, { configVersion: CONFIG_VERSION, capabilitiesApplied: true });
    if (r.enforced.length) enforced.push({ platform: id, name: platformName(id) || id, items: r.enforced });
  }
  return { configs: out, enforced };
}

module.exports = { PLATFORMS, CAP_LABELS, CONFIG_VERSION, DIVERSION_RISK, DIVERSION_RISK_DEFAULT, resolvePlatform, platformName, capsOf, defaultsFor, applyCaps, readLiveConfig, stampLiveConfig, listPlatforms, normalizeAll, diversionRiskOf };
