/**
 * 重点行业包回归测试（2026-12-04）：私域经营打法内置行业模板
 * 覆盖：模板入库（定稿保真/变量变体）/ 问答规则一键启用 / 自检增项 / 示例任务种子
 * 运行：node --test tests/industry-pack.test.js（集成部分临时拉起 server，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const live = require('../lib/live-assist');

const ROOT = path.join(__dirname, '..');
const PORT = 19900 + (process.pid % 80);
const BASE = 'http://127.0.0.1:' + PORT;
const FINAL_TXT = '/home/hatch/workspace/your_files/不出门不开口可复制-定稿-2026-12-04.txt';

/* ---------------- 单元 ---------------- */

test('行业包入库：定稿原文保真（去变体后逐字一致）', () => {
  const pack = live.getIndustryPack('私域经营打法');
  assert.ok(pack, '行业包应存在');
  assert.equal(pack.script.length, 7);
  const src = fs.readFileSync(FINAL_TXT, 'utf8').split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean).join('\n\n');
  const joined = pack.script.map((b) => b.text.replace(/\{([^}|]*)\|[^}]*\}/g, '$1')).join('\n\n');
  assert.equal(joined, src, '模板文本与定稿不一致');
  assert.match(pack.complianceNote, /站内粉丝群/);
  assert.match(pack.complianceNote, /不代表普遍结果/);
  assert.match(pack.complianceNote, /书面说明/);
});

test('行业模板同级呈现：listIndustries 含私域经营打法（第 11 个）', () => {
  const names = live.listIndustries().map((i) => i.name);
  assert.equal(names.length, 11);
  assert.ok(names.includes('私域经营打法'));
  const packs = live.listIndustryPacks();
  assert.equal(packs.length, 1);
  assert.equal(packs[0].industry, '私域经营打法');
  assert.equal(packs[0].liveType, '普通');
});

test('核心段变量变体：渲染无残留、不同 seed 选不同分支', () => {
  const pack = live.getIndustryPack('私域经营打法');
  const variantCount = pack.script.reduce((s, b) => s + ((b.text.match(/\{[^}]*\|[^}]*\}/g) || []).length), 0);
  assert.ok(variantCount >= 8, '核心段应预置 {a|b} 变体，实际 ' + variantCount);
  const a = live.buildPackScript(pack, { seed: 'seed-a' });
  const b = live.buildPackScript(pack, { seed: 'seed-b' });
  for (const blk of a.concat(b)) assert.ok(!/\{[^}]*\|/.test(blk.text), '渲染后不得残留变体标记');
  const differ = a.some((blk, i) => blk.text !== b[i].text);
  assert.ok(differ, '不同 seed 应产生不同分支');
  // 渲染结果过合规审计：无硬红线
  assert.equal(live.auditText(a.map((x) => x.text).join('')).hardCount, 0);
});

test('问答规则预置：六类问法齐全且回复合规口径', () => {
  const pack = live.getIndustryPack('私域经营打法');
  const kws = pack.qaRules.map((q) => q.keyword);
  for (const k of ['怎么进群', '免费', '怎么做', '适合谁', '囤货', '多少钱']) {
    assert.ok(kws.includes(k), '缺少问答规则: ' + k);
  }
  for (const q of pack.qaRules) {
    assert.ok(!/保证|稳赚|必赚|加微信|加我微信/.test(q.reply), '回复不得含承诺/站外诱导: ' + q.keyword);
  }
  const free = pack.qaRules.find((q) => q.keyword === '免费');
  assert.match(free.reply, /书面说明/, '免费回复须说清后续收费边界');
});

test('自检增项：行业自检 11 条（含导流频次/免责口播/数据依据）', () => {
  const items = live.preflightFor('私域经营打法');
  assert.equal(items.length, 11);
  assert.ok(items.some((x) => x.includes('导流频次检查')));
  assert.ok(items.some((x) => x.includes('免责口播已含')));
  assert.ok(items.some((x) => x.includes('数据表述有依据')));
  assert.equal(live.preflightFor('通用电商').length, 8, '无行业包时仍为通用 8 条');
});

/* ---------------- 集成 ---------------- */

