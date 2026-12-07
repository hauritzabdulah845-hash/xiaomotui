/**
 * H5 v2.6 P2-3：话术向导 4 步 → 3 步（审核并进生成页，不单独成步）
 *
 * 决策（见 PR 描述）：并步，且不弱化合规门。
 * - 合规门本来就不在第 4 步：第 4 步只是成功展示页；合规自检（auditText）在服务端
 *   generateScriptPro 内、入库前就已执行，riskLevel 随记录落库（server.js）。
 * - 并步后：生成成功仍留在第 2 步，页内展示审核复核区（wizardAuditReviewHTML）：
 *   逐版本真实 risk 摘要 + 已存入话术库确认 + 版本预览；level 非 ok 时明确提示，
 *   不再像旧第 4 步那样无条件写“已通过敏感词自检”。
 * - 步骤条 3 步：选场景类型 / 填商品信息 / AI 生成·审核存库。
 *
 * 覆盖：
 * 1. 静态：3 步步骤条、无第 4 步、无 draft.step = 3、生成页内有审核复核区、
 *    旧“无条件已通过”文案已删除、回退/重进会清掉旧结果
 * 2. 单元：抽取 wizardAuditReviewHTML 纯函数，验证 ok / soft / hard 三种自检结果的呈现
 *
 * 运行：node --test tests/script-wizard-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

/* 从 h5.js 抽取函数（与 h5-copy-task.test.js 同款手法） */
function extractFn(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'h5.js 缺少 ' + name);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') {
      depth--;
      if (depth === 0) { i++; break; }
    }
  }
  return src.slice(start, i);
}

/* wizardAuditReviewHTML 只依赖 esc 与 IC：测试里注入桩 */
const escStub = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const ICStub = { check: '✓' };
const wizardAuditReviewHTML = new Function(
  'esc', 'IC',
  extractFn(h5, 'wizardAuditReviewHTML') + '; return wizardAuditReviewHTML;'
)(escStub, ICStub);

/* -------------------- 1. 静态：3 步 -------------------- */

test('P2-3 向导改为 3 步：选场景类型 / 填商品信息 / AI 生成·审核存库', () => {
  assert.ok(
    h5.includes("stepBarHTML(['选场景类型', '填商品信息', 'AI 生成·审核存库'], draft.step)"),
    '步骤条应为 3 步，且第 3 步标明含审核存库'
  );
  assert.ok(!h5.includes("'AI 生成', '审核存库'"), '旧 4 步步骤条应删除');
  assert.ok(!h5.includes('draft.step = 3'), '不应再有第 4 步');
  assert.ok(!h5.includes('step: 0, // 0: 选场景类型 | 1: 填商品信息 | 2: AI 生成 | 3: 审核存库'), '旧步骤注释应更新');
});

test('P2-3 审核在生成页内：生成成功留在第 2 步展示复核区', () => {
  assert.ok(h5.includes('function wizardAuditReviewHTML('), '应定义页内审核复核渲染函数');
  assert.ok(h5.includes('wizardAuditReviewHTML(draft.result'), '第 2 步生成成功后应渲染复核区');
  assert.ok(h5.includes('wizardAuditReviewHTML(draft.result, { scene: draft.scene'), '复核区应带回场景/商品 recap');
  assert.ok(!h5.includes('· 已通过敏感词自检'), '旧第 4 步无条件“已通过”文案应删除，改由真实 risk 等级决定');
});

test('P2-3 回退/重进不展示旧结果：返回上一步与重新下一步时清掉 draft.result', () => {
  assert.ok(h5.includes("draft.result = null; draft.step = 1;"), '返回上一步应清掉旧生成结果');
  const next2 = h5.slice(h5.indexOf("$('#spNext2').onclick"), h5.indexOf("$('#spNext2').onclick") + 400);
  assert.ok(next2.includes('draft.result = null'), '重新进入生成页应清掉旧生成结果');
});

