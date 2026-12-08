/**
* E+F 批竞品对照升级回归测试（2026-12-04）
* 覆盖：系统音色目录与筛选 / 变量改写向导 / 算力明细类型映射 / 声音再训练计数上限 /
* 按图生成降级 / 直播类型三分联动 / 企业实名认证审核流与脱敏
* 运行：node --test tests/competitor-ef.test.js（会临时拉起一个 server 实例，数据在 /tmp）
*/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn} = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const voicePresets = require(path.join(ROOT, 'lib/voice-presets'));
const ledgerTypes = require(path.join(ROOT, 'lib/ledger-types'));
const liveAi = require(path.join(ROOT, 'lib/live-ai'));
const realname = require(path.join(ROOT, 'lib/realname'));

/* ================= 纯函数单元测试 ================= */

test('E1 系统音色目录：量级、标签完整、筛选与映射', () => {
assert.ok(voicePresets.PRESETS.length >= 55, '预置音色应 ≥55，实际 ' + voicePresets.PRESETS.length);
for (const p of voicePresets.PRESETS) {
assert.ok(p.presetId && p.name && p.gender && p.language && p.dialect && p.style, '条目缺字段: ' + JSON.stringify(p));
}
// 幂等补齐
const list = [];
let n = 0;
const uid = () => 'id' + (++n);
const now = () => '2026-12-04T00:00:00Z';
assert.equal(voicePresets.ensurePresets(list, uid, now), voicePresets.PRESETS.length);
assert.equal(voicePresets.ensurePresets(list, uid, now), 0, '二次补齐应为 0');
// 筛选
assert.ok(voicePresets.filterVoices(list, { dialect: '广东'}).length >= 2);
assert.ok(voicePresets.filterVoices(list, { language: '英文'}).length >= 3);
assert.equal(voicePresets.filterVoices(list, { style: '方言音色'}).length, 18);
assert.equal(voicePresets.filterVoices(list, { source: 'clone'}).length, 0);
// 映射：有映射的返回厂商音色，无映射返回空（待通道映射）
const dhF1 = voicePresets.PRESET_BY_ID.get('pv-dh-f-01');
assert.equal(voicePresets.mappedVoiceId(dhF1, 'aliyun'), 'longxiaochun_v3');
const gdF = voicePresets.PRESET_BY_ID.get('pv-dy-gd-f');
assert.equal(voicePresets.mappedVoiceId(gdF, 'aliyun'), 'longjiaxin_v3');
const hbM = voicePresets.PRESET_BY_ID.get('pv-dy-hb-m');
assert.equal(voicePresets.mappedVoiceId(hbM, 'aliyun'), '');
assert.equal(voicePresets.isMapped(hbM), false);
// 语种/方言选项集
assert.ok(voicePresets.LANGUAGES.length >= 7);
assert.equal(voicePresets.DIALECTS.length, 17);
});

test('E3 明细类型映射：历史记录按事由推断，显式类型优先', () => {
const cases = [
[{ reason: '新用户试用赠送算力', direction: '收入'}, '赠送'],
[{ reason: '卡密兑换 XM-AB12-CD34', direction: '收入'}, '兑换'],
[{ reason: '位卡兑换 LIVE-2026-1001', direction: '收入'}, '兑换'],
[{ reason: '在线购买「标准包」(ORD123)', direction: '收入'}, '套餐购买'],
[{ reason: '平台调账', direction: '收入'}, '管理员调整'],
[{ reason: '兑换为余额', direction: '支出'}, '转入转出'],
[{ reason: '由算力兑换', direction: '收入'}, '转入转出'],
[{ reason: 'AI 话术生成', direction: '支出'}, '文本生成'],
[{ reason: 'AI 话术改写', direction: '支出'}, '文本生成'],
[{ reason: 'TTS 实时合成（aliyun · 计费 100 字符）', direction: '支出'}, '音频生成'],
[{ reason: '音频合成 标题（tts · 200 字符）', direction: '支出'}, '音频生成'],
[{ reason: '购买 2 个声音槽位', direction: '支出'}, '购买服务'],
[{ reason: '开播消耗（65 分钟）', direction: '支出'}, '自动扣除'],
[{ reason: '退款退还', direction: '收入'}, '退款'],
[{ reason: '随便什么', direction: '支出'}, '手动扣除'],
[{ reason: '随便什么', direction: '收入'}, '其他'],
[{ reason: '开播消耗（1 分钟）', direction: '支出', bizType: '手动扣除'}, '手动扣除'],
];
for (const [entry, want] of cases) {
assert.equal(ledgerTypes.inferBizType(entry), want, JSON.stringify(entry));
}
const list = cases.map(([e]) => e);
assert.equal(ledgerTypes.filterByBizType(list, '文本生成').length, 2);
assert.equal(ledgerTypes.filterByBizType(list, '全部').length, list.length);
});

