'use strict';
/**
 * 上线硬门槛 的回归测试：口令策略 / 字段加密 / 证书体检 / 对账口径。
 * 运行：node --test tests/*.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const pol = require('../lib/auth-policy');
const sb = require('../lib/secretbox');
const certs = require('../lib/certs');
const billing = require('../lib/billing');

/* ================================================================== */
/* 口令策略                                                            */
/* ================================================================== */

test('弱口令：历史默认值与常见密码必须被拒', () => {
  for (const p of ['123456', 'admin123', 'Admin@123', '123456', 'qwerty123', 'password888', 'abcd1234']) {
    const r = pol.analyzePassword(p);
    assert.equal(r.ok, false, p + ' 不应通过');
    assert.ok(r.problems.length > 0);
  }
});

test('弱口令：归一化后命中（P@ssw0rd! 等价 passw0rd）', () => {
  const r = pol.analyzePassword('P@ssw0rd!');
  assert.equal(r.ok, false);
  assert.ok(r.problems.some(p => p.code === 'common'));
});

test('强口令：三类以上 + 够长 + 无连续串应通过', () => {
  const r = pol.analyzePassword('Lm7#qTr9vXk2');
  assert.equal(r.ok, true, JSON.stringify(r.problems));
  assert.equal(r.level, 'strong');
});

test('长度：租户侧账号 6 位、平台管理员 12 位', () => {
  assert.equal(pol.analyzePassword('258036').minLength, 6);
  // 企业管理员属租户侧，走 6 位策略
  const ent = pol.analyzePassword('258036', { role: '企业管理员' });
  assert.equal(ent.minLength, 6);
  assert.equal(ent.ok, true, JSON.stringify(ent.problems));
  // 平台管理员仍 12 位
  const admin = pol.analyzePassword('Aa1!aaaaaa', { role: '平台超管' });
  assert.equal(admin.minLength, 12);
  assert.equal(admin.ok, false);
  assert.ok(admin.problems.some(p => p.code === 'tooShort'));
});

test('字符类别：租户侧不要求类别，平台管理员仍需三类', () => {
  // 租户侧纯数字可通过类别关
  const tenant = pol.analyzePassword('258036', { role: '普通用户' });
  assert.equal(tenant.ok, true, JSON.stringify(tenant.problems));
  assert.ok(!tenant.problems.some(p => p.code === 'tooFewClasses'));
  // 平台管理员只有两类字符要拒（12 位、两类、无连续串）
  const admin = pol.analyzePassword('KxQmVpLwZbNr', { role: '超级管理员' });
  assert.equal(admin.ok, false);
  assert.ok(admin.problems.some(p => p.code === 'tooFewClasses'));
});

test('租户侧：5 位数字太短被拒，6 位数字可注册，常见弱 PIN 仍被拦', () => {
  const short = pol.analyzePassword('25803', { role: '企业管理员' });
  assert.equal(short.ok, false);
  assert.ok(short.problems.some(p => p.code === 'tooShort'));
  const ok6 = pol.analyzePassword('258036', { role: '企业管理员' });
  assert.equal(ok6.ok, true, JSON.stringify(ok6.problems));
  for (const weak of ['123456', '111111', '000000']) {
    assert.equal(pol.analyzePassword(weak, { role: '企业管理员' }).ok, false, weak + ' 应被拒');
  }
});

test('平台管理员：6 位数字被拒，强口令通过', () => {
  const pin = pol.analyzePassword('258036', { role: '平台超管' });
  assert.equal(pin.ok, false);
  assert.ok(pin.problems.some(p => p.code === 'tooShort'));
  const strong = pol.analyzePassword('Lm7#qTr9vXk2', { role: '平台超管' });
  assert.equal(strong.ok, true, JSON.stringify(strong.problems));
});

test('不允许包含登录账号 / 品牌名', () => {
  const r = pol.analyzePassword('Zhangwei#2024', { username: 'zhangwei' });
  assert.ok(r.problems.some(p => p.code === 'containsUsername'));
  const r2 = pol.analyzePassword('Yunfan#2024x', { brand: '示例科技' });
  assert.equal(r2.ok, true);   // 中文品牌名不影响英文密码
  const r3 = pol.analyzePassword('yunfan#2024X', { brand: 'yunfan' });
  assert.ok(r3.problems.some(p => p.code === 'containsBrand'));
});

