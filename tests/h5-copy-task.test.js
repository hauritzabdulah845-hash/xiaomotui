/**
* H5 v2.6 P0-1：新增直播任务支持复制已有任务（对标小魔推 V8.0.4）
*
* 覆盖：
* 1. 静态：新建任务抽屉含 直接新增 / 复制已有任务 切换、源任务选择器、
* 空状态、两句校验文案（请选择要复制的源任务 / 请填写任务名称）、
* 名称自动加（副本）且 maxlength=30、复制落到当前直播位（seatId）
* 2. 单元：从 h5.js 抽取 buildCopyTaskDraft / copyTaskName 纯函数并验证
* 复制字段齐全、不含 id/status/创建时间、stream 深拷贝、名称加（副本）且截断到 30 字
* 3. 集成：源任务在直播位 A，复制后 saveLiveTask 生成新 id、落在直播位 B、
* 状态为未开播、类型/话术/音色/互动规则一致，源任务不变
*
* 运行：node --test tests/h5-copy-task.test.js
*/
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn} = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 20300 + (process.pid % 200);
const BASE = 'http://127.0.0.1:' + PORT;

/* -------------------- 抽取 h5.js 中的纯函数 -------------------- */

function extractFn(src, name) {
const start = src.indexOf('function ' + name + '(');
assert.ok(start >= 0, 'h5.js 缺少 ' + name);
let i = src.indexOf('{', start);
let depth = 0;
for (; i < src.length; i++) {
if (src[i] === '{') depth++;
else if (src[i] === '}') {
depth--;
if (depth === 0) { i++; break;}
}
}
return src.slice(start, i);
}

function loadCopyHelpers() {
const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
const code = extractFn(h5, 'copyTaskName') + '\n' + extractFn(h5, 'buildCopyTaskDraft');
return new Function(code + '; return { buildCopyTaskDraft, copyTaskName};')();
}

/* -------------------- 1. 静态 -------------------- */

test('H5 复制任务静态：新建抽屉含直接新增 / 复制已有任务切换与源任务选择器', () => {
const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
assert.ok(h5.includes('function buildCopyTaskDraft('), '应定义 buildCopyTaskDraft');
assert.ok(h5.includes('function openTaskEditorSheet(task, opts)'), 'openTaskEditorSheet 应接受 opts');
assert.ok(h5.includes('id="tkModeDirect"') && h5.includes('直接新增'), '应有直接新增切换');
assert.ok(h5.includes('id="tkModeCopy"') && h5.includes('复制已有任务'), '应有复制已有任务切换');
assert.ok(h5.includes('id="tkCopySource"'), '复制模式应有源任务选择器');
assert.ok(h5.includes('请选择要复制的源任务'), '应有未选源任务校验文案');
assert.ok(h5.includes('请填写任务名称'), '应有空名称校验文案');
assert.ok(h5.includes('（副本）'), '复制名称应自动加（副本）');
assert.ok(h5.includes('maxlength="30"'), '任务名称应限制最多 30 字');
assert.ok(h5.includes('暂无可复制的任务，先新建一个任务'), '无任务时应有空状态');
assert.ok(h5.includes('seatId: currentSeatId'), '复制的任务应落在当前选中直播位下');
assert.ok(h5.includes('function seatNameForTask('), '源任务选项应按直播位名标注');
});

/* -------------------- 2. 单元：buildCopyTaskDraft -------------------- */

test('复制名称：加（副本），总长超 30 字时截断源名保住后缀', () => {
const { copyTaskName} = loadCopyHelpers();
assert.equal(copyTaskName('团购专场'), '团购专场（副本）');
assert.equal(copyTaskName(''), '未命名开播任务（副本）');
const long = '团购专场'.repeat(10); // 40 字，远超 30 字上限
const named = copyTaskName(long);
assert.equal(named.length, 30, '复制后名称不应超过 30 字');
assert.ok(named.endsWith('（副本）'), '截断后仍应保留（副本）后缀');
});

