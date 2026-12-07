/**
 * H5 v2.6 话术改写三项一起做（对标帮卖语音 / 星辰语音）：
 * P0-3 服务端自带话术改写模型（复用平台托管通道 + 如实标注来源）
 * P1-5 逐段改写 + 流式改写（SSE，流式不可用时诚实回落）
 * P2-5 碎片化组合改写（文本碎片池，首尾锁定）
 *
 * 覆盖：
 * 1. 静态：服务端三个新动作 + SSE 路由 + ai.chatStream，H5 逐段面板/碎片重组/模型状态
 * 2. 单元：describeRewrite（无 Key=本地、租户 Key=tenant、平台 Key=platform）、
 *    chatStream（无配置返回 null；不可达网关返回 null，不挂起）、
 *    splitScriptFragments / recombineFragments（首尾锁定、确定性、内容不丢、1 万字+）
 *    splitParasForRewrite / replaceParagraphInText（只改目标段）
 * 3. 集成：spawn 真实 server，rewriteModelStatus / rewriteParagraph（只改一段）/
 *    fragmentRecombine（首尾锁定）/ rewriteParagraphStream（无模型时 stream:false 诚实回落）
 *
 * 注意：本文件不含任何真实 API Key；平台通道用 ZX_AI_* 环境变量 + 假 Key 做配置解析测试，
 * 不发真实模型请求（chatStream 不可达网关用短超时验证回落）。
 *
 * 运行：node --test tests/script-rewrite-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = 20300 + (process.pid % 200);
const BASE = 'http://127.0.0.1:' + PORT;

const ai = require('../lib/ai');
const live = require('../lib/live-assist');

/* -------------------- 1. 静态 -------------------- */

test('静态：服务端有三个新动作 + SSE 流式路由，ai 有 chatStream', () => {
  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(srv.includes("case 'rewriteModelStatus'"), '应有 rewriteModelStatus');
  assert.ok(srv.includes("case 'rewriteParagraph'"), '应有 rewriteParagraph');
  assert.ok(srv.includes("case 'fragmentRecombine'"), '应有 fragmentRecombine');
  assert.ok(srv.includes("'/api/action/rewriteParagraphStream'"), '应有 SSE 流式路由');
  assert.ok(srv.includes('text/event-stream'), 'SSE 应设 text/event-stream');
  const aiSrc = fs.readFileSync(path.join(ROOT, 'lib/ai.js'), 'utf8');
  assert.ok(aiSrc.includes('async function chatStream('), 'ai.js 应有 chatStream');
  assert.ok(aiSrc.includes('function describeRewrite('), 'ai.js 应有 describeRewrite');
  assert.ok(aiSrc.includes('function hostedConfigured('), 'ai.js 应有 hostedConfigured');
  assert.ok(aiSrc.includes('平台托管模型'), '应有平台托管模型来源标注');
  assert.ok(aiSrc.includes('本地规则改写（未接模型）'), '应有本地规则改写来源标注');
  assert.ok(aiSrc.includes('/api/platform/hosted-keys'), '本地提示应指明平台托管密钥池入口');
});

test('静态：H5 有逐段改写面板、碎片重组、模型状态', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.ok(h5.includes('function splitParasForRewrite('), '应有 splitParasForRewrite');
  assert.ok(h5.includes('function replaceParagraphInText('), '应有 replaceParagraphInText');
  assert.ok(h5.includes('function rewriteParagraphStream('), '应有 rewriteParagraphStream');
  assert.ok(h5.includes('改写本段'), '每段应有“改写本段”按钮');
  assert.ok(h5.includes('碎片重组'), '应有碎片重组入口');
  assert.ok(h5.includes('锁定开场') && h5.includes('锁定收尾'), '碎片重组应有首尾锁定选项');
  assert.ok(h5.includes('rewriteModelStatus'), '应查询改写模型状态');
  assert.ok(h5.includes('用改写替换该段') && h5.includes('撤销'), '逐段改写应有替换/撤销');
  assert.ok(h5.includes('用重组结果替换全文'), '碎片重组应有替换全文');
});

/* -------------------- 2. 单元：P0-3 模型通道 -------------------- */