test('P2-3 合规门仍在服务端：generateScriptPro 入库前执行 auditText 并落 riskLevel', () => {
  assert.ok(server.includes('auditText(v.paras.map'), '服务端生成时应对每版本执行 auditText');
  assert.ok(server.includes('riskLevel: worst.level'), '入库记录应落 riskLevel');
  assert.ok(server.includes('risk: risks'), '生成接口应把逐版本 risk 返回给前端复核区');
});

/* -------------------- 2. 单元：审核复核区呈现 -------------------- */

const BASE_RESULT = {
  source: 'local',
  versions: [
    { title: '版本 1', content: '欢迎来到直播间，今天这款豆浆机只要 128 元。' },
    { title: '版本 2', content: '欢迎来到直播间，今天这款豆浆机只要 128 元，限时优惠。' },
  ],
  risk: [
    { level: 'ok', summary: '未发现风险表述', hardCount: 0, softCount: 0 },
    { level: 'ok', summary: '未发现风险表述', hardCount: 0, softCount: 0 },
  ],
  item: { id: 's1' },
};

test('P2-3 复核区 ok：显示已通过自检、已存入话术库、版本预览', () => {
  const html = wizardAuditReviewHTML(BASE_RESULT, { scene: '带货直播', product: '豆浆机', price: '128元' });
  assert.ok(html.includes('已生成 2 套分段口播稿并存入话术库'), '应确认生成套数与已入库');
  assert.ok(html.includes('已通过敏感词自检'), 'ok 时应写已通过自检');
  assert.ok(html.includes('带货直播') && html.includes('豆浆机'), '应带回场景/商品 recap');
  assert.ok(html.includes('版本 1') && html.includes('128 元'), '应预览版本内容');
  assert.ok(!html.includes('硬红线'), 'ok 时不应出现硬红线提示');
});

test('P2-3 复核区 soft：如实提示提醒类表述，不冒充完全干净', () => {
  const r = {
    ...BASE_RESULT,
    risk: [
      { level: 'soft', summary: '发现 1 处紧迫/施压类表述（限时），建议弱化', hardCount: 0, softCount: 1 },
      { level: 'ok', summary: '未发现风险表述', hardCount: 0, softCount: 0 },
    ],
  };
  const html = wizardAuditReviewHTML(r);
  assert.ok(html.includes('含提醒类表述'), 'soft 时应提示含提醒类表述');
  assert.ok(html.includes('版本 1：发现 1 处紧迫/施压类表述'), '应逐版本展示 risk 摘要');
  assert.ok(html.includes('已生成 2 套分段口播稿并存入话术库'), 'soft 仍入库（仅提醒），确认文案应在');
});

test('P2-3 复核区 hard：明确警告硬红线，建议合规工作台改写后再使用', () => {
  const r = {
    ...BASE_RESULT,
    risk: [
      { level: 'hard', summary: '发现 2 处硬红线表述（绝对化用语），建议改写后再使用', hardCount: 2, softCount: 0 },
      { level: 'ok', summary: '未发现风险表述', hardCount: 0, softCount: 0 },
    ],
  };
  const html = wizardAuditReviewHTML(r);
  assert.ok(html.includes('发现硬红线表述'), 'hard 时应明确警告');
  assert.ok(html.includes('合规工作台改写后再使用'), '应提示去合规工作台改写');
  assert.ok(html.includes('入库记录标注了风险等级'), '应说明话术已入库但标注了风险等级');
  assert.ok(!html.includes('已通过敏感词自检'), 'hard 时绝不能写已通过自检');
});

test('P2-3 复核区容错：无 risk / 无 versions 时不崩', () => {
  const html = wizardAuditReviewHTML({ source: 'ai' });
  assert.ok(html.includes('已生成 1 套分段口播稿并存入话术库'), '缺 versions 时按 1 套兜底');
  assert.ok(html.includes('AI 大模型引擎'), 'source=ai 时应标 AI 大模型引擎');
});
