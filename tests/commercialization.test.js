'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');

const brandLib = require('../lib/brand');
const payLib = require('../lib/payment');
const packager = require('../lib/client-packager');
const sb = require('../lib/secretbox');

test('brand: normalizeBrand 与 resolveBrand 按 brandId > code > host > default 解析', () => {
  const b1 = brandLib.normalizeBrand({
    code: 'XingChen',
    name: '星辰 OEM 直播',
    domain: 'https://live.xingchen.example:8443/path',
    primaryColor: '#ff5500',
    trial: { days: 7, liveHours: 5, ttsChars: 50000, compute: 800, points: 200 },
  });
  assert.equal(b1.code, 'xingchen');
  assert.equal(b1.domain, 'live.xingchen.example:8443');
  assert.equal(b1.primaryColor, '#ff5500');
  assert.equal(b1.trial.liveHours, 5);

  const b2 = brandLib.normalizeBrand({ code: 'other', name: '其他贴牌', domain: 'other.example.com' });
  const list = [b1, b2];

  assert.equal(brandLib.resolveBrand(list, { brandId: b2.id, code: 'xingchen' }).id, b2.id);
  assert.equal(brandLib.resolveBrand(list, { code: 'xingchen', host: 'other.example.com' }).id, b1.id);
  assert.equal(brandLib.resolveBrand(list, { host: 'other.example.com:8787' }).id, b2.id);
  assert.equal(brandLib.resolveBrand(list, { host: 'unknown.host' }).code, 'default');

  const ledgers = brandLib.trialLedgersFor(b1);
  const byType = Object.fromEntries(ledgers.map((l) => [l.type, l.amount]));
  assert.equal(byType['直播时长'], 5);
  assert.equal(byType['合成字数'], 50000);
  assert.equal(byType['算力'], 800);
  assert.equal(byType['点数'], 200);
});

test('payment: Alipay RSA2 回调验签与篡改拦截', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  const params = {
    app_id: '20260001',
    out_trade_no: 'ZX20261201ABC',
    trade_no: '20261201220014001',
    trade_status: 'TRADE_SUCCESS',
    total_amount: '99.00',
    sign_type: 'RSA2',
  };
  const signStr = payLib.alipaySignString(params);
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signStr, 'utf8');
  params.sign = signer.sign(privateKey, 'base64');

  const cfg = { payProvider: 'alipay', payAppId: '20260001', payPublicKey: publicKey };
  const ok = payLib.verifyCallback({ headers: {}, body: params, config: cfg });
  assert.equal(ok.ok, true);
  assert.equal(ok.orderNo, 'ZX20261201ABC');
  assert.equal(ok.amountCents, 9900);

  // 篡改金额必须验签失败
  const tampered = Object.assign({}, params, { total_amount: '0.01' });
  const bad = payLib.verifyCallback({ headers: {}, body: tampered, config: cfg });
  assert.equal(bad.ok, false);
});

test('payment: Webhook HMAC-SHA256 验签、防重放窗口与幂等核销', () => {
  const secret = 'whsec_test_secret_123456';
  const nowMs = Date.now();
  const tsSec = Math.floor(nowMs / 1000);
  const body = { orderNo: 'ZX1001', amountCents: 9900, status: 'paid', tradeNo: 'WX_999' };
  const signed = payLib.signWebhookPayload(body, secret, tsSec);

  const vOk = payLib.verifyCallback({
    headers: { 'x-pay-signature': signed.header },
    body,
    config: { payProvider: 'webhook', payWebhookSecret: secret },
    nowMs,
  });
  assert.equal(vOk.ok, true);

  // 超过 5 分钟重放窗口拒绝
  const vExpired = payLib.verifyCallback({
    headers: { 'x-pay-signature': signed.header },
    body,
    config: { payProvider: 'webhook', payWebhookSecret: secret },
    nowMs: nowMs + 600 * 1000,
  });
  assert.equal(vExpired.ok, false);

  // 幂等核销：第一次入账并升级套餐，第二次不重复入账
  const pkg = brandLib.DEFAULT_PACKAGES[1]; // 月度标准包 120h / 600000字 / 30天
  const order = payLib.createOrder({ tenantId: 't1', userId: 'u1', username: 'boss', pkg, channel: 'webhook' });
  const ledgers = [];
  const tenant = { id: 't1', plan: '试用', trialEndsAt: new Date().toISOString() };

  const f1 = payLib.fulfillOrder({ order, ledgers, tenant });
  assert.equal(f1.granted, true);
  assert.equal(f1.alreadyPaid, false);
  assert.equal(order.status, 'paid');
  assert.equal(f1.tenantPatch.plan, '标准');
  assert.equal(ledgers.find((l) => l.type === '直播时长').amount, pkg.liveHours);
  assert.equal(ledgers.find((l) => l.type === '合成字数').amount, pkg.ttsChars);

  const countBefore = ledgers.length;
  const f2 = payLib.fulfillOrder({ order, ledgers, tenant });
  assert.equal(f2.alreadyPaid, true);
  assert.equal(f2.granted, false);
  assert.equal(ledgers.length, countBefore);
});

test('client-packager: 生成预置 Android/iOS 配置与 VB-CABLE PowerShell 脚本', () => {
  const b = brandLib.normalizeBrand({ code: 'oem_vip', name: 'VIP 云播' });
  const kt = packager.renderAndroidShellConfig({ baseUrl: 'https://live.vip.cn/', brand: b });
  assert.ok(kt.includes('BASE_URL = "https://live.vip.cn"'));
  assert.ok(kt.includes('TRUSTED_HOSTS = listOf("live.vip.cn")'));

  const sw = packager.renderIosShellConfig({ baseUrl: 'https://live.vip.cn/', brand: b });
  assert.ok(sw.includes('baseURL = "https://live.vip.cn"'));
  assert.ok(sw.includes('trustedHosts = ["live.vip.cn"]'));

  const ps = packager.renderVbCableScript({ baseUrl: 'https://live.vip.cn', brand: b });
  assert.ok(ps.includes('CABLE Input'));
  assert.ok(ps.includes('https://live.vip.cn/player.html'));
});

test('secretbox: 加密包含 ttsApiKey、payPrivateKey 与 payWebhookSecret', () => {
  const box = sb.createSecretBox({ keyFile: path.join(os.tmpdir(), 'sb-batch2-' + Date.now() + '.key') });
  const codec = sb.makeCodec(box);
  const raw = {
    platformName: '测试',
    ttsApiKey: 'sk-tts-123',
    payPrivateKey: '-----BEGIN PRIVATE KEY-----abc',
    payWebhookSecret: 'whsec_secret_999',
  };
  const enc = codec.encode('settings', raw);
  assert.ok(enc.ttsApiKey.startsWith('enc:v1:'));
  assert.ok(enc.payPrivateKey.startsWith('enc:v1:'));
  assert.ok(enc.payWebhookSecret.startsWith('enc:v1:'));
  assert.equal(enc.platformName, '测试');

  const dec = codec.decode('settings', Object.assign({}, enc));
  assert.equal(dec.ttsApiKey, 'sk-tts-123');
  assert.equal(dec.payPrivateKey, '-----BEGIN PRIVATE KEY-----abc');
  assert.equal(dec.payWebhookSecret, 'whsec_secret_999');
});