test('P0-3 describeRewrite：无 Key 时如实标注本地规则改写', () => {
  delete process.env.ZX_AI_PROVIDER; delete process.env.ZX_AI_API_KEY; delete process.env.ZX_AI_MODEL; delete process.env.ZX_AI_BASE_URL;
  const d = ai.describeRewrite({ aiProvider: 'local' });
  assert.equal(d.sourceMode, 'local');
  assert.equal(d.source, 'local');
  assert.equal(d.sourceLabel, '本地规则改写（未接模型）');
  assert.equal(d.hostedAvailable, false);
  assert.equal(d.configured, false);
  assert.ok(d.notice.includes('/api/platform/hosted-keys'), '本地提示应告诉平台超管去哪填 Key');
});

test('P0-3 describeRewrite：租户自配 Key 优先于平台池', () => {
  const d = ai.describeRewrite({ aiProvider: 'deepseek', aiBaseUrl: 'https://api.deepseek.com/v1', aiModel: 'deepseek-chat', aiApiKey: 'sk-tenant-fake' });
  assert.equal(d.sourceMode, 'tenant');
  assert.equal(d.sourceLabel, '租户自配模型');
  assert.equal(d.tenantConfigured, true);
});

test('P0-3 describeRewrite：租户未配时回落平台托管池（环境变量模拟）', () => {
  process.env.ZX_AI_PROVIDER = 'deepseek';
  process.env.ZX_AI_BASE_URL = 'https://api.deepseek.com/v1';
  process.env.ZX_AI_MODEL = 'deepseek-chat';
  process.env.ZX_AI_API_KEY = 'sk-platform-fake';
  try {
    const d = ai.describeRewrite({});
    assert.equal(d.sourceMode, 'platform');
    assert.equal(d.sourceLabel, '平台托管模型');
    assert.equal(d.hostedAvailable, true);
    assert.equal(d.model, 'deepseek-chat');
  } finally {
    delete process.env.ZX_AI_PROVIDER; delete process.env.ZX_AI_API_KEY; delete process.env.ZX_AI_MODEL; delete process.env.ZX_AI_BASE_URL;
  }
});

test('P0-3 chatStream：无配置返回 null，不挂起', async () => {
  delete process.env.ZX_AI_PROVIDER; delete process.env.ZX_AI_API_KEY;
  const out = await ai.chatStream({ system: 'x', user: 'y', settings: { aiProvider: 'local' } });
  assert.equal(out, null);
});

test('P0-3 chatStream：网关不可达时返回 null（短超时，不发真实请求）', async () => {
  const out = await ai.chatStream({
    system: 'x', user: 'y', timeout: 1500,
    settings: { aiProvider: 'deepseek', aiBaseUrl: 'http://127.0.0.1:1', aiModel: 'deepseek-chat', aiApiKey: 'sk-fake' },
  });
  assert.equal(out, null, '不可达网关应回落 null 而不是抛错');
});

/* -------------------- 2. 单元：P2-5 碎片 -------------------- */

test('P2-5 splitScriptFragments：首尾默认锁定，中间段不锁定', () => {
  const frags = live.splitScriptFragments('开场留人话。\n\n卖点一。\n\n卖点二。\n\n收尾引导话。');
  assert.equal(frags.length, 4);
  assert.equal(frags[0].role, 'head'); assert.equal(frags[0].locked, true);
  assert.equal(frags[3].role, 'tail'); assert.equal(frags[3].locked, true);
  assert.equal(frags[1].locked, false); assert.equal(frags[2].locked, false);
  assert.deepEqual(frags.map((f) => f.key), ['f1', 'f2', 'f3', 'f4']);
});

test('P2-5 recombineFragments：首尾不动、中间打乱、确定性、内容不丢', () => {
  const frags = live.splitScriptFragments('开场留人话。\n\n卖点一。\n\n卖点二。\n\n卖点三。\n\n收尾引导话。');
  const r1 = live.recombineFragments(frags, { seed: 's1' });
  const r2 = live.recombineFragments(frags, { seed: 's1' });
  assert.deepEqual(r1.order, r2.order, '同 seed 应同顺序');
  assert.equal(r1.fragments[0].key, 'f1', '开场应锁定在首位');
  assert.equal(r1.fragments[r1.fragments.length - 1].key, 'f5', '收尾应锁定在末位');
  assert.equal(r1.fragments.length, 5);
  for (const t of ['开场留人话', '卖点一', '卖点二', '卖点三', '收尾引导话']) assert.ok(r1.text.includes(t), '重组不应丢内容：' + t);
  const r3 = live.recombineFragments(frags, { seed: 's2' });
  assert.notDeepEqual(r1.order, r3.order, '不同 seed 应有不同顺序（中间段足够多时）');
});

