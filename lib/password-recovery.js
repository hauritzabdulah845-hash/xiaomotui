'use strict';
/**
 * 智讯云播 · 自助找回密码、备用恢复码、验证码网关与工单状态机
 * --------------------------------------------------------------------------
 * 设计原则：
 *   1. 零第三方依赖，核心逻辑为纯函数 + Node 内置 crypto，便于单元测试脱离 HTTP 运行。
 *   2. 备用恢复码（Recovery Code）与一次性 6 位验证码（OTP）落盘一律存哈希 + 随机盐，
 *      验证使用 crypto.timingSafeEqual 防时序侧信道；恢复码展示一次后服务端不再保留明文。
 *   3. 短信 / 邮件网关通过平台配置的 Webhook 下发（可选 HMAC-SHA256 签名），
 *      绝不在公开 HTTP 响应中回传明文验证码。
 */

const crypto = require('crypto');

const RECOVERY_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // 去掉 0/O/1/I/L 避免手输看混
const OTP_TTL_MS = 5 * 60 * 1000;
const OTP_COOLDOWN_MS = 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;

function sha256Hex(s) {
  return crypto.createHash('sha256').update(String(s || ''), 'utf8').digest('hex');
}

function timingEqualHex(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || sa.length !== sb.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sa, 'utf8'), Buffer.from(sb, 'utf8'));
}

/* -------------------------------------------------------------------------- */
/* 联系方式校验与脱敏                                                          */
/* -------------------------------------------------------------------------- */

function normalizePhone(input) {
  let s = String(input == null ? '' : input).trim().replace(/[\s\-()]/g, '');
  if (!s) return '';
  if (s.startsWith('+86')) s = s.slice(3);
  else if (s.startsWith('0086')) s = s.slice(4);
  else if (s.startsWith('+')) s = s.slice(1);
  if (!/^\d{7,15}$/.test(s)) return '';
  if (s.length === 11 && !/^1[3-9]\d{9}$/.test(s)) return '';
  return s;
}

function isValidPhoneInput(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return true; // 允许留空解绑
  return !!normalizePhone(s);
}

function normalizeEmail(input) {
  const s = String(input == null ? '' : input).trim().toLowerCase();
  if (!s) return '';
  if (s.length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) return '';
  return s;
}

function isValidEmailInput(input) {
  const s = String(input == null ? '' : input).trim();
  if (!s) return true;
  return !!normalizeEmail(s);
}

function maskPhone(phone) {
  const p = normalizePhone(phone);
  if (!p) return '';
  if (p.length >= 7) return p.slice(0, 3) + '****' + p.slice(-4);
  return p.slice(0, 2) + '****';
}

function maskEmail(email) {
  const e = normalizeEmail(email);
  if (!e) return '';
  const at = e.indexOf('@');
  const local = e.slice(0, at);
  const dom = e.slice(at);
  if (local.length <= 1) return '*' + dom;
  if (local.length <= 3) return local[0] + '***' + dom;
  return local.slice(0, 2) + '***' + local.slice(-1) + dom;
}

/* -------------------------------------------------------------------------- */
/* 一次性备用恢复码（离线兜底）                                                */
/* -------------------------------------------------------------------------- */