test('E2 变量改写本地规则：分支、占位符、不重复包裹', async () => {
const product = { name: '夏季冰丝防晒衣', price: 79};
const src = '欢迎来到直播间，今天给大家带来夏季冰丝防晒衣，只要79元，赶紧点击下方小黄车，不要错过！';
const out = liveAi.variableRewriteLocal(src, { product});
assert.ok(out.branchCount >= 3, '应产生 ≥3 组分支，实际 ' + out.branchCount + '：' + out.content);
assert.ok(out.content.includes('{产品}'), '商品名应替换为 {产品}');
assert.ok(out.content.includes('{价格}元'), '价格应替换为 {价格}元');
assert.ok(!/\{\{[^{]*\}\}/.test(out.content), '不应出现嵌套花括号');
// 无模型通道时 variableRewriteWithAI 走本地并标注 source
const res = await liveAi.variableRewriteWithAI({ text: src, product, ai: { configured: () => false, chat: async () => null}});
assert.equal(res.source, 'local');
assert.ok(res.branchCount >= 3);
});

test('F7 实名认证校验与脱敏', () => {
const good = {
enterpriseName: '成都智讯科技有限公司', industry: '通用电商', creditCode: '91510100MA6C12345X',
address: '四川省成都市武侯区', detailAddress: '天府大道 88 号', contactName: '张三',
contactPhone: '13812345678', contactIdCard: '510101199001011234',
brandNames: '智讯云播，云播助手', promise: true,
};
const v = realname.validateSubmission(good);
assert.equal(v.ok, true, v.errors.join('；'));
assert.deepEqual(v.clean.brandNames, ['智讯云播', '云播助手']);

const bad = realname.validateSubmission({...good, creditCode: '123', contactPhone: '12345', contactIdCard: 'abc', promise: false, brandNames: ''});
assert.equal(bad.ok, false);
assert.ok(bad.errors.length >= 4);

assert.equal(realname.maskIdCard('510101199001011234'), '510101********1234');
assert.equal(realname.maskPhone('13812345678'), '138****5678');
assert.equal(realname.normalizeBrands('a,b,c,d,e,f,g,h,i,j').length, 9, '品牌最多 9 个');

const view = realname.publicView({...good, status: '审核中'});
assert.ok(!JSON.stringify(view).includes('510101199001011234'), '对外视图不得含证件号明文');
assert.ok(!JSON.stringify(view).includes('13812345678'), '对外视图不得含手机号明文');

const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
assert.equal(realname.checkLicense(png1x1).ok, true);
assert.equal(realname.checkLicense('data:text/plain;base64,aGk=').ok, false);
assert.equal(realname.checkLicense('data:image/png;base64,' + 'A'.repeat(7 * 1024 * 1024)).ok, false, '超过 5MB 应拒绝');
});

/* ================= 集成测试（拉起 server） ================= */

const PORT = 19500 + (process.pid % 400);
const BASE = 'http://127.0.0.1:' + PORT;
const PW_ADMIN = 'Zx9#Qw7!mK2$vL';
const PW_TENANT = 'Hg8@Rt5!pN3#wQ';

let child = null;
let dataDir = '';
let platToken = '';
let tenantToken = '';

async function req(p, { method = 'GET', token = '', body} = {}) {
const r = await fetch(BASE + p, {
method,
headers: { 'Content-Type': 'application/json',...(token? { Authorization: 'Bearer ' + token}: {})},
body: body? JSON.stringify(body): undefined,
});
const j = await r.json().catch(() => ({}));
return { status: r.status, j, data: j.data};
}

async function waitHealth() {
for (let i = 0; i < 60; i++) {
try { const r = await fetch(BASE + '/api/health'); if (r.ok) return;} catch (e) { /* not up */}
await new Promise((res) => setTimeout(res, 250));
}
throw new Error('server 未启动');
}

async function login(username, password) {
const r = await req('/api/login', { method: 'POST', body: { username, password}});
assert.equal(r.j.code, 200, 'login 失败: ' + JSON.stringify(r.j));
return r.data.token;
}

async function act(token, action, body) {
return req('/api/action/' + action, { method: 'POST', token, body});
}

async function bootstrap(token) {
const r = await req('/api/bootstrap', { token});
assert.equal(r.j.code, 200, 'bootstrap 失败');
return r.data;
}

const TINY_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';

test.before(async () => {
dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-ef-test-'));
child = spawn(process.execPath, ['server.js'], {
cwd: ROOT,
env: {...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1'},
stdio: ['ignore', 'pipe', 'pipe'],
});
child.stderr.on('data', () => {});
await waitHealth();
platToken = await login('admin', '123456');
const cp = await req('/api/change-password', { method: 'POST', token: platToken, body: { oldPassword: '123456', newPassword: PW_ADMIN}});
assert.equal(cp.j.code, 200, '改密失败');
const reg = await req('/api/register', { method: 'POST', body: { companyName: 'EF测试企业', username: 'eftenant1', password: PW_TENANT}});
assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
tenantToken = reg.data.token;
});

test.after(() => {
if (child) child.kill('SIGKILL');
if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true});
});