test('P2-5 recombineFragments：lockHead/lockTail 可关闭', () => {
  const frags = live.splitScriptFragments('开场。\n\nA。\n\nB。\n\n收尾。', { lockHead: false, lockTail: false });
  assert.equal(frags[0].locked, false);
  assert.equal(frags[3].locked, false);
  const r = live.recombineFragments(frags, { seed: 'x' });
  assert.equal(r.fragments.length, 4);
});

test('P2-5 长文案：1 万字+ 切分重组不丢字、首尾锁定', () => {
  const seg = '第SEG段讲解，核心卖点是品质可靠价格实惠，面料亲肤透气做工精细，欢迎进直播间了解详情，拍下立享专属福利价，支持七天无理由退换，喜欢的朋友点开下方小黄车查看规格参数，售后有保障放心购买，今天直播间专属优惠限时放送不要错过。';
  const long = Array.from({ length: 100 }, (_, i) => seg.replace('SEG', String(i + 1))).join('\n\n');
  assert.ok(long.length > 10000, '测试文案应超过 1 万字，实际 ' + long.length);
  const frags = live.splitScriptFragments(long);
  assert.equal(frags.length, 100);
  const r = live.recombineFragments(frags, { seed: 'long1' });
  assert.equal(r.text.length, long.length, '重组后总字数应不变');
  assert.equal(r.fragments[0].text, frags[0].text, '长文案开场应锁定');
  assert.equal(r.fragments[r.fragments.length - 1].text, frags[frags.length - 1].text, '长文案收尾应锁定');
  assert.ok(live.auditText(r.text), '重组后应可过合规自检');
});

/* -------------------- 2. 单元：P1-5 逐段（H5 纯函数） -------------------- */

function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'h5.js 缺少 ' + name);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(start, i);
}

function loadParaHelpers() {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const code = extractFn(h5, 'splitParasForRewrite') + '\n' + extractFn(h5, 'replaceParagraphInText');
  return new Function(code + '; return { splitParasForRewrite, replaceParagraphInText };')();
}

test('P1-5 splitParasForRewrite / replaceParagraphInText：只改目标段', () => {
  const { splitParasForRewrite, replaceParagraphInText } = loadParaHelpers();
  const text = '开场：欢迎来到直播间。\n\n卖点一：面料亲肤透气。\n\n卖点二：价格实惠只要79元。\n\n收尾：喜欢的点开小黄车。';
  const paras = splitParasForRewrite(text);
  assert.equal(paras.length, 4);
  const out = replaceParagraphInText(text, 1, '卖点一改写版：面料亲肤透气，上身不闷汗。');
  const outParas = splitParasForRewrite(out);
  assert.equal(outParas.length, 4);
  assert.equal(outParas[1], '卖点一改写版：面料亲肤透气，上身不闷汗。');
  assert.equal(outParas[0], paras[0], '第 1 段不应被改动');
  assert.equal(outParas[2], paras[2], '第 3 段不应被改动');
  assert.equal(outParas[3], paras[3], '第 4 段不应被改动');
  assert.equal(replaceParagraphInText(text, 99, 'x'), text, '越界序号应原样返回');
  assert.deepEqual(splitParasForRewrite(''), []);
});

/* -------------------- 3. 集成：真实 server -------------------- */

let child = null;
let dataDir = '';
let tenantToken = '';

async function req(p, opts = {}) {
  const r = await fetch(BASE + p, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: 'Bearer ' + opts.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.status === 200) return; } catch (e) { /* retry */ }
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-rewrite-v26-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
  const r = await req('/api/register', { method: 'POST', body: { companyName: '改写测试企业', username: 'rewrite1', password: 'Kx9!mP4#qL7$vR' } });
  assert.equal(r.j.code, 200, '注册失败: ' + JSON.stringify(r.j));
  tenantToken = r.data.token;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

const SCRIPT = '开场：欢迎来到直播间，今天给大家讲防晒衣。\n\n卖点一：面料亲肤透气，夏天穿不闷汗。\n\n卖点二：价格实惠只要79元，拍下立享福利价。\n\n收尾：喜欢的点开下方小黄车，支持七天无理由退换。';

test('集成 P0-3：rewriteModelStatus 无 Key 时如实标注本地', async () => {
  const r = await req('/api/action/rewriteModelStatus', { method: 'POST', token: tenantToken, body: {} });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.equal(r.data.sourceMode, 'local');
  assert.equal(r.data.sourceLabel, '本地规则改写（未接模型）');
  assert.equal(r.data.hostedAvailable, false);
  assert.ok(String(r.data.notice).includes('/api/platform/hosted-keys'));
});