test('连续串 / 重复片段 / 键盘行都要拦', () => {
  assert.ok(pol.hasRun('Abcd#2024xyz'));
  assert.ok(pol.hasKeyboardRun('Qwer#2024zz'));
  assert.ok(pol.hasRepeat('abcabcabc#A1'));
  assert.ok(pol.hasRepeat('aaaa#BBBB1'));
  assert.equal(pol.hasRun('Kp7#qTz9vXm2'), false);
});

test('改密不许与旧口令相同', () => {
  const r = pol.analyzePassword('Lm7#qTr9vXk2', { oldPassword: 'Lm7#qTr9vXk2' });
  assert.ok(r.problems.some(p => p.code === 'sameAsOld'));
});

test('explain 能把原因拼成一句人话', () => {
  const r = pol.analyzePassword('123456');
  const s = pol.explain(r);
  assert.ok(s.includes('位') || s.includes('弱口令'));
  assert.equal(pol.explain({ problems: [] }), '');
});

test('失败锁定：达到阈值后锁定，到期自动解锁', () => {
  const now = 1700000000000;
  let st = { count: 0, firstAt: now, lockedUntil: 0 };
  let r;
  for (let i = 0; i < 7; i++) { r = pol.recordFailure(st, now); st = r.state; }
  assert.equal(r.locked, false);
  assert.equal(st.count, 7);
  r = pol.recordFailure(st, now);       // 第 8 次
  assert.equal(r.locked, true);
  assert.equal(r.justLocked, true);
  assert.equal(pol.lockStatus(r.state, now).locked, true);
  // 15 分钟后解锁
  assert.equal(pol.lockStatus(r.state, now + 15 * 60 * 1000).locked, false);
});

test('失败锁定：锁定到期后计数清零，不会错一次又锁', () => {
  const now = 1700000000000;
  let st = { count: 0, firstAt: now, lockedUntil: 0 };
  let r;
  for (let i = 0; i < 8; i++) { r = pol.recordFailure(st, now); st = r.state; }
  assert.equal(r.locked, true);
  // 16 分钟后（已解锁）再错一次：应从 1 重新计，不立即再锁
  const later = now + 16 * 60 * 1000;
  r = pol.recordFailure(st, later);
  assert.equal(r.locked, false);
  assert.equal(r.state.count, 1);
});

test('失败锁定：登录成功清空计数', () => {
  assert.deepEqual(pol.clearFailures(), { count: 0, firstAt: 0, lockedUntil: 0 });
  assert.equal(pol.humanRemain(65000), '2 分钟');
  assert.equal(pol.humanRemain(30000), '30 秒');
});

test('会话：闲置超时与绝对有效期分别生效', () => {
  const now = Date.now();
  const fresh = { at: now - 1000, seenAt: now - 1000 };
  assert.equal(pol.sessionValid(fresh, now).ok, true);

  const idle = { at: now - 40 * 86400000, seenAt: now - 40 * 86400000 };
  assert.equal(pol.sessionValid(idle, now).reason, 'expired-idle');

  // 一直在用（seenAt 很新），但签发已超 180 天 → 仍然失效
  const old = { at: now - 200 * 86400000, seenAt: now - 1000 };
  assert.equal(pol.sessionValid(old, now).reason, 'expired-absolute');

  assert.equal(pol.sessionValid(null, now).ok, false);
});

/* ================================================================== */
/* 字段加密                                                            */
/* ================================================================== */

function tmpKeyFile() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-key-'));
  return path.join(dir, 'secret.key');
}

