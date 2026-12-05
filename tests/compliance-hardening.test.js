/**
 * 系统补强小批回归测试（2026-12-04 私域打法稿适配检查的系统侧缺口）
 * 覆盖：markdown 清洗全覆盖 / 导流词库与分平台风险 / 洗白否定护栏防改坏 /
 *       弹幕意图补齐 / 合并窗口按规则去重逐类回复
 * 运行：node --test tests/compliance-hardening.test.js（集成部分会临时拉起 server，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const live = require('../lib/live-assist');
const liveAi = require('../lib/live-ai');
const caps = require('../lib/platform-caps');

const ROOT = path.join(__dirname, '..');
const PORT = 19500 + (process.pid % 400);
const MOCK_TTS_PORT = PORT + 500;
const BASE = 'http://127.0.0.1:' + PORT;
const SCRIPT_PATH = '/home/hatch/workspace/user/files/upload-fd3b470c.txt';

/* ---------------- 单元：markdown 清洗 ---------------- */

test('cleanSpokenText：去掉 **/###/---/列表符号，只去符号不改文字', () => {
  const raw = '### 标题\n\n**重点**来了，*注意*听。\n\n---\n\n- 第一招\n- 第二招\n\n1. 第一步\n2. 第二步\n\n价格1.5元，-5元优惠，3、第三点';
  const out = liveAi.cleanSpokenText(raw);
  assert.ok(!out.includes('*'), '不得残留星号: ' + out);
  assert.ok(!out.includes('#'), '不得残留井号: ' + out);
  assert.ok(!out.includes('---'), '不得残留分隔线: ' + out);
  assert.match(out, /标题/);
  assert.match(out, /重点来了/);
  assert.match(out, /第一招/);
  assert.match(out, /第一步/);
  assert.match(out, /价格1\.5元/, '小数不得被列表清洗误伤');
  assert.match(out, /-5元优惠/, '负数不得被列表清洗误伤');
});

test('cleanSpokenText：原稿 6034 字清洗后无星号残留', () => {
  const raw = fs.readFileSync(SCRIPT_PATH, 'utf8');
  const out = liveAi.cleanSpokenText(raw);
  assert.equal((out.match(/\*/g) || []).length, 0);
  assert.ok(!out.includes('###'));
  assert.ok(!out.includes('---'));
  assert.ok(out.length > 5000, '清洗只去符号，正文应基本保留');
});

/* ---------------- 单元：否定语境护栏 ---------------- */

test('auditText：否定语境命中豁免，真违规仍报硬红线', () => {
  const reminder = live.auditText('食品就是营养补充，绝对不能夸大宣传、不能讲治疗功效。');
  assert.equal(reminder.hardCount, 0, '合规提醒句不应报硬红线');
  assert.ok(reminder.negatedCount >= 1, '应记录豁免处数');
  assert.equal(reminder.pass, true);

  const real = live.auditText('这款产品治疗效果好，赶紧买！');
  assert.ok(real.hardCount >= 1, '真违规仍应报硬红线');
  assert.equal(real.negatedCount, 0);
});

test('autoFixCompliance：否定语境不替换并记 skipped，真违规照常洗白', () => {
  const reminder = '食品就是营养补充，绝对不能夸大宣传、不能讲治疗功效。绝对不发任何营销信息。';
  const f1 = live.autoFixCompliance(reminder);
  assert.equal(f1.text, reminder, '合规提醒句不得被改坏');
  assert.equal(f1.fixedCount, 0);
  assert.ok(f1.skipped.some((x) => x.from === '治疗'), '治疗应记入 skipped');
  assert.ok(f1.skipped.some((x) => x.from === '绝对'), '绝对（绝对不能）应记入 skipped');

  const dirty = '家人们这款神药保证能好、根治顽疾、全网最低只要79元、稳赚不赔、最后机会赶紧买！';
  const f2 = live.autoFixCompliance(dirty);
  assert.ok(f2.fixedCount >= 5);
  assert.equal(f2.afterAudit.hardCount, 0);
  assert.match(f2.text, /79元/);
});

