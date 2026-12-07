/**
 * H5 v2.6 P2-2：声音克隆免责声明 —— 保留我方权属/合规/责任三节，补齐竞品 6 条具体规则
 *
 * 数字口径（已在代码中核实，见各测试）：
 * - 15 次：server.js retrainVoice 的 MAX_RETRAIN = 15；H5 克隆页“剩 X/15 次替换”
 * - 10–15 秒：建议值；实际接受 5–30 秒（lib/voice-clone.js SAMPLE_RULE min 5 / max 30，
 *   H5 克隆页文案“10~15 秒，支持 5~30 秒”）。声明写“建议 10–15 秒（支持 5–30 秒）”，
 *   不写成“仅限 10–15 秒”。
 * - mp3 / wav / m4a：克隆页入口文案“支持 mp3 / wav / m4a”。注意服务端 SAMPLE_RULE
 *   还放行 aac / ogg（宽松落盘），声明措辞因此限定为“克隆页支持 … 三种格式上传”，
 *   不谎称服务端会拒绝其它格式；收紧服务端与否是后续产品决策（见 PR 描述）。
 * - 1 个槽位：H5 openBuyVoiceSlotSheet“每个克隆音色占 1 个槽位”，替换“不重复占用槽位”。
 *
 * 运行：node --test tests/voice-disclaimer-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const voiceClone = require(path.join(ROOT, 'lib/voice-clone'));

/* 从 h5.js 抽取 openVoiceDisclaimerSheet 函数体（与 h5-copy-task.test.js 同款手法） */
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

const disclaimerFn = extractFn(h5, 'openVoiceDisclaimerSheet');

/* -------------------- 1. 保留我方三节 -------------------- */

test('P2-2 声明保留我方权属/合规/责任三节', () => {
  assert.ok(disclaimerFn.includes('1. 声音权属与合法授权'), '第 1 节应在');
  assert.ok(disclaimerFn.includes('2. 内容合规与 AI 标识'), '第 2 节应在');
  assert.ok(disclaimerFn.includes('3. 责任归属'), '第 3 节应在');
  assert.ok(disclaimerFn.includes('严禁未经授权复刻明星、公众人物'), '第 1 节原有禁令应在');
  assert.ok(disclaimerFn.includes('由上传及使用方自行承担'), '第 3 节原有责任句应在');
});

/* -------------------- 2. 补齐竞品 6 条具体规则 -------------------- */

test('P2-2 声明补齐 6 条具体规则（第 4 节）', () => {
  assert.ok(disclaimerFn.includes('4. 克隆使用规则'), '应新增第 4 节“克隆使用规则”');
  const rules = [
    '仅供合法合规使用',
    '每次克隆占用 1 个音色槽位',
    '支持反复替换 15 次',
    '不重复占用槽位',
    '不得克隆公众人物、没有版权的音色',
    '建议 10–15 秒',
    '支持 5–30 秒',
    '本人清晰人声',
    '无背景音乐',
    'mp3 / wav / m4a',
    '法律责任，由用户自行承担',
  ];
  for (const r of rules) assert.ok(disclaimerFn.includes(r), '声明应含规则文案：' + r);
  // 6 条规则逐条可数：以 <li> 计，第 4 节应有 6 条
  const sec4 = disclaimerFn.slice(disclaimerFn.indexOf('4. 克隆使用规则'));
  assert.equal((sec4.match(/<li>/g) || []).length, 6, '第 4 节应正好 6 条');
});

/* -------------------- 3. 数字与克隆页实际规则一致 -------------------- */

test('P2-2 数字核实：替换上限 15 次与服务端 MAX_RETRAIN 一致', () => {
  const m = server.match(/const MAX_RETRAIN = (\d+);/);
  assert.ok(m, 'server.js 应定义 MAX_RETRAIN');
  assert.equal(Number(m[1]), 15, '服务端替换上限应为 15 次');
  assert.ok(disclaimerFn.includes('15 次'), '声明应写 15 次');
  assert.ok(h5.includes('剩 ${remainRetrain}/15 次替换') || h5.includes('/15 次替换'), '克隆页 UI 也应以 15 次为准');
});

test('P2-2 数字核实：样本时长建议 10–15 秒、接受 5–30 秒与服务端一致', () => {
  assert.equal(voiceClone.SAMPLE_RULE.minSeconds, 5, '服务端样本最短 5 秒');
  assert.equal(voiceClone.SAMPLE_RULE.maxSeconds, 30, '服务端样本最长 30 秒');
  assert.equal(voiceClone.SAMPLE_RULE.recommendSeconds, 10, '服务端推荐 10 秒');
  assert.ok(disclaimerFn.includes('建议 10–15 秒'), '声明应写建议 10–15 秒');
  assert.ok(disclaimerFn.includes('支持 5–30 秒'), '声明应写支持 5–30 秒');
  assert.ok(!disclaimerFn.includes('仅限 10–15 秒') && !disclaimerFn.includes('仅支持 10'), '声明不得把建议值写成硬上限');
  assert.ok(h5.includes('10~15 秒，支持 5~30 秒'), '克隆页入口文案应与声明口径一致');
});

test('P2-2 数字核实：格式与克隆页入口一致；措辞限定为“克隆页支持”，不冒充服务端拒绝', () => {
  for (const f of ['mp3', 'wav', 'm4a']) {
    assert.ok(voiceClone.SAMPLE_RULE.formats.includes(f), '服务端应接受 ' + f);
    assert.ok(disclaimerFn.includes(f), '声明应含 ' + f);
  }
  assert.ok(disclaimerFn.includes('克隆页支持 mp3 / wav / m4a'), '声明措辞应限定为克隆页支持范围');
  // 已知差异（见 PR 描述）：服务端 SAMPLE_RULE 还放行 aac / ogg，声明不写“仅支持”、
  // 不写“其它格式会被拒绝”，避免写假话；收紧服务端是后续产品决策。
  assert.ok(voiceClone.SAMPLE_RULE.formats.includes('aac'), '记录：服务端目前还放行 aac');
  assert.ok(voiceClone.SAMPLE_RULE.formats.includes('ogg'), '记录：服务端目前还放行 ogg');
  assert.ok(!disclaimerFn.includes('仅支持 mp3'), '声明不得写“仅支持 mp3 / wav / m4a”');
});

test('P2-2 数字核实：每次克隆占 1 个槽位，替换不重复占槽', () => {
  assert.ok(h5.includes('每个克隆音色占 1 个槽位'), '购槽页应写每个克隆音色占 1 个槽位');
  assert.ok(disclaimerFn.includes('每次克隆占用 1 个音色槽位'), '声明应写每次克隆占用 1 个槽位');
  assert.ok(h5.includes('不重复占用槽位'), '替换页应写不重复占用槽位');
});

/* -------------------- 4. 声明入口仍在 -------------------- */

test('P2-2 声明入口：克隆页与设置页仍能打开声明', () => {
  assert.ok(h5.includes("$('#vcDisclaimerBtn').onclick = openVoiceDisclaimerSheet"), '克隆页免责声明入口应在');
  assert.ok(h5.includes("$('#mineDisclaimerBtn').onclick = openVoiceDisclaimerSheet"), '设置页免责声明入口应在');
});
