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

const DEFAULT_PACKAGES = [
  {
    id: 'pkg_trial_plus',
    name: '体验补充包',
    priceYuan: 19.9,
    liveHours: 20,
    ttsChars: 100000,
    compute: 200,
    days: 30,
    plan: '标准',
    tag: '入门推荐',
    desc: '20 小时直播时长 + 10 万合成字符，适合单人尝鲜测试',
  },
  {
    id: 'pkg_month_std',
    name: '月度标准包',
    priceYuan: 99,
    liveHours: 120,
    ttsChars: 600000,
    compute: 800,
    days: 30,
    plan: '标准',
    tag: '最受欢迎',
    desc: '120 小时时长 + 60 万合成字符 + 800 算力，日常日播无忧',
  },
  {
    id: 'pkg_quarter_pro',
    name: '季度专业包',
    priceYuan: 269,
    liveHours: 400,
    ttsChars: 2400000,
    compute: 2500,
    days: 90,
    plan: '专业',
    tag: '性价比',
    desc: '400 小时时长 + 240 万字符 + 2500 算力，支持多席位矩阵连播',
  },
  {
    id: 'pkg_year_oem',
    name: '年度代理包',
    priceYuan: 899,
    liveHours: 2000,
    ttsChars: 12000000,
    compute: 10000,
    days: 365,
    plan: '专业',
    tag: '代理首选',
    desc: '2000 小时时长 + 1200 万字符 + 全年不限功能更新',
  },
];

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
    supportQrUrl: '',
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
    supportQrUrl: safeUrl(a.supportQrUrl !== undefined ? a.supportQrUrl : base.supportQrUrl),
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
    packages: normalizePackages(a.packages, base.packages),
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
    supportQrUrl: b.supportQrUrl || '',
    icpNote: b.icpNote || '',
    downloadLinks: Object.assign({}, b.downloadLinks || {}),
    trial: Object.assign({}, b.trial || DEFAULT_TRIAL),
    packages: Array.isArray(b.packages) && b.packages.length ? b.packages : DEFAULT_PACKAGES,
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
  DEFAULT_TRIAL,
  defaultBrand,
  normalizeBrand,
  normalizePackages,
  resolveBrand,
  publicBrandView,
  cleanSupportContact,
  DEFAULT_SUPPORT_CONTACT,
  FAKE_SUPPORT_CONTACT,
  trialLedgersFor,
};
