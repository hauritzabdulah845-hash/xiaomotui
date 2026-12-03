'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const pwdRec = require('../lib/password-recovery');
const pol = require('../lib/auth-policy');
const sb = require('../lib/secretbox');

test('password-recovery: 手机号与邮箱格式归一、校验和脱敏', () => {
  assert.equal(pwdRec.normalizePhone('+86 138-0013-8000'), '13800138000');
  assert.equal(pwdRec.normalizePhone('12345'), '');
  assert.equal(pwdRec.isValidPhoneInput(''), true);
  assert.equal(pwdRec.isValidPhoneInput('abc'), false);
  assert.equal(pwdRec.maskPhone('13800138000'), '138****8000');

  assert.equal(pwdRec.normalizeEmail(' Alice@Example.COM '), 'alice@example.com');
  assert.equal(pwdRec.normalizeEmail('bad-email'), '');
  assert.equal(pwdRec.isValidEmailInput(''), true);
  assert.equal(pwdRec.isValidEmailInput('bad@'), false);
  assert.equal(pwdRec.maskEmail('alice@example.com'), 'al***e@example.com');
  assert.equal(pwdRec.maskEmail('a@example.com'), '*@example.com');
});

test('password-recovery: 备用恢复码仅存哈希、忽略大小写与连字符且用后即作废', () => {
  const gen = pwdRec.generateRecoveryCodes(6, '2026-12-01T00:00:00.000Z');
  assert.equal(gen.plainCodes.length, 6);
  assert.equal(gen.hashes.length, 6);
  assert.match(gen.plainCodes[0], /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  assert.equal(pwdRec.countRemainingRecoveryCodes(gen.hashes), 6);

  // 确认落盘对象里绝不含明文恢复码
  const rawBlob = JSON.stringify(gen.hashes);
  assert.equal(rawBlob.includes(gen.plainCodes[0]), false);
  assert.equal(rawBlob.includes(gen.plainCodes[0].replace('-', '')), false);

  // 去掉连字符 + 小写输入仍可核销
  const input = gen.plainCodes[2].replace('-', '').toLowerCase();
  const r1 = pwdRec.verifyAndConsumeRecoveryCode(gen.hashes, input, '2026-12-01T01:00:00.000Z');
  assert.equal(r1.ok, true);
  assert.equal(r1.remaining, 5);

  // 同一组恢复码第二次立即失效
  const r2 = pwdRec.verifyAndConsumeRecoveryCode(r1.hashes, gen.plainCodes[2]);
  assert.equal(r2.ok, false);
  assert.equal(r2.remaining, 5);
});

test('password-recovery: 6 位验证码冷却、过期、次数上限与一次性核销', () => {
  const t0 = 1700000000000;
  const { code, record } = pwdRec.createOtpRecord({ channel: 'sms', target: '13800138000', nowMs: t0 });
  assert.match(code, /^\d{6}$/);

  const cool = pwdRec.canSendOtp(record, t0 + 15000);
  assert.equal(cool.ok, false);
  assert.ok(cool.waitSeconds >= 44);
  assert.equal(pwdRec.canSendOtp(record, t0 + 61000).ok, true);

  // 通道不匹配拦截
  const wrongChan = pwdRec.verifyOtpAttempt(record, { channel: 'email', target: '13800138000', code, nowMs: t0 + 1000 });
  assert.equal(wrongChan.ok, false);
  assert.equal(wrongChan.reason, 'mismatch');

  // 连续错 5 次后即使输入正确验证码也应失败
  let cur = record;
  for (let i = 0; i < 5; i++) {
    const bad = pwdRec.verifyOtpAttempt(cur, { channel: 'sms', target: '13800138000', code: '000000', nowMs: t0 + 1000 });
    assert.equal(bad.ok, false);
    cur = bad.record;
  }
  const lockedOut = pwdRec.verifyOtpAttempt(cur, { channel: 'sms', target: '13800138000', code, nowMs: t0 + 2000 });
  assert.equal(lockedOut.ok, false);
  assert.equal(lockedOut.reason, 'too-many-attempts');

  // 过期拦截
  const expired = pwdRec.verifyOtpAttempt(record, { channel: 'sms', target: '13800138000', code, nowMs: t0 + pwdRec.OTP_TTL_MS + 10 });
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, 'expired');

  // 正常核销后不能二次复用
  const okRes = pwdRec.verifyOtpAttempt(record, { channel: 'sms', target: '13800138000', code, nowMs: t0 + 3000 });
  assert.equal(okRes.ok, true);
  const replay = pwdRec.verifyOtpAttempt(okRes.record, { channel: 'sms', target: '13800138000', code, nowMs: t0 + 4000 });
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'used');
});

test('password-recovery: 短信/邮件网关 HMAC-SHA256 签名与临时口令强度校验', async () => {
  const gw = pwdRec.gatewayConfigFrom({
    pwdSmsWebhookUrl: 'https://sms.example.com/hook',
    pwdSmsWebhookSecret: 'sec_sms_123',
    pwdEmailWebhookUrl: 'https://mail.example.com/hook',
    pwdEmailWebhookSecret: 'sec_mail_456',
    pwdResetEmailFrom: 'noreply@zhixun.example.com',
  }, {});
  assert.equal(gw.smsReady, true);
  assert.equal(gw.emailReady, true);

  let captured = null;
  await pwdRec.dispatchGatewayCode({
    channel: 'email',
    to: 'owner@example.com',
    code: '654321',
    username: 'starowner',
    brandName: '智讯云播',
    cfg: gw,
    fetchImpl: async (url, init) => {
      captured = { url, init };
      return { ok: true, status: 200 };
    },
  });
  assert.equal(captured.url, 'https://mail.example.com/hook');
  assert.equal(captured.init.headers['X-Verify-Signature'], pwdRec.signWebhookPayload(captured.init.body, 'sec_mail_456'));
  const parsed = JSON.parse(captured.init.body);
  assert.equal(parsed.code, '654321');
  assert.equal(parsed.from, 'noreply@zhixun.example.com');

  // 临时口令必须能过管理员强口令策略
  const temp = pwdRec.generateCompliantTempPassword({ username: 'tenantadmin', role: '企业管理员', brand: '星辰直播', minLength: 12 }, pol.analyzePassword);
  assert.equal(pol.analyzePassword(temp, { username: 'tenantadmin', role: '企业管理员', brand: '星辰直播', minLength: 12 }).ok, true);

  // secretbox 敏感字段包含新加的两个网关密钥
  assert.ok(sb.SECRET_FIELDS.settings.includes('pwdSmsWebhookSecret'));
  assert.ok(sb.SECRET_FIELDS.settings.includes('pwdEmailWebhookSecret'));
});