test('autoFixCompliance：改动过大时 needsReview 提示人工复核', () => {
  const dirty = '神药保证能好、根治、治愈、降压、降糖、排毒、防癌、神药包治百病、稳赚、躺赚、暴利、零风险！';
  const f = live.autoFixCompliance(dirty);
  assert.ok(f.fixedCount >= 5);
  assert.equal(f.needsReview, true);
  assert.match(f.reviewNote, /人工复核/);
  assert.ok(f.diffRatio > 0.1);
});

/* ---------------- 单元：导流词库与分平台风险 ---------------- */

test('auditDiversion：命中导流表述并给出分平台风险口径', () => {
  const raw = fs.readFileSync(SCRIPT_PATH, 'utf8');
  const d = live.auditDiversion(raw);
  assert.ok(d.count >= 10, '原稿导流表述应多处命中，实际 ' + d.count);
  assert.ok(d.hits.some((h) => h.word.includes('进群')));
  const byId = Object.fromEntries(d.platformRisks.map((r) => [r.id, r.level]));
  assert.equal(byId.douyin, '高');
  assert.equal(byId.wechat_channels, '中高');
  assert.equal(byId.kuaishou, '中');

  const one = live.auditDiversion('现在就可以先点击屏幕提示进入我们的免费学习群', { platform: '抖音' });
  assert.ok(one.count >= 1);
  assert.equal(one.platformRisk.level, '高');

  const clean = live.auditDiversion('今天讲讲产品的使用方法。');
  assert.equal(clean.count, 0);

  // auditText 带 diversion 字段且不影响 pass 判定
  const a = live.auditText(raw);
  assert.ok(a.diversion && a.diversion.count >= 10);
  assert.equal(a.hardCount, 0, '原稿唯一硬红线是误报，豁免后应为 0');
  assert.equal(caps.diversionRiskOf('视频号').level, '中高');
  assert.equal(caps.diversionRiskOf('未知平台xyz').level, '中');
});

/* ---------------- 单元：弹幕意图补齐 ---------------- */

test('suggestReply：新增免费/怎么做意图，进群意图扩词', () => {
  const free = live.suggestReply({ kind: 'chat', question: '真的免费吗？', nickname: '小明', scope: 'ut|free' });
  assert.equal(free.intent, 'free');
  assert.match(free.reply, /免费开放/);
  assert.match(free.reply, /书面说明/, '免费回复须说清后续收费边界');

  const how = live.suggestReply({ kind: 'chat', question: '这个怎么做？', nickname: '小明', scope: 'ut|how' });
  assert.equal(how.intent, 'howto');

  const start = live.suggestReply({ kind: 'chat', question: '怎么开始啊', nickname: '小明', scope: 'ut|start' });
  assert.equal(start.intent, 'howto');

  const where = live.suggestReply({ kind: 'chat', question: '资料在哪看', nickname: '小明', scope: 'ut|where' });
  assert.equal(where.intent, 'group');

  const grp = live.suggestReply({ kind: 'chat', question: '怎么进群？', nickname: '小明', scope: 'ut|grp' });
  assert.equal(grp.intent, 'group');

  // 旧意图不回归
  assert.equal(live.suggestReply({ kind: 'chat', question: '多少钱', nickname: '小明', scope: 'ut|price' }).intent, 'price');
  assert.equal(live.suggestReply({ kind: 'chat', question: '怎么买', nickname: '小明', scope: 'ut|buy' }).intent, 'where');
});

/* ---------------- 集成：起 server 实跑 ---------------- */

let child = null;
let dataDir = '';
let mockTts = null;
const capturedTexts = [];
let tenantToken = '';