test('加密：同一明文两次加密结果不同（IV 随机），但都能解回原文', () => {
  const box = sb.createSecretBox({ envKey: crypto.randomBytes(32).toString('hex') });
  const a = box.encrypt('sk-live-abcdef123456');
  const b = box.encrypt('sk-live-abcdef123456');
  assert.notEqual(a, b);
  assert.ok(a.startsWith(sb.PREFIX));
  assert.equal(box.decrypt(a), 'sk-live-abcdef123456');
  assert.equal(box.decrypt(b), 'sk-live-abcdef123456');
});

test('加密：明文字段透传（老库不用迁移），空值不产生垃圾密文', () => {
  const box = sb.createSecretBox({ envKey: crypto.randomBytes(32).toString('hex') });
  assert.equal(box.decrypt('plain-old-value'), 'plain-old-value');
  assert.equal(box.encrypt(''), '');
  assert.equal(box.encrypt(null), '');
  assert.equal(box.decrypt(''), '');
});

test('加密：重复加密同一串不会二次包裹', () => {
  const box = sb.createSecretBox({ envKey: crypto.randomBytes(32).toString('hex') });
  const once = box.encrypt('v1');
  assert.equal(box.encrypt(once), once);
});

test('加密：密钥不对时解不出来，但不抛错、不拖垮整个租户', () => {
  const k1 = crypto.randomBytes(32).toString('hex');
  const k2 = crypto.randomBytes(32).toString('hex');
  const a = sb.createSecretBox({ envKey: k1 });
  const b = sb.createSecretBox({ envKey: k2, quiet: true });
  const enc = a.encrypt('secret-token');
  assert.equal(b.decrypt(enc), '');
  assert.ok(b.stats.failed >= 1);
  assert.ok(b.errors.length >= 1);
});

test('加密：密钥文件首次自动生成，权限不对外可读，二次读取稳定', () => {
  const f = tmpKeyFile();
  const box1 = sb.createSecretBox({ keyFile: f, envKey: '', quiet: true });
  assert.equal(box1.ready, true);
  assert.equal(box1.created, true);
  assert.ok(fs.existsSync(f));
  const mode = fs.statSync(f).mode & 0o777;
  if (process.platform !== 'win32') assert.equal(mode, 0o600);
  const enc = box1.encrypt('hello');
  const box2 = sb.createSecretBox({ keyFile: f, envKey: '', quiet: true });
  assert.equal(box2.created, false);
  assert.equal(box2.decrypt(enc), 'hello');
});

test('加密：环境变量优先于密钥文件', () => {
  const f = tmpKeyFile();
  const env = crypto.randomBytes(32).toString('hex');
  const box = sb.createSecretBox({ envKey: env, keyFile: f, quiet: true });
  assert.equal(box.source, 'env');
  assert.equal(fs.existsSync(f), false);   // 有 env 就不该再落盘
});

test('加密：改一个字符就解不开（GCM 完整性校验）', () => {
  const box = sb.createSecretBox({ envKey: crypto.randomBytes(32).toString('hex') });
  const enc = box.encrypt('important');
  const idx = enc.length - 3;
  const tampered = enc.slice(0, idx) + (enc[idx] === 'A' ? 'B' : 'A') + enc.slice(idx + 1);
  assert.equal(box.decrypt(tampered), '');
});

test('编解码器：只加密登记过的字段，其余原样，且不污染入参', () => {
  const box = sb.createSecretBox({ envKey: crypto.randomBytes(32).toString('hex') });
  const codec = sb.makeCodec(box);
  const row = { id: 'u1', username: 'demo', accessToken: 'tok-1', refreshToken: 'ref-1', nickname: '张三' };
  const enc = codec.encode('socialAccounts', row);
  assert.equal(row.accessToken, 'tok-1', '原对象不能被改');
  assert.ok(enc.accessToken.startsWith(sb.PREFIX));
  assert.equal(enc.nickname, '张三');

  const dec = codec.decode('socialAccounts', Object.assign({}, enc));
  assert.equal(dec.accessToken, 'tok-1');
  assert.equal(dec.refreshToken, 'ref-1');

  // 未登记的集合不动
  const other = codec.encode('liveTasks', { name: 'x', accessToken: 'y' });
  assert.equal(other.accessToken, 'y');
});