test('集成 P1-5：rewriteParagraph 只改目标段，其余段不动', async () => {
  const r = await req('/api/action/rewriteParagraph', {
    method: 'POST', token: tenantToken,
    body: { text: SCRIPT, paragraphIndex: 1, product: '防晒衣' },
  });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.equal(r.data.paragraphIndex, 1);
  assert.equal(r.data.paragraphCount, 4);
  assert.equal(r.data.source, 'local', '无模型时应标注本地');
  assert.equal(r.data.sourceLabel, '本地规则改写（未接模型）');
  const paras = String(r.data.fullText).split(/\n\s*\n/);
  assert.equal(paras.length, 4);
  assert.equal(paras[0], '开场：欢迎来到直播间，今天给大家讲防晒衣。');
  assert.equal(paras[2], '卖点二：价格实惠只要79元，拍下立享福利价。');
  assert.equal(paras[3], '收尾：喜欢的点开下方小黄车，支持七天无理由退换。');
  assert.ok(paras[1].includes('面料亲肤透气'), '改写段应保留原意');
  assert.ok(r.data.risk, '应返回合规自检');
});

test('集成 P1-5：rewriteParagraph 越界序号应明确报错', async () => {
  const r = await req('/api/action/rewriteParagraph', {
    method: 'POST', token: tenantToken,
    body: { text: SCRIPT, paragraphIndex: 9 },
  });
  assert.notEqual(r.j.code, 200, '越界不应成功');
  assert.ok(String(r.j.msg || '').includes('段落序号无效'));
});

test('集成 P2-5：fragmentRecombine 首尾锁定、内容不丢、合规', async () => {
  const r = await req('/api/action/fragmentRecombine', {
    method: 'POST', token: tenantToken,
    body: { text: SCRIPT, lockHead: true, lockTail: true, seed: 'test-seed-1' },
  });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.equal(r.data.fragmentCount, 4);
  assert.equal(r.data.fragments[0].role, 'head');
  assert.equal(r.data.fragments[3].role, 'tail');
  const outParas = String(r.data.text).split(/\n\s*\n/);
  assert.equal(outParas[0], '开场：欢迎来到直播间，今天给大家讲防晒衣。', '开场应锁定');
  assert.equal(outParas[3], '收尾：喜欢的点开下方小黄车，支持七天无理由退换。', '收尾应锁定');
  for (const t of ['面料亲肤透气', '价格实惠只要79元']) assert.ok(r.data.text.includes(t), '重组不应丢内容');
  assert.ok(r.data.risk, '应返回合规自检');
});

test('集成 P2-5：fragmentRecombine 太短应明确报错', async () => {
  const r = await req('/api/action/fragmentRecombine', {
    method: 'POST', token: tenantToken,
    body: { text: '只有一段话。' },
  });
  assert.notEqual(r.j.code, 200);
});

test('集成 P1-5：rewriteParagraphStream 无模型时 SSE 诚实回落（stream:false）', async () => {
  const r = await fetch(BASE + '/api/action/rewriteParagraphStream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tenantToken },
    body: JSON.stringify({ text: SCRIPT, paragraphIndex: 2, product: '防晒衣' }),
  });
  assert.equal(r.status, 200, 'SSE 接口应返回 200');
  assert.ok(String(r.headers.get('content-type') || '').includes('text/event-stream'), '应为 SSE 响应');
  const body = await r.text();
  const events = body.split('\n\n').map((e) => {
    const line = e.split('\n').find((l) => l.startsWith('data:'));
    if (!line) return null;
    try { return JSON.parse(line.slice(5).trim()); } catch (err) { return null; }
  }).filter(Boolean);
  const meta = events.find((e) => e.type === 'meta');
  assert.ok(meta, '应先收到 meta 事件');
  assert.equal(meta.paragraphIndex, 2);
  assert.equal(meta.sourceMode, 'local');
  const done = events.find((e) => e.type === 'done');
  assert.ok(done, '应收到 done 事件');
  assert.equal(done.stream, false, '无模型时应明确 stream:false，不谎称流式成功');
  assert.equal(done.streamFallback, true);
  assert.ok(String(done.content || '').includes('79元'), '回落内容应保留原意');
  assert.ok(String(done.fullText || '').includes('欢迎来到直播间'), '回落全文应保留其余段');
});