async function req(p, { method = 'GET', token = '', body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch (e) { /* not up yet */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  // mock 自定义 TTS：捕获送合成的文本，返回一段假 mp3 字节
  mockTts = http.createServer((rq, rs) => {
    let buf = '';
    rq.on('data', (c) => { buf += c; });
    rq.on('end', () => {
      try { capturedTexts.push(JSON.parse(buf).text || ''); } catch (e) { capturedTexts.push(buf); }
      rs.writeHead(200, { 'Content-Type': 'audio/mpeg' });
      rs.end(Buffer.from([0xff, 0xfb, 0x90, 0x00, 0x00, 0x00, 0x00, 0x00]));
    });
  });
  await new Promise((res) => mockTts.listen(MOCK_TTS_PORT, '127.0.0.1', res));

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-harden-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '补强回归测试企业', username: 'hardentenant1', password: 'Hg8@Rt5!pN3#wQ' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (mockTts) mockTts.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成：整稿合成送 TTS 的文本无星号残留（mock 自定义 TTS 捕获）', async () => {
  const set = await req('/api/saveSettings', {
    method: 'POST', token: tenantToken,
    body: { ttsProvider: 'custom', ttsBaseUrl: 'http://127.0.0.1:' + MOCK_TTS_PORT + '/tts', ttsApiKey: '<redacted>', ttsFormat: 'mp3' },
  });
  assert.equal(set.j.code, 200, 'saveSettings 失败: ' + JSON.stringify(set.j));
  const raw = fs.readFileSync(SCRIPT_PATH, 'utf8');
  const r = await req('/api/action/generateSyntheticAudio', {
    method: 'POST', token: tenantToken,
    body: { content: raw, title: '补强回归-原稿合成' },
  });
  assert.equal(r.j.code, 200, 'generateSyntheticAudio 失败: ' + JSON.stringify(r.j));
  assert.ok(capturedTexts.length >= 1, 'mock TTS 应收到合成请求');
  for (const t of capturedTexts) {
    assert.ok(!t.includes('*'), '送 TTS 的文本不得残留星号');
    assert.ok(!t.includes('###'), '送 TTS 的文本不得残留标题符号');
    assert.ok(!t.includes('---'), '送 TTS 的文本不得残留分隔线');
  }
});

test('集成：auditScriptText 命中导流词并给出分平台风险提示', async () => {
  const raw = fs.readFileSync(SCRIPT_PATH, 'utf8');
  const r = await req('/api/action/auditScriptText', { method: 'POST', token: tenantToken, body: { text: raw } });
  assert.equal(r.j.code, 200);
  assert.match(r.data.content, /导流表述提示/);
  assert.match(r.data.content, /抖音普通直播：风险高/);
  assert.match(r.data.content, /视频号：风险中高/);
  assert.ok(r.data.audit.diversion.count >= 10);
  assert.equal(r.data.audit.hardCount, 0, '「不能讲治疗功效」误报应已豁免');
  assert.ok(r.data.audit.negatedCount >= 1);
});

test('集成：fixScriptCompliance 不再改坏合规提醒句', async () => {
  const reminder = '在现在的大环境下，食品就是营养补充，绝对不能夸大宣传、不能讲治疗功效。';
  const r = await req('/api/action/fixScriptCompliance', { method: 'POST', token: tenantToken, body: { text: reminder } });
  assert.equal(r.j.code, 200);
  assert.equal(r.data.text, reminder, '提醒句原文不得被改');
  assert.ok((r.data.skipped || []).length >= 1, '应返回 skipped 明细');
  assert.match(r.data.notice, /未自动替换/);
});

test('集成：simulateBarrageBurst 按规则去重逐类回复（不只回第一条）', async () => {
  const mk = async (keyword, reply) => {
    const r = await req('/api/action/adoptUnmatchedBullet', { method: 'POST', token: tenantToken, body: { keyword, reply } });
    assert.equal(r.j.code, 200, '建规则失败: ' + JSON.stringify(r.j));
  };
  await mk('进群', '点我头像进粉丝群，群公告里有资料目录，按自己的节奏来。');
  await mk('免费', '基础课和资料免费开放，不收学费；后续费用会提前书面说明。');
  await mk('怎么做', '第一步先看群公告的资料目录，从第一课开始按顺序看。');

  const r = await req('/api/action/simulateBarrageBurst', {
    method: 'POST', token: tenantToken,
    body: { room: '补强回归直播间', content: '怎么进群？\n真的免费吗？\n这个怎么做？\n怎么进群呀', mergeWindowMs: 800, mergeMaxItems: 10 },
  });
  assert.equal(r.j.code, 200, 'simulateBarrageBurst 失败: ' + JSON.stringify(r.j));
  assert.ok(Array.isArray(r.data.replies), '应返回 replies 数组');
  assert.ok(r.data.replies.length >= 2, '突发多条应逐类回复，实际 ' + r.data.replies.length + ' 条');
  const kws = r.data.replies.map((x) => x.rule && x.rule.keyword);
  assert.ok(kws.includes('进群') && kws.includes('免费'), '应覆盖进群与免费两类: ' + kws.join(','));
  assert.match(r.data.content, /逐类回复/);
});