test('编解码器：settings 是单对象（不是数组），也要能加解密', () => {
  const box = sb.createSecretBox({ envKey: crypto.randomBytes(32).toString('hex') });
  const codec = sb.makeCodec(box);
  const s = { platformName: 'A', douyinClientSecret: 'sec-1', aiApiKey: 'sk-1', ttsApiKey: 'volc-key-1' };
  const enc = codec.encode('settings', s);
  assert.ok(enc.douyinClientSecret.startsWith(sb.PREFIX));
  assert.ok(enc.aiApiKey.startsWith(sb.PREFIX));
  assert.ok(enc.ttsApiKey.startsWith(sb.PREFIX), 'ttsApiKey 也必须落密文');
  assert.equal(enc.platformName, 'A');
  const dec = codec.decode('settings', Object.assign({}, enc));
  assert.equal(dec.douyinClientSecret, 'sec-1');
  assert.equal(dec.aiApiKey, 'sk-1');
  assert.equal(dec.ttsApiKey, 'volc-key-1');
});

test('加密白名单：ttsApiKey 已登记，老库明文值读出来不丢', () => {
  assert.ok(sb.SECRET_FIELDS.settings.includes('ttsApiKey'));
  const box = sb.createSecretBox({ envKey: crypto.randomBytes(32).toString('hex') });
  const codec = sb.makeCodec(box);
  const legacy = codec.decode('settings', { ttsApiKey: 'legacy-plain-key' });
  assert.equal(legacy.ttsApiKey, 'legacy-plain-key');
  const upgraded = codec.encode('settings', legacy);
  assert.ok(upgraded.ttsApiKey.startsWith(sb.PREFIX), '下次保存自动升级为密文');
});

/* ================================================================== */
/* 证书体检                                                            */
/* ================================================================== */

function makeSelfSigned(dir, cn, days = 365) {
  const keyPath = path.join(dir, 'privkey.pem');
  const certPath = path.join(dir, 'fullchain.pem');
  const { execFileSync } = require('child_process');
  const candidates = ['openssl', 'C:/Program Files/Git/usr/bin/openssl.exe', '/usr/bin/openssl'];
  let bin = null;
  for (const c of candidates) {
    try { execFileSync(c, ['version'], { stdio: 'ignore' }); bin = c; break; } catch (e) { /* next */ }
  }
  if (!bin) return null;
  execFileSync(bin, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', String(days),
    '-keyout', keyPath, '-out', certPath, '-subj', '/CN=' + cn,
    '-addext', 'subjectAltName=DNS:' + cn + ',DNS:localhost,IP:127.0.0.1'], { stdio: 'ignore' });
  return { certPath, keyPath, bin };
}

test('证书：文件不存在时给出可执行的签发建议，不抛错', () => {
  const r = certs.inspect({ certPath: path.join(os.tmpdir(), 'no-such-cert.pem'), domain: 'a.com' });
  assert.equal(r.exists, false);
  assert.equal(r.status, 'missing');
  assert.ok(r.advice.join(' ').includes('certbot'));
});

test('证书：自签能被识别，并提示浏览器会报不安全', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cert-'));
  const made = makeSelfSigned(dir, 'test.local');
  if (!made) return;    // 没有 openssl 的环境跳过
  const r = certs.inspect({ certPath: made.certPath, keyPath: made.keyPath, domain: 'test.local' });
  assert.equal(r.exists, true);
  assert.equal(r.selfSigned, true);
  assert.equal(r.status, 'selfSigned');
  assert.equal(r.keyMatches, true);
  assert.ok(r.daysLeft > 300);
  assert.ok(r.san.dns.includes('test.local'));
  assert.ok(r.san.ips.includes('127.0.0.1'));
  assert.ok(r.problems.join(' ').includes('自签'));
});

test('证书：域名不在 SAN 里要点出来（含通配符匹配）', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cert2-'));
  const made = makeSelfSigned(dir, 'test.local');
  if (!made) return;
  const bad = certs.inspect({ certPath: made.certPath, keyPath: made.keyPath, domain: 'other.com' });
  assert.equal(bad.domainCovered, false);
  const good = certs.inspect({ certPath: made.certPath, keyPath: made.keyPath, domain: 'localhost' });
  assert.equal(good.domainCovered, true);
});