test('E1 新租户开箱即有系统音色目录，能力接口返回语种/方言', async () => {
const db = await bootstrap(tenantToken);
const presets = (db.voiceClones || []).filter((v) => v.presetId);
assert.ok(presets.length >= 55, '预置音色应 ≥55，实际 ' + presets.length);
assert.ok(presets.every((v) => v.engine === '系统内置' && v.language && v.dialect && v.style));
const cap = await req('/api/voice/capabilities', { token: tenantToken});
assert.equal(cap.j.code, 200);
assert.equal(cap.data.dialects.length, 17);
assert.ok(cap.data.languages.length >= 7);
assert.ok(cap.data.presetTotal >= 55);
});

test('E1 未映射音色试听诚实降级（暂不可试听，不冒充合成）', async () => {
const db = await bootstrap(tenantToken);
const unmapped = (db.voiceClones || []).find((v) => v.presetId === 'pv-dy-gd-f');
assert.ok(unmapped, '应有粤语预置音色');
const r = await act(tenantToken, 'previewVoice', { id: unmapped.id, text: '欢迎来到直播间'});
assert.equal(r.j.code, 200, JSON.stringify(r.j));
assert.equal(r.data.mode, 'text-only');
assert.equal(r.data.mapped, false);
assert.ok(String(r.data.reason).includes('暂不可试听'));
assert.ok(!/待通道映射|配置|服务商/.test(String(r.data.reason)), '租户文案不得带配置细节');
});

test('E4 再训练：计数落库、15 次上限、预置音色拒绝', async () => {
// 先克隆一个演示音色
const tr = await act(tenantToken, 'trainVoice', { name: '再训练测试音色', sampleDataUrl: TINY_WAV, sampleExt: 'wav', sampleSeconds: 8});
assert.equal(tr.j.code, 200, 'trainVoice 失败: ' + JSON.stringify(tr.j));
const vid = tr.data.item.id;
assert.equal(tr.data.item.trainCount, 0);

const r1 = await act(tenantToken, 'retrainVoice', { id: vid, sampleDataUrl: TINY_WAV, sampleExt: 'wav', sampleSeconds: 9});
assert.equal(r1.j.code, 200, JSON.stringify(r1.j));
assert.equal(r1.data.trainCount, 1);
assert.equal(r1.data.mode, 'demo', '无真实通道应为本地建档');
assert.ok(String(r1.data.notice).includes('样本已记录'), '再训练须给出中性结果文案');
assert.ok(!/演示模式|配置/.test(String(r1.data.notice)), '租户文案不得带演示/配置字样');

// 刷满到 15 次
for (let i = 2; i <= 15; i++) {
const r = await act(tenantToken, 'retrainVoice', { id: vid, sampleDataUrl: TINY_WAV, sampleExt: 'wav', sampleSeconds: 9});
assert.equal(r.j.code, 200, '第 ' + i + ' 次应成功');
assert.equal(r.data.trainCount, i);
}
const over = await act(tenantToken, 'retrainVoice', { id: vid, sampleDataUrl: TINY_WAV, sampleExt: 'wav'});
assert.notEqual(over.j.code, 200, '第 16 次应被拒绝');
assert.ok(JSON.stringify(over.j).includes('上限'));

// 计数落库可读回
const db = await bootstrap(tenantToken);
const saved = (db.voiceClones || []).find((v) => v.id === vid);
assert.equal(saved.trainCount, 15);
assert.equal(saved.samples.length, 16, '样本历史 = 首次 1 + 再训练 15');

// 预置音色不可再训练
const preset = (db.voiceClones || []).find((v) => v.presetId);
const bad = await act(tenantToken, 'retrainVoice', { id: preset.id, sampleDataUrl: TINY_WAV, sampleExt: 'wav'});
assert.notEqual(bad.j.code, 200);
});

