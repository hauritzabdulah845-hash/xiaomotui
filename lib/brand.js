'use strict';
/**
 * 智讯云播 · 轻量级白标 OEM（brands）配置层 & 新用户试用配额
 * ─────────────────────────────────────────────────────────────
 * 对齐同行 OEM 多品牌 SaaS 能力，零第三方依赖：
 *   1. 支持按域名（Host）、URL 参数（?brand=code）或租户绑定（tenant.brandId）解析品牌；
 *   2. 每个 OEM 品牌可独立配置名称、副标题、主色调、客服联系方式、APP 下载链接；
 *   3. 支持每个品牌独立定义「新用户注册试用配额（天数 + 直播时长 + TTS字数 + 算力）」与「商业充值套餐」。
 */

const crypto = require('crypto');

/* 售卖定价（老板确认口径)：租金不含直播时长（月 ¥150 / 季 ¥450 / 年 ¥1800，2027-01-01 确认），
 * 与时长分开收；直播时长统一 ¥3/小时另购，字数随时长（12240 字/小时）。
 * 时长档 priceYuan 必须 = liveHours × 3，ttsChars 必须 ≥ liveHours × 12240 字/小时
 * （lib/pricing.charsPerHour 的自洽下限），否则客户按宣称时长播满会先撞字数上限。
 * 租金档（月/季/年）liveHours/ttsChars 均为 0，只买使用期 + 赠算力；体验补充包是纯时长档。
 * 算力赠送量：2027-01-01 老板确认月租随赠 200（原 800 够攒下 500 算力的永久直播位），
 * 其余三档沿用原档位（200/200/2500/10000）。
 * 旧档位（19.9/20h、99/120h、269/400h、899/2000h）已废止，仅在下方 LEGACY 列表保留
 * 用于识别并迁移存量默认品牌记录（见 effectivePackages）。 */
const DEFAULT_PACKAGES = [
  {
    id: 'pkg_trial_plus',
    name: '体验补充包',
    priceYuan: 60,
    liveHours: 20,
    ttsChars: 244800,
    compute: 200,
    days: 30,
    plan: '标准',
    tag: '入门推荐',
    desc: '20 小时直播时长（¥3/小时）+ 24.48 万合成字符 + 200 算力，适合单人尝鲜测试',
  },
  {
    id: 'pkg_month_std',
    name: '月租包',
    priceYuan: 150,
    liveHours: 0,
    ttsChars: 0,
    compute: 200,
    days: 30,
    plan: '标准',
    tag: '月租',
    desc: '月租 ¥150/30 天，不含直播时长；时长另购 ¥3/小时（每时含 12240 合成字），随月租赠 200 算力',
  },
  {
    id: 'pkg_quarter_pro',
    name: '季度租金包',
    priceYuan: 450,
    liveHours: 0,
    ttsChars: 0,
    compute: 2500,
    days: 90,
    plan: '专业',
    tag: '季租',
    desc: '季租 ¥450/90 天，不含直播时长；时长另购 ¥3/小时（每时含 12240 合成字），随季租赠 2500 算力',
  },
  {
    id: 'pkg_year_oem',
    name: '年度租金包',
    priceYuan: 1800,
    liveHours: 0,
    ttsChars: 0,
    compute: 10000,
    days: 365,
    plan: '专业',
    tag: '年租',
    desc: '年租 ¥1800/365 天，不含直播时长；时长另购 ¥3/小时（每时含 12240 合成字），随年租赠 10000 算力',
  },
];

/* 废止的旧默认套餐（仅用于迁移识别）：默认品牌存量记录里若还是这四档未改动过，
 * 自动迁到新定价；OEM/默认品牌自己改过价格或时长的，一律保留原样不覆盖。 */
const LEGACY_DEFAULT_PACKAGES = [
  { id: 'pkg_trial_plus', priceYuan: 19.9, liveHours: 20 },
  { id: 'pkg_month_std', priceYuan: 99, liveHours: 120 },
  { id: 'pkg_quarter_pro', priceYuan: 269, liveHours: 400 },
  { id: 'pkg_year_oem', priceYuan: 899, liveHours: 2000 },
];

