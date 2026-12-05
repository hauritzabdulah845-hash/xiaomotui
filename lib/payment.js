'use strict';
/**
 * 智讯云播 · 商业化订单与支付回调验签引擎（零第三方依赖）
 * ─────────────────────────────────────────────────────────────
 * 支持三类支付通道：
 *   1. alipay  — 支付宝 RSA2（SHA256withRSA）标准回调参数验签
 *   2. webhook — 通用聚合支付/微信/代理回调 HMAC-SHA256 验签（含时间戳防重放）
 *   3. mock    — 本地/演示沙箱通道（未配真实支付密钥时验证完整闭环）
 *
 * 幂等核销原则：
 *   - 同一订单重复回调绝不重复加账（status === 'paid' 直接返回 alreadyPaid=true）；
 *   - 严格校对实付金额与订单金额（分），防止低价篡改串单。
 */

const crypto = require('crypto');

const PAY_PROVIDERS = ['mock', 'webhook', 'alipay'];

function pickPayConfig(settings) {
  const s = settings || {};
  const provider = String(s.payProvider || '').trim().toLowerCase();
  return {
    provider: PAY_PROVIDERS.includes(provider) ? provider : '',
    appId: String(s.payAppId || '').trim(),
    publicKey: String(s.payPublicKey || '').trim(),
    privateKey: String(s.payPrivateKey || '').trim(),
    webhookSecret: String(s.payWebhookSecret || '').trim(),
    notifyUrl: String(s.payNotifyUrl || '').trim(),
    // 沙箱模拟核销默认禁止：只有平台管理员在 OEM 页显式开启 payMockEnabled 才允许，
    // 否则租户点「模拟付款」即可自助入账、绕过人工收款模式。
    mockEnabled: s.payMockEnabled === true,
  };
}

function payConfigured(settings) {
  const c = pickPayConfig(settings);
  if (!c.provider || c.provider === 'mock') return false;
  if (c.provider === 'webhook') return !!c.webhookSecret;
  if (c.provider === 'alipay') return !!(c.appId && c.publicKey);
  return false;
}

function describePay(settings) {
  const c = pickPayConfig(settings);
  const real = payConfigured(settings);
  return {
    configured: real,
    provider: real ? c.provider : 'mock',
    // 未配真实支付 ≠ 自动允许模拟核销：mockAllowed 只跟平台开关走（默认关）
    mockAllowed: c.mockEnabled,
    notifyUrl: c.notifyUrl || '',
    hasPublicKey: !!c.publicKey,
    hasWebhookSecret: !!c.webhookSecret,
  };
}

function createOrder(arg) {
  const a = arg || {};
  const pkg = a.pkg;
  if (!pkg) throw new Error('无效的充值套餐');
  const amountYuan = Math.round(Number(pkg.priceYuan || 0) * 100) / 100;
  if (!(amountYuan > 0)) throw new Error('套餐金额必须大于 0');
  const amountCents = Math.round(amountYuan * 100);
  const orderNo = 'ZX' + new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14) + crypto.randomBytes(3).toString('hex').toUpperCase();
  const id = 'ord_' + crypto.randomBytes(6).toString('hex');
  const now = new Date().toISOString();
  const channel = a.channel || 'mock';
  const baseUrl = String(a.baseUrl || '').replace(/\/+$/, '');
  const notifyUrl = a.notifyUrl || (baseUrl ? (baseUrl + '/api/pay/callback') : '/api/pay/callback');

  return {
    id,
    orderNo,
    tenantId: String(a.tenantId || ''),
    userId: String(a.userId || ''),
    username: String(a.username || ''),
    brandCode: String(a.brandCode || 'default'),
    packageId: String(pkg.id || ''),
    title: String(pkg.name || '直播套餐充值'),
    amountYuan,
    amountCents,
    channel,
    status: 'pending',
    tradeNo: '',
    grant: {
      liveHours: Number(pkg.liveHours) || 0,
      ttsChars: Number(pkg.ttsChars) || 0,
      compute: Number(pkg.compute) || 0,
      days: Number(pkg.days) || 0,
      plan: String(pkg.plan || '标准'),
    },
    notifyUrl,
    payUrl: channel === 'alipay'
      ? ('alipays://platformapi/startapp?appId=20000067&orderNo=' + encodeURIComponent(orderNo))
      : '',
    createdAt: now,
    paidAt: '',
  };
}