test('E2 变量改写向导：扣费、分支、预览示例、明细类型', async () => {
const before = await bootstrap(tenantToken);
const balBefore = (before.ledgers || []).filter((l) => l.type === '算力').reduce((s, l) => s + (l.direction === '收入'? Number(l.amount): -Number(l.amount)), 0);
const r = await act(tenantToken, 'variableRewrite', { text: '欢迎来到直播间，今天给大家带来夏季冰丝防晒衣，只要79元，赶紧点击下方小黄车，不要错过！'});
assert.equal(r.j.code, 200, JSON.stringify(r.j));
assert.ok(r.data.branchCount >= 2, '分支数应 ≥2');
assert.equal(r.data.examples.length, 3);
assert.ok(r.data.examples.every((e) =>!e.includes('{')), '预览示例应已抽掉花括号');
const after = await bootstrap(tenantToken);
const balAfter = (after.ledgers || []).filter((l) => l.type === '算力').reduce((s, l) => s + (l.direction === '收入'? Number(l.amount): -Number(l.amount)), 0);
assert.equal(balBefore - balAfter, 3, '应扣 3 算力');
const entry = (after.ledgers || []).find((l) => l.reason === '话术变量化改写');
assert.ok(entry && entry.bizType === '文本生成', '明细变更类型应为文本生成');
// bootstrap 所有账本都带 bizType（含试用赠送）
assert.ok((after.ledgers || []).every((l) => l.bizType), 'bootstrap 账本应全部带 bizType');
assert.ok((after.ledgers || []).some((l) => l.bizType === '赠送'), '试用赠送应标注赠送');
});

test('F5 按图生成：无通道诚实降级、张数校验', async () => {
const none = await act(tenantToken, 'generateScriptFromImages', { images: []});
assert.notEqual(none.j.code, 200, '0 张图应报错');
const many = await act(tenantToken, 'generateScriptFromImages', { images: Array(7).fill(TINY_PNG)});
assert.notEqual(many.j.code, 200, '7 张图应报错');
const r = await act(tenantToken, 'generateScriptFromImages', { images: [TINY_PNG, TINY_PNG], product: '冰丝防晒衣', price: '79元'});
assert.equal(r.j.code, 200, JSON.stringify(r.j));
assert.equal(r.data.visionUsed, false, '无模型通道不应声称用了视觉');
assert.equal(r.data.degraded, true);
assert.ok(String(r.data.content || '').length > 30, '降级后仍应有文字话术');
assert.ok(String(r.data.notice).includes('图片内容未参与生成'), '降级须明示');
});

test('F6 直播类型三分：团购模板出稿、普通无商品、旧任务默认带货', async () => {
// 团购：无话术时按团购模板生成，含门店地址/营业时间
const gb = await act(tenantToken, 'saveLiveTask', {
name: '团购测试任务', platform: '抖音', liveType: '团购',
groupBuy: { couponNote: '凭核销码到店使用', storeAddress: '春熙路 88 号', businessHours: '每天 10:00–22:00'},
});
assert.equal(gb.j.code, 200, JSON.stringify(gb.j));
const gbText = (gb.data.item.stream || []).map((s) => s.text).join('');
assert.ok(gbText.includes('春熙路 88 号'), '团购话术应含门店地址');
assert.ok(gbText.includes('10:00'), '团购话术应含营业时间');
assert.ok(gbText.includes('核销码'), '团购话术应含核销说明');
assert.equal(gb.data.item.liveType, '团购');

// 普通：无商品也能建，话术不带小黄车
const nm = await act(tenantToken, 'saveLiveTask', { name: '普通聊天任务', platform: '抖音', liveType: '普通'});
assert.equal(nm.j.code, 200, JSON.stringify(nm.j));
const nmText = (nm.data.item.stream || []).map((s) => s.text).join('');
assert.ok(nmText.length > 20);
assert.ok(!nmText.includes('小黄车'), '普通直播话术不应出现小黄车');

// 旧任务兼容：不带 liveType 保存后视图默认带货并标注
const legacy = await act(tenantToken, 'saveLiveTask', { name: '旧式任务', platform: '抖音', streamText: '欢迎来到直播间，今天聊聊好物。'});
assert.equal(legacy.j.code, 200, JSON.stringify(legacy.j));
assert.equal(legacy.data.view.liveType, '带货');

// 带货：价格机制进话术
const goods = await act(tenantToken, 'saveLiveTask', {
name: '带货测试任务', platform: '抖音', liveType: '带货', priceMechanism: '买一送一',
});
assert.equal(goods.j.code, 200, JSON.stringify(goods.j));
const goodsText = (goods.data.item.stream || []).map((s) => s.text).join('');
assert.ok(goodsText.includes('买一送一'), '带货话术应含价格机制');
});