/* 2026-12-31 那版默认四档（月度包赠 800 算力）：2027-01-01 月度包改赠 200 后，
 * 默认品牌存量若还是这四档未改动过（含字数/算力/天数全对上），同样自动迁到新默认；
 * 任何一档被人工改过就不覆盖。 */
const PREVIOUS_DEFAULT_PACKAGES = [
  { id: 'pkg_trial_plus', priceYuan: 60, liveHours: 20, ttsChars: 244800, compute: 200, days: 30 },
  { id: 'pkg_month_std', priceYuan: 150, liveHours: 50, ttsChars: 612000, compute: 800, days: 30 },
  { id: 'pkg_quarter_pro', priceYuan: 450, liveHours: 150, ttsChars: 1836000, compute: 2500, days: 90 },
  { id: 'pkg_year_oem', priceYuan: 1800, liveHours: 600, ttsChars: 7344000, compute: 10000, days: 365 },
];

/* 2027-01-01 上午那版默认四档（月度包 ¥150 含 50 小时、赠 200 算力）：老板同日确认
 * 月租不含时长后，默认品牌存量若还是这四档未改动过，同样自动迁到新默认。 */
const PREVIOUS2_DEFAULT_PACKAGES = [
  { id: 'pkg_trial_plus', priceYuan: 60, liveHours: 20, ttsChars: 244800, compute: 200, days: 30 },
  { id: 'pkg_month_std', priceYuan: 150, liveHours: 50, ttsChars: 612000, compute: 200, days: 30 },
  { id: 'pkg_quarter_pro', priceYuan: 450, liveHours: 150, ttsChars: 1836000, compute: 2500, days: 90 },
  { id: 'pkg_year_oem', priceYuan: 1800, liveHours: 600, ttsChars: 7344000, compute: 10000, days: 365 },
];

/* 2027-01-01 中午那版默认四档（月租已不含时长，季度 ¥450 含 150 小时、年度 ¥1800 含 600 小时）：
 * 老板同日确认租金一律不含时长后，默认品牌存量若还是这四档未改动过，自动迁到新默认。 */
const PREVIOUS3_DEFAULT_PACKAGES = [
  { id: 'pkg_trial_plus', priceYuan: 60, liveHours: 20, ttsChars: 244800, compute: 200, days: 30 },
  { id: 'pkg_month_std', priceYuan: 150, liveHours: 0, ttsChars: 0, compute: 200, days: 30 },
  { id: 'pkg_quarter_pro', priceYuan: 450, liveHours: 150, ttsChars: 1836000, compute: 2500, days: 90 },
  { id: 'pkg_year_oem', priceYuan: 1800, liveHours: 600, ttsChars: 7344000, compute: 10000, days: 365 },
];

function matchesPackageSet(list, set) {
  return Array.isArray(list) && list.length === set.length
    && list.every((p, i) => p && p.id === set[i].id
      && Number(p.priceYuan) === set[i].priceYuan
      && Number(p.liveHours) === set[i].liveHours
      && (set[i].ttsChars === undefined || Number(p.ttsChars) === set[i].ttsChars)
      && (set[i].compute === undefined || Number(p.compute) === set[i].compute)
      && (set[i].days === undefined || Number(p.days) === set[i].days));
}

function isOldDefaultPackages(list) {
  return matchesPackageSet(list, LEGACY_DEFAULT_PACKAGES)
    || matchesPackageSet(list, PREVIOUS_DEFAULT_PACKAGES)
    || matchesPackageSet(list, PREVIOUS2_DEFAULT_PACKAGES)
    || matchesPackageSet(list, PREVIOUS3_DEFAULT_PACKAGES);
}

/** 品牌实际生效的套餐：无套餐用新默认；默认品牌存量还是旧四档未改动时迁到新定价（返回副本）。 */
function effectivePackages(brand) {
  const b = brand || {};
  const list = Array.isArray(b.packages) && b.packages.length ? b.packages : DEFAULT_PACKAGES;
  const isDefault = (!b.id && !b.code) || b.id === 'brand_default' || b.code === 'default';
  if (isDefault && isOldDefaultPackages(list)) return DEFAULT_PACKAGES.map((p) => Object.assign({}, p));
  return list.map((p) => Object.assign({}, p));
}