let child = null;
let dataDir = '';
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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-pack-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
  const reg = await req('/api/register', { method: 'POST', body: { companyName: '行业包回归测试企业', username: 'packtenant1', password: 'Hg8@Rt5!pN3#wQ' } });
  assert.equal(reg.j.code, 200, '注册失败: ' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成：新租户开箱可见示例任务（普通直播+私域骨架）与示例话术', async () => {
  const tasks = await req('/api/liveTasks', { token: tenantToken });
  assert.equal(tasks.j.code, 200, 'liveTasks 列表失败: ' + JSON.stringify(tasks.j));
  const list = Array.isArray(tasks.data) ? tasks.data : (tasks.data && tasks.data.list) || [];
  const sample = list.find((t) => t.industry === '私域经营打法');
  assert.ok(sample, '应有私域经营打法示例任务');
  assert.equal(sample.liveType, '普通');
  assert.ok(Array.isArray(sample.stream) && sample.stream.length === 7, '示例任务应带 7 段话术流');
  assert.match(sample.stream[0].text, /不构成任何收益/);
  assert.ok(sample.scriptId, '示例任务应关联示例话术');

  const scripts = await req('/api/scripts', { token: tenantToken });
  assert.equal(scripts.j.code, 200);
  const sList = Array.isArray(scripts.data) ? scripts.data : (scripts.data && scripts.data.list) || [];
  const s = sList.find((x) => x.id === sample.scriptId);
  assert.ok(s, '示例话术记录应存在');
  assert.match(s.content, /不出门、不开口、可复制/);
});

test('集成：scriptAssets 呈现行业包；applyIndustryPack 一键启用问答规则', async () => {
  const assets = await req('/api/action/scriptAssets', { method: 'POST', token: tenantToken, body: {} });
  assert.equal(assets.j.code, 200);
  assert.ok(assets.data.industries.some((i) => i.name === '私域经营打法'));
  assert.ok(assets.data.industryPacks.some((p) => p.industry === '私域经营打法'));

  const apply = await req('/api/action/applyIndustryPack', { method: 'POST', token: tenantToken, body: { industry: '私域经营打法' } });
  assert.equal(apply.j.code, 200, 'applyIndustryPack 失败: ' + JSON.stringify(apply.j));
  assert.equal(apply.data.blocks, 7);
  assert.ok(apply.data.qaAdded >= 6, '应新增问答规则，实际 ' + apply.data.qaAdded);
  assert.match(apply.data.notice, /合规口径/);
  assert.equal(apply.data.preflight.length, 11);

  // 再启用一次：同关键词跳过，不重复加
  const again = await req('/api/action/applyIndustryPack', { method: 'POST', token: tenantToken, body: { industry: '私域经营打法' } });
  assert.equal(again.j.code, 200);
  assert.equal(again.data.qaAdded, 0);
  assert.ok(again.data.qaSkipped >= 6);
  assert.equal(again.data.scriptSkipped, true, '重复启用应复用已有行业包话术');

  // 话术库中行业包话术只有一条（种子示例 + 启用不重复生成）
  const scripts2 = await req('/api/scripts', { token: tenantToken });
  const s2List = Array.isArray(scripts2.data) ? scripts2.data : (scripts2.data && scripts2.data.list) || [];
  const packScripts = s2List.filter((x) => x.source === 'industry-pack' && x.industry === '私域经营打法');
  assert.equal(packScripts.length, 1, '行业包话术不应重复生成，实际 ' + packScripts.length);
  assert.equal(again.data.item.id, packScripts[0].id, '应复用已有话术记录');

  // 启用后弹幕命中问答规则
  const chat = await req('/api/action/sendLiveChat', {
    method: 'POST', token: tenantToken,
    body: { room: '行业包回归直播间', user: '观众甲', content: '这个真的免费吗？', direction: '收到' },
  });
  assert.equal(chat.j.code, 200, 'sendLiveChat 失败: ' + JSON.stringify(chat.j));
  assert.match(chat.data.reply || '', /免费开放|不收学费/, '应命中免费问答规则: ' + JSON.stringify(chat.data));
});

test('集成：auditScriptText 带行业时自检含行业增项', async () => {
  const r = await req('/api/action/auditScriptText', {
    method: 'POST', token: tenantToken,
    body: { text: '今天讲私域经营打法，资料在粉丝群里。', industry: '私域经营打法' },
  });
  assert.equal(r.j.code, 200);
  assert.match(r.data.content, /开播前自检（11 条，含「私域经营打法」行业增项）/);
  assert.match(r.data.content, /导流频次检查/);
  assert.match(r.data.content, /免责口播已含/);
  assert.match(r.data.content, /数据表述有依据/);

  const plain = await req('/api/action/auditScriptText', { method: 'POST', token: tenantToken, body: { text: '普通文本。' } });
  assert.match(plain.data.content, /开播前自检（8 条）/);
});