test('F7 实名认证：提交→脱敏→平台审核→状态可见；租户无权审核', async () => {
const submit = await act(tenantToken, 'submitRealNameAuth', {
enterpriseName: '成都智讯科技有限公司', industry: '通用电商', creditCode: '91510100MA6C12345X',
licenseDataUrl: TINY_PNG, address: '四川省成都市武侯区', detailAddress: '天府大道 88 号',
contactName: '张三', contactPhone: '13812345678', contactIdCard: '510101199001011234',
brandNames: '智讯云播', promise: true,
});
assert.equal(submit.j.code, 200, JSON.stringify(submit.j));
assert.equal(submit.data.auth.status, '审核中');
assert.ok(!JSON.stringify(submit.data).includes('510101199001011234'), '提交响应不得含证件号明文');

const db = await bootstrap(tenantToken);
assert.equal(db.realNameAuth.status, '审核中');
assert.ok(!JSON.stringify(db.realNameAuth).includes('510101199001011234'), 'bootstrap 不得含证件号明文');
assert.ok(String(db.realNameAuth.contactIdCard).includes('*'), '证件号应脱敏');

const exp = await act(tenantToken, 'exportAll', {});
assert.ok(!JSON.stringify(exp.data || {}).includes('510101199001011234'), '导出不得含证件号明文');

// 租户无权审核
const denied = await act(tenantToken, 'reviewRealNameAuth', { tenantId: 'x', decision: '通过'});
assert.notEqual(denied.j.code, 200, '租户审核应被拒');

// 平台列表可见且脱敏
const list = await act(platToken, 'listRealNameAuth', {});
assert.equal(list.j.code, 200, JSON.stringify(list.j));
const mine = (list.data.list || []).find((x) => x.enterpriseName === '成都智讯科技有限公司');
assert.ok(mine, '平台应看到待审商户');
assert.ok(!JSON.stringify(mine).includes('510101199001011234'));

// 驳回必须带原因
const noReason = await act(platToken, 'reviewRealNameAuth', { tenantId: mine.tenantId, decision: '驳回'});
assert.notEqual(noReason.j.code, 200);

// 驳回后商户可见状态与原因
const rej = await act(platToken, 'reviewRealNameAuth', { tenantId: mine.tenantId, decision: '驳回', reason: '营业执照与企业名称不一致'});
assert.equal(rej.j.code, 200, JSON.stringify(rej.j));
const afterRej = await act(tenantToken, 'getRealNameAuth', {});
assert.equal(afterRej.data.auth.status, '已驳回');
assert.equal(afterRej.data.auth.reviewReason, '营业执照与企业名称不一致');

// 重新提交 → 通过
const resub = await act(tenantToken, 'submitRealNameAuth', {
enterpriseName: '成都智讯科技有限公司', industry: '通用电商', creditCode: '91510100MA6C12345X',
address: '四川省成都市武侯区', detailAddress: '天府大道 88 号',
contactName: '张三', contactPhone: '13812345678', contactIdCard: '510101199001011234',
brandNames: '智讯云播', promise: true,
});
assert.equal(resub.j.code, 200, '重新提交应沿用已传执照: ' + JSON.stringify(resub.j));
const pass = await act(platToken, 'reviewRealNameAuth', { tenantId: mine.tenantId, decision: '通过'});
assert.equal(pass.j.code, 200);
const final = await act(tenantToken, 'getRealNameAuth', {});
assert.equal(final.data.auth.status, '已认证');
assert.equal(final.data.required, false, '强制开关默认关');
});