test('buildCopyTaskDraft：复制类型/话术/音色/互动规则，不复制 id/状态/创建时间', () => {
const { buildCopyTaskDraft} = loadCopyHelpers();
const source = {
id: 'src-1', status: '直播中', createdAt: '2026-12-01T00:00:00.000Z',
name: '团购专场 · 火锅套餐', seatId: 'seat-a', platform: '抖音', liveType: '团购',
priceMechanism: '买一送一', cartLink: 'https://example.com/cart',
groupBuy: { couponNote: '凭核销码到店使用', storeAddress: '春熙路 88 号', businessHours: '10:00-22:00'},
language: '中文', dialect: '四川', productId: 'prod-1', customerPrompt: '语气热情干脆',
stream: [{ name: '开场', text: '欢迎来到直播间'}, { name: '卖点', text: '源头直发'}],
audio: { mode: '1', hostRatio: 45, hostPoolId: 'pool-h', auxPoolId: 'pool-a', remixPoolId: '', polyphoneRules: '重=chong2'},
voice: { anchor: 'voice-1', partners: ['voice-2'], rotateMinutes: 15},
tellTime: { enabled: true, style: '简洁', quietStart: '23:00', quietEnd: '08:00', withOnline: true},
insert: { enabled: true, idleSeconds: 120, maxPerHour: 15},
schedule: { enabled: true, dailyStart: '09:00', dailyStop: '23:00'},
semiAutoReply: true,
};
const draft = buildCopyTaskDraft(source, 'seat-b');
assert.equal(draft.name, '团购专场 · 火锅套餐（副本）');
assert.equal(draft.seatId, 'seat-b', '应落在当前选中直播位，而不是源任务的直播位');
assert.equal(draft.id, undefined, '不应复制 id');
assert.equal(draft.status, undefined, '不应复制状态');
assert.equal(draft.createdAt, undefined, '不应复制创建时间');
assert.equal(draft.liveType, '团购');
assert.equal(draft.platform, '抖音');
assert.equal(draft.productId, 'prod-1');
assert.equal(draft.customerPrompt, '语气热情干脆');
assert.equal(draft.audio.mode, '1');
assert.equal(draft.audio.hostRatio, 45);
assert.equal(draft.audio.hostPoolId, 'pool-h');
assert.equal(draft.audio.polyphoneRules, '重=chong2');
assert.equal(draft.voice.anchor, 'voice-1');
assert.equal(draft.tellTime.style, '简洁');
assert.equal(draft.insert.idleSeconds, 120);
assert.equal(draft.schedule.dailyStart, '09:00');
assert.equal(draft.groupBuy.storeAddress, '春熙路 88 号');
assert.equal(draft.semiAutoReply, true);

// stream 必须是深拷贝：改副本不应改源任务
draft.stream[0].text = '改过的文案';
draft.groupBuy.couponNote = '改过的核销说明';
assert.equal(source.stream[0].text, '欢迎来到直播间', '改副本话术不应改源任务');
assert.equal(source.groupBuy.couponNote, '凭核销码到店使用', '改副本团购字段不应改源任务');
});

test('buildCopyTaskDraft：源任务为空返回 null，缺失字段走默认值', () => {
const { buildCopyTaskDraft} = loadCopyHelpers();
assert.equal(buildCopyTaskDraft(null, 'seat-b'), null);
const draft = buildCopyTaskDraft({ name: '只有名字'}, 'seat-b');
assert.equal(draft.name, '只有名字（副本）');
assert.equal(draft.platform, '抖音');
assert.equal(draft.liveType, '带货');
assert.equal(draft.audio.mode, '5');
assert.equal(draft.stream.length, 0);
});

/* -------------------- 3. 集成：复制落到另一直播位 -------------------- */

let child = null;
let dataDir = '';
let tenantToken = '';
let tenantId = '';
let adminToken = '';

async function req(p, opts = {}) {
const r = await fetch(BASE + p, {
method: opts.method || 'GET',
headers: { 'Content-Type': 'application/json',...(opts.token? { Authorization: 'Bearer ' + opts.token}: {})},
body: opts.body? JSON.stringify(opts.body): undefined,
});
const j = await r.json().catch(() => ({}));
return { j, data: j.data};
}

async function waitHealth() {
for (let i = 0; i < 40; i++) {
try {
const r = await fetch(BASE + '/api/health');
if (r.status === 200) return;
} catch (e) { /* retry */}
await new Promise((res) => setTimeout(res, 200));
}
throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-copy-task-test-'));
child = spawn(process.execPath, ['server.js'], {
cwd: ROOT,
env: {...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1'},
stdio: ['ignore', 'pipe', 'pipe'],
});
child.stderr.on('data', () => {});
await waitHealth();
// 平台超管登录（首登改密），后面给测试租户补算力买第二个直播位
const adm = await req('/api/login', { method: 'POST', body: { username: 'admin', password: '123456'}});
assert.equal(adm.j.code, 200, 'admin 登录失败: ' + JSON.stringify(adm.j));
adminToken = adm.data.token;
if (adm.data.mustChangePassword) {
await req('/api/change-password', { method: 'POST', token: adminToken, body: { oldPassword: '123456', newPassword: 'Adm!n2026xYz9'}});
const relogin = await req('/api/login', { method: 'POST', body: { username: 'admin', password: 'Adm!n2026xYz9'}});
adminToken = relogin.data.token;
}
const r = await req('/api/register', { method: 'POST', body: { companyName: '复制任务测试企业', username: 'copytask1', password: 'Kx9!mP4#qL7$vR'}});
assert.equal(r.j.code, 200, '注册失败: ' + JSON.stringify(r.j));
tenantToken = r.data.token;
tenantId = r.data.tenant.id;
});