const DEFAULT_TRIAL = {
  // 与对外口径保持一致：README / lib/pricing.js PLANS 试用版 / docs/报价与套餐设计.md
  // 均为「14 天 + 2 小时 + 3 万字 + 50 算力 + 100 点数 + 1 个试用直播位」，改这里必须同步改那三处。
  // 试用只够完整播一场 + 克隆 1 个音色（50 算力正好买 1 个音色槽位），别再放大，成本扛不住。
  days: 14,
  liveHours: 2,
  ttsChars: 30000,
  compute: 50,
  points: 100,
};

const FAKE_SUPPORT_CONTACT = '400-888-1234';
/* 平台默认客服（用户确认）：存量为空或历史假号时生效；已填真实配置不覆盖。 */
const DEFAULT_SUPPORT_CONTACT = '微信 LKYSYS001 · 电话 18874413798';
function cleanSupportContact(v) {
  const s = String(v || '').trim().slice(0, 80);
  return (!s || s === FAKE_SUPPORT_CONTACT) ? DEFAULT_SUPPORT_CONTACT : s;
}
/* 平台默认客户专员微信二维码（public/img/support-qr.png，用户上传的微信扫码图）：
 * 品牌未填合法二维码、或填了非法协议时一律落此图，保证客户专员页始终能扫到专员微信；
 * OEM 品牌填自己的合法图片 URL（https 或站内 / 路径）即可覆盖默认图。 */
const DEFAULT_SUPPORT_QR_URL = '/img/support-qr.png';
function cleanSupportQrUrl(v) {
  return safeUrl(v) || DEFAULT_SUPPORT_QR_URL;
}

function defaultBrand() {
  return {
    id: 'brand_default',
    code: 'default',
    name: '智讯云播',
    slogan: 'AI 直播语音中控 · 全天候合规带货引擎',
    domain: '',
    primaryColor: '#2f6bff',
    logoText: '智',
    logoUrl: '/img/logo.png',
    heroImageUrl: '',
    supportContact: DEFAULT_SUPPORT_CONTACT, // 默认客服；后台填了真实配置则以配置为准
    supportQrUrl: DEFAULT_SUPPORT_QR_URL, // 默认客户专员微信二维码；后台填了真实二维码则以配置为准
    icpNote: '',
    status: '启用',
    downloadLinks: {
      androidApkUrl: '',
      iosTestflightUrl: '',
      windowsClientUrl: '',
      vbCableUrl: 'https://vb-audio.com/Cable/',
    },
    trial: Object.assign({}, DEFAULT_TRIAL),
    packages: DEFAULT_PACKAGES.map((p) => Object.assign({}, p)),
    createdAt: '',
    updatedAt: '',
  };
}