test('证书：到期天数算得对，过期会进 expired', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omni-cert3-'));
  const made = makeSelfSigned(dir, 'test.local', 1);
  if (!made) return;
  const future = Date.now() + 3 * 86400000;
  const r = certs.inspect({ certPath: made.certPath, keyPath: made.keyPath, now: future });
  assert.equal(r.status, 'expired');
  assert.ok(r.daysLeft < 0);
});

test('证书：brief 输出一句话', () => {
  const r = certs.inspect({ certPath: path.join(os.tmpdir(), 'nope.pem') });
  assert.ok(certs.brief(r).includes('未找到证书'));
});

test('证书：SAN 解析兼容 DNS/IP 混排', () => {
  const p = certs.parseAltNames('DNS:a.com, DNS:*.a.com, IP Address:1.2.3.4, IP:5.6.7.8');
  assert.deepEqual(p.dns, ['a.com', '*.a.com']);
  assert.deepEqual(p.ips, ['1.2.3.4', '5.6.7.8']);
});

/* ================================================================== */
/* 对账口径                                                            */
/* ================================================================== */

const NOW = new Date('2026-12-01T12:00:00').getTime();
const sess = (id, task, start, endMs, platform) => ({
  id, taskId: 't' + id, task, platform: platform || '抖音',
  startedAt: start, endedAt: endMs ? new Date(new Date(start).getTime() + endMs).toISOString() : ''
});

test('计费折算：不足 1 分钟按 1 分钟，与 server 口径一致', () => {
  assert.deepEqual(billing.billable(10 * 1000), { minutes: 1, hours: 0.02 });
  assert.deepEqual(billing.billable(12 * 60 * 1000), { minutes: 12, hours: 0.2 });
  assert.deepEqual(billing.billable(60 * 60 * 1000), { minutes: 60, hours: 1 });
  assert.deepEqual(billing.billable(90 * 60 * 1000), { minutes: 90, hours: 1.5 });
});

test('对账：按日/按任务/按平台聚合，进行中的场次不计入已结算', () => {
  const st = billing.buildStatement({
    now: NOW,
    from: '2026-11-28', to: '2026-12-01',
    sessions: [
      sess('1', '晨间带货', '2026-11-28T09:00:00', 30 * 60000),
      sess('2', '晨间带货', '2026-11-28T20:00:00', 45 * 60000),
      sess('3', '夜间清仓', '2026-11-29T21:00:00', 60 * 60000, '快手'),
      sess('4', '正在播', '2026-12-01T11:00:00', 0)      // 进行中
    ]
  });
  assert.equal(st.summary.sessions, 4);
  assert.equal(st.summary.settledSessions, 3);
  assert.equal(st.summary.runningSessions, 1);
  assert.equal(st.summary.minutes, 135);
  assert.equal(st.summary.hours, 2.25);
  assert.equal(st.summary.avgMinutes, 45);

  const d28 = st.byDay.find(d => d.key === '2026-11-28');
  assert.equal(d28.sessions, 2);
  assert.equal(d28.minutes, 75);
  assert.equal(st.byPlatform.find(p => p.key === '快手').minutes, 60);
  assert.equal(st.byTask[0].key, '晨间带货');
  assert.equal(st.byTask[0].minutes, 75);
});

test('对账：账期外场次被排除，边界日当天计入', () => {
  const st = billing.buildStatement({
    now: NOW, from: '2026-11-29', to: '2026-11-29',
    sessions: [
      sess('1', 'A', '2026-11-28T23:00:00', 10 * 60000),
      sess('2', 'A', '2026-11-29T00:00:00', 10 * 60000),
      sess('3', 'A', '2026-11-29T23:59:00', 10 * 60000),
      sess('4', 'A', '2026-11-30T00:01:00', 10 * 60000)
    ]
  });
  assert.equal(st.summary.sessions, 2);
  assert.equal(st.summary.minutes, 20);
});