function normalizeRecoveryCode(code) {
  return String(code == null ? '' : code).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function hashRecoveryCode(normalizedCode, salt) {
  return sha256Hex('rc|' + String(salt) + '|' + normalizeRecoveryCode(normalizedCode));
}

function generateRecoveryCodes(count = 6, nowIso = new Date().toISOString()) {
  const n = Math.max(1, Math.min(12, Number(count) || 6));
  const plainCodes = [];
  const hashes = [];
  const seen = new Set();
  while (plainCodes.length < n) {
    let raw = '';
    for (let i = 0; i < 8; i++) {
      raw += RECOVERY_ALPHABET[crypto.randomInt(0, RECOVERY_ALPHABET.length)];
    }
    if (seen.has(raw)) continue;
    seen.add(raw);
    const formatted = raw.slice(0, 4) + '-' + raw.slice(4);
    const salt = crypto.randomBytes(8).toString('hex');
    plainCodes.push(formatted);
    hashes.push({
      id: crypto.randomBytes(4).toString('hex'),
      salt,
      hash: hashRecoveryCode(raw, salt),
      createdAt: nowIso,
      usedAt: '',
    });
  }
  return { plainCodes, hashes };
}

function countRemainingRecoveryCodes(hashes) {
  if (!Array.isArray(hashes)) return 0;
  return hashes.filter((h) => h && !h.usedAt).length;
}

function verifyAndConsumeRecoveryCode(hashes, inputCode, nowIso = new Date().toISOString()) {
  const norm = normalizeRecoveryCode(inputCode);
  if (!norm || norm.length < 6 || !Array.isArray(hashes)) {
    return { ok: false, hashes: Array.isArray(hashes) ? hashes : [], remaining: countRemainingRecoveryCodes(hashes) };
  }
  let matchedIdx = -1;
  for (let i = 0; i < hashes.length; i++) {
    const entry = hashes[i];
    if (!entry || entry.usedAt || !entry.salt || !entry.hash) continue;
    const candidate = hashRecoveryCode(norm, entry.salt);
    if (timingEqualHex(candidate, entry.hash)) {
      matchedIdx = i;
      break;
    }
  }
  if (matchedIdx < 0) {
    return { ok: false, hashes, remaining: countRemainingRecoveryCodes(hashes) };
  }
  const next = hashes.map((x, idx) => (idx === matchedIdx ? Object.assign({}, x, { usedAt: nowIso }) : x));
  return { ok: true, hashes: next, remaining: countRemainingRecoveryCodes(next), usedId: hashes[matchedIdx].id };
}

/* -------------------------------------------------------------------------- */
/* 6 位一次性验证码（短信 / 邮件通道）                                         */
/* -------------------------------------------------------------------------- */

function generateOtpDigits() {
  return String(crypto.randomInt(100000, 1000000));
}

function createOtpRecord({ channel, target, nowMs = Date.now(), ttlMs = OTP_TTL_MS }) {
  const code = generateOtpDigits();
  const salt = crypto.randomBytes(12).toString('hex');
  const hash = sha256Hex('otp|' + channel + '|' + target + '|' + salt + '|' + code);
  return {
    code,
    record: {
      channel: String(channel || ''),
      target: String(target || ''),
      salt,
      hash,
      sentAt: nowMs,
      expiresAt: nowMs + ttlMs,
      attempts: 0,
      maxAttempts: OTP_MAX_ATTEMPTS,
      usedAt: 0,
    },
  };
}

function canSendOtp(existingOtp, nowMs = Date.now(), cooldownMs = OTP_COOLDOWN_MS) {
  if (!existingOtp || !existingOtp.sentAt) return { ok: true, waitSeconds: 0 };
  const elapsed = nowMs - Number(existingOtp.sentAt || 0);
  if (elapsed < cooldownMs) {
    return { ok: false, waitSeconds: Math.ceil((cooldownMs - elapsed) / 1000) };
  }
  return { ok: true, waitSeconds: 0 };
}

function verifyOtpAttempt(record, { channel, target, code, nowMs = Date.now() }) {
  if (!record || !record.hash || !record.salt) {
    return { ok: false, reason: 'not-sent', msg: '请先获取验证码', record };
  }
  if (record.usedAt) {
    return { ok: false, reason: 'used', msg: '验证码已失效，请重新获取', record };
  }
  if (nowMs > Number(record.expiresAt || 0)) {
    return { ok: false, reason: 'expired', msg: '验证码已过期，请重新获取', record };
  }
  if (String(record.channel) !== String(channel) || String(record.target) !== String(target)) {
    return { ok: false, reason: 'mismatch', msg: '验证通道或接收账号不匹配', record };
  }
  const attempts = Number(record.attempts || 0);
  const maxAttempts = Number(record.maxAttempts || OTP_MAX_ATTEMPTS);
  if (attempts >= maxAttempts) {
    return { ok: false, reason: 'too-many-attempts', msg: '验证码输错次数过多，请重新获取', record };
  }
  const cleanCode = String(code == null ? '' : code).trim();
  const candidate = sha256Hex('otp|' + channel + '|' + target + '|' + record.salt + '|' + cleanCode);
  if (!cleanCode || !timingEqualHex(candidate, record.hash)) {
    const nextAttempts = attempts + 1;
    const nextRec = Object.assign({}, record, { attempts: nextAttempts });
    const left = Math.max(0, maxAttempts - nextAttempts);
    return {
      ok: false,
      reason: left ? 'wrong-code' : 'exhausted',
      msg: left ? `验证码不正确（还可尝试 ${left} 次）` : '验证码已失效，请重新获取',
      record: nextRec,
    };
  }
  const consumed = Object.assign({}, record, { usedAt: nowMs });
  return { ok: true, reason: 'ok', msg: '验证成功', record: consumed };
}

/* -------------------------------------------------------------------------- */
/* 可配置短信 / 邮件 Webhook 网关                                              */
/* -------------------------------------------------------------------------- */

function gatewayConfigFrom(platformSettings = {}, env = process.env) {
  const s = platformSettings || {};
  const smsUrl = String(s.pwdSmsWebhookUrl || env.ZX_SMS_WEBHOOK_URL || '').trim();
  const smsSecret = String(s.pwdSmsWebhookSecret || env.ZX_SMS_WEBHOOK_SECRET || '').trim();
  const emailUrl = String(s.pwdEmailWebhookUrl || env.ZX_EMAIL_WEBHOOK_URL || '').trim();
  const emailSecret = String(s.pwdEmailWebhookSecret || env.ZX_EMAIL_WEBHOOK_SECRET || '').trim();
  const emailFrom = String(s.pwdResetEmailFrom || env.ZX_RESET_EMAIL_FROM || '').trim();
  return {
    smsUrl,
    smsSecret,
    smsReady: /^https?:\/\//i.test(smsUrl),
    emailUrl,
    emailSecret,
    emailReady: /^https?:\/\//i.test(emailUrl),
    emailFrom,
  };
}

function signWebhookPayload(bodyJson, secret) {
  if (!secret) return '';
  return crypto.createHmac('sha256', String(secret)).update(bodyJson, 'utf8').digest('hex');
}

async function dispatchGatewayCode({ channel, to, code, username, brandName, cfg, fetchImpl = globalThis.fetch }) {
  const url = channel === 'sms' ? cfg.smsUrl : cfg.emailUrl;
  const secret = channel === 'sms' ? cfg.smsSecret : cfg.emailSecret;
  if (!url || !/^https?:\/\//i.test(url)) {
    throw new Error(channel === 'sms' ? '平台尚未配置短信验证码网关' : '平台尚未配置邮件验证码网关');
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前运行环境缺少 fetch，无法调用验证码网关');
  }
  const brand = String(brandName || '智讯云播');
  const payload = channel === 'sms'
    ? {
        channel: 'sms',
        to,
        code,
        username,
        brandName: brand,
        expiresMinutes: 5,
        text: `【${brand}】您正在找回账号 ${username} 的登录密码，验证码 ${code}，5分钟内有效，请勿泄露给他人。`,
        timestamp: Date.now(),
      }
    : {
        channel: 'email',
        from: cfg.emailFrom || undefined,
        to,
        code,
        username,
        brandName: brand,
        expiresMinutes: 5,
        subject: `【${brand}】找回登录密码验证码`,
        text: `您好，您正在申请找回账号 ${username} 的登录密码。本次验证码为：${code}（5分钟内有效）。如非本人操作请忽略。`,
        timestamp: Date.now(),
      };
  const body = JSON.stringify(payload);
  const headers = { 'Content-Type': 'application/json' };
  const sig = signWebhookPayload(body, secret);
  if (sig) headers['X-Verify-Signature'] = sig;

  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 8000) : null;
  try {
    const resp = await fetchImpl(url, {
      method: 'POST',
      headers,
      body,
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!resp || !resp.ok) {
      const status = resp ? resp.status : 0;
      throw new Error(`验证码网关返回异常状态 HTTP ${status}`);
    }
    return { ok: true, status: resp.status };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* -------------------------------------------------------------------------- */
/* 强临时口令生成器（审批工单时使用）                                          */
/* -------------------------------------------------------------------------- */

function generateCompliantTempPassword(opts = {}, analyzeFn) {
  const minLen = Math.max(12, Number(opts.minLength) || 14);
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnopqrstuvwxyz';
  const digits = '23456789';
  const symbols = '@#$%+=!?';
  const all = upper + lower + digits + symbols;

  for (let attempt = 0; attempt < 25; attempt++) {
    const chars = [
      upper[crypto.randomInt(0, upper.length)],
      lower[crypto.randomInt(0, lower.length)],
      digits[crypto.randomInt(0, digits.length)],
      symbols[crypto.randomInt(0, symbols.length)],
    ];
    while (chars.length < minLen) {
      chars.push(all[crypto.randomInt(0, all.length)]);
    }
    // Fisher-Yates 洗牌
    for (let i = chars.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      const t = chars[i];
      chars[i] = chars[j];
      chars[j] = t;
    }
    const pwd = chars.join('');
    if (typeof analyzeFn === 'function') {
      const res = analyzeFn(pwd, opts);
      if (res && res.ok) return pwd;
    } else {
      return pwd;
    }
  }
  return 'Zx@' + crypto.randomBytes(6).toString('hex') + '#9';
}

module.exports = {
  OTP_TTL_MS,
  OTP_COOLDOWN_MS,
  OTP_MAX_ATTEMPTS,
  normalizePhone,
  isValidPhoneInput,
  normalizeEmail,
  isValidEmailInput,
  maskPhone,
  maskEmail,
  normalizeRecoveryCode,
  generateRecoveryCodes,
  countRemainingRecoveryCodes,
  verifyAndConsumeRecoveryCode,
  generateOtpDigits,
  createOtpRecord,
  canSendOtp,
  verifyOtpAttempt,
  gatewayConfigFrom,
  signWebhookPayload,
  dispatchGatewayCode,
  generateCompliantTempPassword,
};