function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safeColor(v, fallback) {
  const s = String(v || '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : fallback;
}

function safeUrl(v) {
  const s = String(v || '').trim().slice(0, 500);
  if (!s) return '';
  if (/^https?:\/\//i.test(s) || s.startsWith('/')) return s;
  return '';
}

function normalizePackages(raw, fallback) {
  if (!Array.isArray(raw) || !raw.length) {
    return (fallback || DEFAULT_PACKAGES).map((p) => Object.assign({}, p));
  }
  const out = [];
  for (let i = 0; i < raw.length && out.length < 20; i++) {
    const p = raw[i];
    if (!p || typeof p !== 'object') continue;
    const name = String(p.name || '').trim().slice(0, 40);
    if (!name) continue;
    const priceYuan = Math.round(clampNum(p.priceYuan, 0.01, 999999, 99) * 100) / 100;
    out.push({
      id: String(p.id || ('pkg_' + (i + 1))).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || ('pkg_' + (i + 1)),
      name,
      priceYuan,
      liveHours: Math.round(clampNum(p.liveHours, 0, 100000, 10) * 10) / 10,
      ttsChars: Math.round(clampNum(p.ttsChars, 0, 100000000, 0)),
      compute: Math.round(clampNum(p.compute, 0, 1000000, 0)),
      days: Math.round(clampNum(p.days, 0, 3650, 30)),
      plan: ['标准', '专业', '企业'].includes(p.plan) ? p.plan : '标准',
      tag: String(p.tag || '').trim().slice(0, 20),
      desc: String(p.desc || '').trim().slice(0, 140),
    });
  }
  return out.length ? out : DEFAULT_PACKAGES.map((p) => Object.assign({}, p));
}

function normalizeBrand(input, existing) {
  const base = existing ? Object.assign({}, defaultBrand(), existing) : defaultBrand();
  const a = input || {};
  const now = new Date().toISOString();
  const code = String(a.code !== undefined ? a.code : base.code)
    .trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32) || ('oem_' + crypto.randomBytes(3).toString('hex'));

  const dlIn = a.downloadLinks || {};
  const dlBase = base.downloadLinks || {};
  const trIn = a.trial || {};
  const trBase = base.trial || DEFAULT_TRIAL;

  return {
    id: base.id && base.id !== 'brand_default' ? base.id : (a.id ? String(a.id).slice(0, 40) : ('brand_' + crypto.randomBytes(4).toString('hex'))),
    code,
    name: String(a.name !== undefined ? a.name : base.name).trim().slice(0, 40) || base.name,
    slogan: String(a.slogan !== undefined ? a.slogan : base.slogan).trim().slice(0, 120),
    domain: String(a.domain !== undefined ? a.domain : base.domain).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').slice(0, 120),
    primaryColor: safeColor(a.primaryColor !== undefined ? a.primaryColor : base.primaryColor, '#2f6bff'),
    logoText: String(a.logoText !== undefined ? a.logoText : base.logoText).trim().slice(0, 4) || '智',
    logoUrl: safeUrl(a.logoUrl !== undefined ? a.logoUrl : base.logoUrl),
    heroImageUrl: safeUrl(a.heroImageUrl !== undefined ? a.heroImageUrl : base.heroImageUrl),
    // 历史假号 400-888-1234 与空值一律落到平台默认客服，已填真实配置保留
    supportContact: cleanSupportContact(a.supportContact !== undefined ? a.supportContact : base.supportContact),
    // 二维码留空/非法协议落平台默认微信二维码（见 cleanSupportQrUrl），已填合法 URL 保留
    supportQrUrl: cleanSupportQrUrl(a.supportQrUrl !== undefined ? a.supportQrUrl : base.supportQrUrl),
    icpNote: String(a.icpNote !== undefined ? a.icpNote : base.icpNote).trim().slice(0, 120),
    status: a.status === '停用' ? '停用' : '启用',
    downloadLinks: {
      androidApkUrl: safeUrl(dlIn.androidApkUrl !== undefined ? dlIn.androidApkUrl : dlBase.androidApkUrl),
      iosTestflightUrl: safeUrl(dlIn.iosTestflightUrl !== undefined ? dlIn.iosTestflightUrl : dlBase.iosTestflightUrl),
      windowsClientUrl: safeUrl(dlIn.windowsClientUrl !== undefined ? dlIn.windowsClientUrl : dlBase.windowsClientUrl),
      vbCableUrl: safeUrl(dlIn.vbCableUrl !== undefined ? dlIn.vbCableUrl : dlBase.vbCableUrl) || 'https://vb-audio.com/Cable/',
    },
    trial: {
      days: Math.round(clampNum(trIn.days !== undefined ? trIn.days : trBase.days, 1, 365, DEFAULT_TRIAL.days)),
      liveHours: Math.round(clampNum(trIn.liveHours !== undefined ? trIn.liveHours : trBase.liveHours, 0, 1000, DEFAULT_TRIAL.liveHours) * 10) / 10,
      ttsChars: Math.round(clampNum(trIn.ttsChars !== undefined ? trIn.ttsChars : trBase.ttsChars, 0, 10000000, DEFAULT_TRIAL.ttsChars)),
      compute: Math.round(clampNum(trIn.compute !== undefined ? trIn.compute : trBase.compute, 0, 1000000, DEFAULT_TRIAL.compute)),
      points: Math.round(clampNum(trIn.points !== undefined ? trIn.points : trBase.points, 0, 1000000, DEFAULT_TRIAL.points)),
    },
    packages: normalizePackages(
      (code === 'default' || base.code === 'default' || base.id === 'brand_default')
      && isOldDefaultPackages(a.packages !== undefined ? a.packages : base.packages)
        ? DEFAULT_PACKAGES
        : a.packages,
      base.packages
    ),
    createdAt: base.createdAt || now,
    updatedAt: now,
  };
}

/**
 * 解析当前请求对应的白标品牌：
 *   1. 指定 brandId（来自当前租户绑定）
 *   2. 指定 code（来自 ?brand=xxx）
 *   3. 请求 Host（去掉端口匹配 brand.domain）
 *   4. 回退平台默认品牌（如有在平台brands中配置 code='default'，优先取它）
 */
function resolveBrand(brands, opts) {
  const o = opts || {};
  const list = (Array.isArray(brands) ? brands : []).filter((b) => b && b.status !== '停用');
  if (o.brandId) {
    const hit = list.find((b) => b.id === o.brandId || b.code === o.brandId);
    if (hit) return hit;
  }
  if (o.code) {
    const c = String(o.code).trim().toLowerCase();
    const hit = list.find((b) => b.code === c);
    if (hit) return hit;
  }
  if (o.host) {
    const bare = String(o.host).split(',')[0].trim().toLowerCase().replace(/:\d+$/, '');
    if (bare) {
      const hit = list.find((b) => b.domain && b.domain.toLowerCase() === bare);
      if (hit) return hit;
    }
  }
  const def = list.find((b) => b.code === 'default' || b.id === 'brand_default');
  return def || defaultBrand();
}

function publicBrandView(brand) {
  const b = brand || defaultBrand();
  return {
    id: b.id,
    code: b.code,
    name: b.name,
    slogan: b.slogan,
    domain: b.domain || '',
    primaryColor: b.primaryColor || '#2f6bff',
    logoText: b.logoText || (b.name || '智').slice(0, 1),
    logoUrl: b.logoUrl || '',
    heroImageUrl: b.heroImageUrl || '',
    supportContact: cleanSupportContact(b.supportContact),
    supportQrUrl: cleanSupportQrUrl(b.supportQrUrl),
    icpNote: b.icpNote || '',
    downloadLinks: Object.assign({}, b.downloadLinks || {}),
    trial: Object.assign({}, b.trial || DEFAULT_TRIAL),
    packages: effectivePackages(b),
  };
}

/** 根据品牌生成新用户注册试用配额账本记录 */
function trialLedgersFor(brand, uidFn, nowIso) {
  const b = brand || defaultBrand();
  const tr = b.trial || DEFAULT_TRIAL;
  const uid = typeof uidFn === 'function' ? uidFn : () => crypto.randomBytes(8).toString('hex');
  const at = nowIso || new Date().toISOString();
  const out = [];
  if (tr.liveHours > 0) {
    out.push({ id: uid(), type: '直播时长', direction: '收入', amount: tr.liveHours, reason: '新用户试用赠送时长', bizType: '赠送', createdAt: at });
  }
  if (tr.ttsChars > 0) {
    out.push({ id: uid(), type: '合成字数', direction: '收入', amount: tr.ttsChars, reason: '新用户试用赠送合成字符', bizType: '赠送', createdAt: at });
  }
  if (tr.compute > 0) {
    out.push({ id: uid(), type: '算力', direction: '收入', amount: tr.compute, reason: '新用户试用赠送算力', bizType: '赠送', createdAt: at });
  }
  if (tr.points > 0) {
    out.push({ id: uid(), type: '点数', direction: '收入', amount: tr.points, reason: '新用户试用赠送点数', bizType: '赠送', createdAt: at });
  }
  return out;
}

module.exports = {
  DEFAULT_PACKAGES,
  LEGACY_DEFAULT_PACKAGES,
  PREVIOUS_DEFAULT_PACKAGES,
  PREVIOUS2_DEFAULT_PACKAGES,
  PREVIOUS3_DEFAULT_PACKAGES,
  isOldDefaultPackages,
  effectivePackages,
  DEFAULT_TRIAL,
  defaultBrand,
  normalizeBrand,
  normalizePackages,
  resolveBrand,
  publicBrandView,
  cleanSupportContact,
  DEFAULT_SUPPORT_CONTACT,
  FAKE_SUPPORT_CONTACT,
  cleanSupportQrUrl,
  DEFAULT_SUPPORT_QR_URL,
  trialLedgersFor,
};