test('对账：流水按类型汇总收入/支出/净额', () => {
  const st = billing.buildStatement({
    now: NOW, from: '2026-11-01', to: '2026-12-01',
    sessions: [],
    ledgers: [
      { type: '直播时长', direction: '收入', amount: 10, createdAt: '2026-11-10T10:00:00' },
      { type: '直播时长', direction: '收入', amount: 5, createdAt: '2026-11-12T10:00:00' },
      { type: '直播时长', direction: '支出', amount: 0.2, createdAt: '2026-11-13T10:00:00' },
      { type: '算力', direction: '收入', amount: 1000, createdAt: '2026-11-13T10:00:00' }
    ]
  });
  const hours = st.ledger.find(l => l.type === '直播时长');
  assert.equal(hours.income, 15);
  assert.equal(hours.expense, 0.2);
  assert.equal(hours.net, 14.8);
  assert.equal(st.ledger.length, 2);   // 只有有笔数的类型出现在报表里
});

test('对账：卡密按产品统计发卡与核销，未核销量看全库', () => {
  const st = billing.buildStatement({
    now: NOW, from: '2026-11-01', to: '2026-12-01',
    cards: [
      { code: 'K1', product: '直播时长', quota: 10, status: '未使用', createdAt: '2026-11-05T10:00:00' },
      { code: 'K2', product: '直播时长', quota: 10, status: '已使用', createdAt: '2026-11-06T10:00:00' },
      { code: 'K3', product: '合成字数', quota: 5000, status: '未使用', createdAt: '2026-10-01T10:00:00' }
    ]
  });
  assert.equal(st.cards.issued, 2);
  assert.equal(st.cards.redeemed, 1);
  assert.equal(st.cards.unusedAll, 2);
  assert.equal(st.cards.unusedQuotaAll, 5010);
  const live = st.cards.byProduct.find(x => x.product === '直播时长');
  assert.equal(live.issued, 2);
  assert.equal(live.redeemedQuota, 10);
});

test('对账：异常项——0 分钟场、超 8 小时、进行中超 12 小时、任务已删除', () => {
  const st = billing.buildStatement({
    now: NOW, from: '2026-11-01', to: '2026-12-01',
    tasks: [{ id: 'tA' }],
    sessions: [
      { taskId: 'tA', task: '零场', startedAt: '2026-11-10T10:00:00', endedAt: '2026-11-10T10:00:01' },
      { taskId: 'tA', task: '长场', startedAt: '2026-11-11T00:00:00', endedAt: '2026-11-11T10:00:00' },
      { taskId: 'tZ', task: '已删任务', startedAt: '2026-11-12T10:00:00', endedAt: '2026-11-12T11:00:00' },
      { taskId: 'tA', task: '忘了关', startedAt: '2026-11-30T10:00:00', endedAt: '' }
    ]
  });
  const msgs = st.anomalies.map(a => a.msg).join(' | ');
  assert.ok(msgs.includes('0 分钟'));
  assert.ok(msgs.includes('8 小时'));
  assert.ok(msgs.includes('12 小时'));
  assert.ok(msgs.includes('已删除'));
});

test('对账：CSV 带 BOM、含四段以上、字段里的逗号被转义', () => {
  const st = billing.buildStatement({
    now: NOW, from: '2026-11-01', to: '2026-12-01',
    sessions: [sess('1', '带货,爆款', '2026-11-10T10:00:00', 30 * 60000)]
  });
  const csv = billing.toCSV(st);
  assert.ok(csv.startsWith('\ufeff'));
  assert.ok(csv.includes('【汇总】'));
  assert.ok(csv.includes('【场次明细】'));
  assert.ok(csv.includes('"带货,爆款"'));
  assert.equal(billing.csvCell('a"b'), '"a""b"');
});

test('对账：空数据不炸，各项为零', () => {
  const st = billing.buildStatement({ now: NOW });
  assert.equal(st.summary.sessions, 0);
  assert.equal(st.summary.hours, 0);
  assert.deepEqual(st.byDay, []);
  assert.ok(st.range.from && st.range.to);
});