test.after(() => {
if (child) child.kill('SIGKILL');
if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true});
});

test('集成：复制任务生成新 id、落在另一直播位、源任务不变', async () => {
const boot = await req('/api/bootstrap', { token: tenantToken});
assert.equal(boot.j.code, 200);
const seatA = (boot.data.liveSeats || [])[0];
assert.ok(seatA, '新企业应自带一个直播位');

// 源任务建在直播位 A
const src = await req('/api/action/saveLiveTask', {
method: 'POST', token: tenantToken,
body: {
name: '团购专场 · 火锅套餐', seatId: seatA.id, platform: '抖音', liveType: '团购',
priceMechanism: '买一送一', cartLink: 'https://example.com/cart',
groupBuy: { couponNote: '凭核销码到店使用', storeAddress: '春熙路 88 号', businessHours: '10:00-22:00'},
language: '中文', dialect: '四川', customerPrompt: '语气热情干脆',
streamText: '欢迎来到直播间，今天给大家讲火锅套餐。\n源头直发，拍下立享专属福利价。',
audio: { mode: '1', hostRatio: 45, hostPoolId: '', auxPoolId: '', remixPoolId: '', polyphoneRules: ''},
voice: { anchor: '', partners: [], rotateMinutes: 15},
tellTime: { enabled: true, style: '简洁', quietStart: '23:00', quietEnd: '08:00', withOnline: true},
insert: { enabled: true, idleSeconds: 120, maxPerHour: 15},
schedule: { enabled: true, dailyStart: '09:00', dailyStop: '23:00'},
semiAutoReply: true,
},
});
assert.equal(src.j.code, 200, '建源任务失败: ' + JSON.stringify(src.j));
const source = src.data.item;
assert.equal(source.seatId, seatA.id, '源任务应落在直播位 A');
assert.equal(source.status, '未开播');
assert.equal(source.liveType, '团购');

// 再买一个直播位作为复制目标：试用只送 50 算力，先由平台补 500（模拟充值后购买）
const grant = await req('/api/platform/grant', { method: 'POST', token: adminToken, body: { tenantId, grants: { compute: 500}, reason: '回归测试补算力'}});
assert.equal(grant.j.code, 200, '平台补算力失败: ' + JSON.stringify(grant.j));
const buy = await req('/api/action/purchaseLiveSeat', { method: 'POST', token: tenantToken, body: { count: 1}});
assert.equal(buy.j.code, 200, '直购直播位失败: ' + JSON.stringify(buy.j));
const seatB = buy.data.item;
assert.notEqual(seatB.id, seatA.id);

// 客户端复制行为：按 buildCopyTaskDraft 的口径组装 payload（无 id，seatId 改为当前直播位 B）
const streamText = (source.stream || []).map((s) => '' + s.text).join('\n');
const copied = await req('/api/action/saveLiveTask', {
method: 'POST', token: tenantToken,
body: {
name: source.name + '（副本）', seatId: seatB.id, platform: source.platform, liveType: source.liveType,
priceMechanism: source.priceMechanism, cartLink: source.cartLink,
groupBuy: source.groupBuy, language: source.language, dialect: source.dialect,
productId: source.productId || '', customerPrompt: source.customerPrompt,
streamText,
audio: source.audio, voice: source.voice, tellTime: source.tellTime,
insert: source.insert, schedule: source.schedule, semiAutoReply: source.semiAutoReply,
},
});
assert.equal(copied.j.code, 200, '复制保存失败: ' + JSON.stringify(copied.j));
const item = copied.data.item;
assert.notEqual(item.id, source.id, '复制应生成新 id');
assert.equal(item.name, '团购专场 · 火锅套餐（副本）');
assert.equal(item.seatId, seatB.id, '复制的任务应落在当前选中的直播位 B');
assert.equal(item.status, '未开播', '复制的任务应为未开播草稿');
assert.equal(item.liveType, '团购');
assert.equal(item.groupBuy.storeAddress, '春熙路 88 号');
assert.equal(item.audio.mode, '1');
assert.equal(item.insert.idleSeconds, 120);
assert.equal(item.schedule.dailyStart, '09:00');
assert.ok((item.stream || []).some((s) => String(s.text || '').includes('火锅套餐')), '复制的话术应保留源任务内容');

// 源任务不变
const after = await req('/api/bootstrap', { token: tenantToken});
const srcAfter = (after.data.liveTasks || []).find((t) => t.id === source.id);
assert.ok(srcAfter, '源任务应仍在');
assert.equal(srcAfter.name, '团购专场 · 火锅套餐');
assert.equal(srcAfter.seatId, seatA.id, '源任务的直播位不应被改动');
});