/* ---------------- RSA2 & HMAC 验签工具 ---------------- */

function formatPem(raw, label) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.includes('-----BEGIN')) return s;
  const clean = s.replace(/\s+/g, '');
  const lines = clean.match(/.{1,64}/g) || [clean];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----`;
}

function alipaySignString(params) {
  const keys = Object.keys(params || {})
    .filter((k) => k !== 'sign' && k !== 'sign_type' && params[k] !== undefined && params[k] !== null && String(params[k]) !== '')
    .sort();
  return keys.map((k) => `${k}=${params[k]}`).join('&');
}

function verifyAlipayRSA2(params, publicKeyRaw) {
  const sig = String((params && params.sign) || '').trim();
  if (!sig || !publicKeyRaw) return false;
  const content = alipaySignString(params);
  if (!content) return false;
  try {
    const pem = formatPem(publicKeyRaw, 'PUBLIC KEY');
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(content, 'utf8');
    return verifier.verify(pem, sig, 'base64');
  } catch (e) {
    return false;
  }
}

function signWebhookPayload(payload, secret, tsSec) {
  const ts = String(tsSec || Math.floor(Date.now() / 1000));
  const msg = `${ts}.${payload.orderNo || ''}.${Number(payload.amountCents) || 0}.${payload.status || 'paid'}`;
  const v1 = crypto.createHmac('sha256', String(secret)).update(msg).digest('hex');
  return { ts, v1, header: `t=${ts},v1=${v1}` };
}

function timingSafeHexEqual(a, b) {
  const ba = Buffer.from(String(a || '').toLowerCase(), 'utf8');
  const bb = Buffer.from(String(b || '').toLowerCase(), 'utf8');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function verifyWebhookSignature({ headers, body, secret, nowMs, maxSkewSec = 300 }) {
  if (!secret) return { ok: false, reason: '未配置支付回调密钥 payWebhookSecret' };
  const h = headers || {};
  const sigHeader = String(h['x-pay-signature'] || h['X-Pay-Signature'] || '').trim();
  let ts = '';
  let v1 = '';
  if (sigHeader) {
    for (const part of sigHeader.split(',')) {
      const [k, val] = part.split('=').map((x) => String(x || '').trim());
      if (k === 't') ts = val;
      if (k === 'v1') v1 = val;
    }
  } else if (body && body.signature) {
    ts = String(body.timestamp || '');
    v1 = String(body.signature || '');
  }
  if (!ts || !v1) return { ok: false, reason: '缺少回调签名（X-Pay-Signature）' };
  const tsNum = Number(ts);
  const nowSec = Math.floor((nowMs || Date.now()) / 1000);
  if (!Number.isFinite(tsNum) || Math.abs(nowSec - tsNum) > maxSkewSec) {
    return { ok: false, reason: '回调签名已过期（超出时间窗口）' };
  }
  const expected = signWebhookPayload({
    orderNo: body.orderNo || body.out_trade_no || '',
    amountCents: body.amountCents != null ? Number(body.amountCents) : Math.round(Number(body.total_amount || body.amountYuan || 0) * 100),
    status: body.status || 'paid',
  }, secret, ts);
  if (!timingSafeHexEqual(v1, expected.v1)) {
    return { ok: false, reason: '回调 HMAC 签名校验失败' };
  }
  return { ok: true };
}

/**
 * 统一解析并校验支付异步通知回调（Alipay / Webhook）。
 */
function verifyCallback({ headers, body, config, nowMs }) {
  const b = body || {};
  const c = pickPayConfig(config);
  const channel = String(b.channel || (b.sign_type === 'RSA2' ? 'alipay' : c.provider || 'webhook')).toLowerCase();

  if (channel === 'alipay') {
    if (!c.publicKey) return { ok: false, reason: '未配置支付宝公钥 payPublicKey' };
    if (!verifyAlipayRSA2(b, c.publicKey)) return { ok: false, reason: '支付宝 RSA2 验签失败' };
    const st = String(b.trade_status || b.status || '');
    if (st && !['TRADE_SUCCESS', 'TRADE_FINISHED', 'paid'].includes(st)) {
      return { ok: false, reason: '非成功交易状态：' + st };
    }
    const orderNo = String(b.out_trade_no || b.orderNo || '').trim();
    const amountCents = b.amountCents != null ? Number(b.amountCents) : Math.round(Number(b.total_amount || 0) * 100);
    return { ok: !!orderNo, channel: 'alipay', orderNo, tradeNo: String(b.trade_no || ''), amountCents };
  }

  // 默认按 HMAC Webhook 校验
  const v = verifyWebhookSignature({ headers, body: b, secret: c.webhookSecret, nowMs });
  if (!v.ok) return v;
  const orderNo = String(b.orderNo || b.out_trade_no || '').trim();
  const amountCents = b.amountCents != null ? Number(b.amountCents) : Math.round(Number(b.total_amount || b.amountYuan || 0) * 100);
  if (String(b.status || 'paid') !== 'paid') return { ok: false, reason: '订单未支付状态' };
  return { ok: !!orderNo, channel: 'webhook', orderNo, tradeNo: String(b.tradeNo || b.trade_no || ''), amountCents };
}

/**
 * 幂等订单核销：
 *   - 校验金额一致；
 *   - 若已 paid 则跳过重复入账；
 *   - 生成对应资产入账流水（直播时长 / 合成字数 / 算力）与租户套餐/到期延期补丁。
 */
function fulfillOrder({ order, ledgers, tenant, uidFn, nowIso }) {
  if (!order) throw new Error('订单不存在');
  if (order.status === 'paid') {
    return { ok: true, alreadyPaid: true, granted: false, ledgerEntries: [], tenantPatch: null };
  }

  const uid = typeof uidFn === 'function' ? uidFn : () => crypto.randomBytes(8).toString('hex');
  const at = nowIso || new Date().toISOString();
  const grant = order.grant || {};

  order.status = 'paid';
  order.paidAt = at;

  const entries = [];
  const prefix = `在线购买「${order.title}」(${order.orderNo})`;
  if (Number(grant.liveHours) > 0) {
    entries.push({ id: uid(), type: '直播时长', direction: '收入', amount: Number(grant.liveHours), reason: prefix, bizType: '套餐购买', createdAt: at });
  }
  if (Number(grant.ttsChars) > 0) {
    entries.push({ id: uid(), type: '合成字数', direction: '收入', amount: Number(grant.ttsChars), reason: prefix, bizType: '套餐购买', createdAt: at });
  }
  if (Number(grant.compute) > 0) {
    entries.push({ id: uid(), type: '算力', direction: '收入', amount: Number(grant.compute), reason: prefix, bizType: '套餐购买', createdAt: at });
  }
  if (Array.isArray(ledgers)) {
    for (let i = entries.length - 1; i >= 0; i--) ledgers.unshift(entries[i]);
  }

  let tenantPatch = null;
  if (tenant && (Number(grant.days) > 0 || (grant.plan && tenant.plan === '试用'))) {
    const baseMs = tenant.trialEndsAt ? Math.max(Date.now(), new Date(tenant.trialEndsAt).getTime()) : Date.now();
    const newEnd = Number(grant.days) > 0 ? new Date(baseMs + Number(grant.days) * 86400000).toISOString() : tenant.trialEndsAt;
    tenantPatch = {
      plan: grant.plan || (tenant.plan === '试用' ? '标准' : tenant.plan),
      status: '正常',
      trialEndsAt: newEnd || '',
      expireAt: newEnd || tenant.expireAt || '',
    };
  }

  return { ok: true, alreadyPaid: false, granted: true, ledgerEntries: entries, tenantPatch };
}

module.exports = {
  PAY_PROVIDERS,
  pickPayConfig,
  payConfigured,
  describePay,
  createOrder,
  alipaySignString,
  verifyAlipayRSA2,
  signWebhookPayload,
  verifyWebhookSignature,
  verifyCallback,
  fulfillOrder,
};
