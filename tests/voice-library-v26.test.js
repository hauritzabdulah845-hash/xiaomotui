/**
 * H5 v2.6 P2-1：音色库内容运营 —— 场景化命名与标签 + 新增音色上架门
 *
 * 覆盖：
 * 1. 服务端（lib/voice-presets.js）：
 *    - 场景标签集 SCENE_TAGS（带货 / 温柔 / 磁性 / 热情 …）每个标签都能筛出音色
 *    - filterVoices 支持 tag（标签命中，或 style 含该词，如“带货”命中“带货女声”）
 *    - validatePreset：结构 + 厂商映射白名单（只允许有据可查的音色 ID，不编造）
 *    - listablePresets：现有全部预置音色都通过校验（上架门不误伤存量）
 *    - registerPreset：新增音色须随附合规与试听承诺（rightsConfirmed / previewChecked /
 *      reviewer），缺一不可；重复 presetId、假映射一律拒绝
 *    - ensurePresets 幂等，且只上架通过校验的音色
 *    - 补标签：带货女·激情（pv-dh-f-02）与带货男·激情（pv-dh-m-04）补“热情”标签
 * 2. H5（public/js/h5.js 音色库列表）：
 *    - 场景标签 chips（data-voice-tag）+ 每行展示 tags；保留“情感稳定”标签与语种/方言筛选
 *
 * 运行：node --test tests/voice-library-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const presets = require(path.join(ROOT, 'lib/voice-presets'));
const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');

/* -------------------- 1. 场景标签 -------------------- */

test('P2-1 场景标签：SCENE_TAGS 含带货/温柔/磁性/热情，且每个标签都能筛出音色', () => {
  for (const t of ['带货', '温柔', '磁性', '热情']) {
    assert.ok(presets.SCENE_TAGS.includes(t), 'SCENE_TAGS 应含 ' + t);
  }
  for (const t of presets.SCENE_TAGS) {
    const hits = presets.filterVoices(presets.PRESETS, { tag: t });
    assert.ok(hits.length > 0, '标签「' + t + '」应至少筛出 1 个音色');
  }
});

test('P2-1 filterVoices：tag 命中标签或 style；可与语种组合筛选', () => {
  const daihuo = presets.filterVoices(presets.PRESETS, { tag: '带货' });
  assert.ok(daihuo.length > 0, '“带货”应筛出音色');
  assert.ok(daihuo.every((v) => (v.tags || []).includes('带货') || String(v.style || '').includes('带货')));
  const gentle = presets.filterVoices(presets.PRESETS, { tag: '温柔' });
  assert.ok(gentle.every((v) => (v.tags || []).includes('温柔')));
  assert.ok(gentle.length > 0);
  const combo = presets.filterVoices(presets.PRESETS, { tag: '温柔', language: '英文' });
  assert.ok(combo.length > 0, '温柔 + 英文应筛出英文女·温柔');
  assert.ok(combo.every((v) => v.language === '英文'));
  assert.deepEqual(
    presets.filterVoices(presets.PRESETS, { tag: '全部' }).length,
    presets.PRESETS.length,
    'tag=全部 不应过滤'
  );
});

test('P2-1 补标签：两支“激情”带货音色补上“热情”标签（只改标签，不改名、不编新音色）', () => {
  const f02 = presets.PRESET_BY_ID.get('pv-dh-f-02');
  const m04 = presets.PRESET_BY_ID.get('pv-dh-m-04');
  assert.ok(f02.tags.includes('热情'), 'pv-dh-f-02 应有热情标签');
  assert.ok(m04.tags.includes('热情'), 'pv-dh-m-04 应有热情标签');
  assert.equal(f02.name, '带货女·激情', '不改名');
  assert.equal(m04.name, '带货男·激情', '不改名');
});

/* -------------------- 2. 上架门：校验 -------------------- */

const VALID_NEW = {
  presetId: 'pv-test-warm-f',
  name: '带货女·暖心',
  gender: '女声',
  language: '中文',
  dialect: '普通话',
  style: '带货女声',
  tags: ['温柔', '暖心'],
  role: '主播',
  providerVoices: { openai: 'nova' },
};

test('P2-1 validatePreset：合法预置通过；试听路径分 mapped / speech-fallback', () => {
  const ok = presets.validatePreset(VALID_NEW);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
  assert.equal(ok.preview, 'provider');
  const unmapped = presets.validatePreset({ ...VALID_NEW, providerVoices: {} });
  assert.equal(unmapped.ok, true);
  assert.equal(unmapped.preview, 'speech-fallback', '未映射音色走浏览器朗读兜底并明确标注');
});

test('P2-1 validatePreset：拒绝编造的厂商音色 ID、未知厂商、缺标签、非法语种', () => {
  const badAliyun = presets.validatePreset({ ...VALID_NEW, providerVoices: { aliyun: 'fake-voice-123' } });
  assert.equal(badAliyun.ok, false);
  assert.ok(badAliyun.errors.some((e) => e.includes('aliyun')));
  const badOpenai = presets.validatePreset({ ...VALID_NEW, providerVoices: { openai: 'not-a-voice' } });
  assert.equal(badOpenai.ok, false);
  const unknown = presets.validatePreset({ ...VALID_NEW, providerVoices: { mystery: 'x' } });
  assert.equal(unknown.ok, false);
  assert.equal(presets.validatePreset({ ...VALID_NEW, tags: [] }).ok, false);
  assert.equal(presets.validatePreset({ ...VALID_NEW, language: '火星语' }).ok, false);
  assert.equal(presets.validatePreset({ ...VALID_NEW, presetId: 'not-a-pv-id' }).ok, false);
});

test('P2-1 listablePresets：现有全部预置音色都通过校验（上架门不误伤存量）', () => {
  const listable = presets.listablePresets();
  assert.equal(listable.length, presets.PRESETS.length, '存量音色不应被门拦下');
  assert.ok(listable.every((p) => presets.validatePreset(p).ok));
});

/* -------------------- 3. 上架门：新增注册 -------------------- */

const ATTEST = { rightsConfirmed: true, previewChecked: true, reviewer: '运营' };

test('P2-1 registerPreset：合规与试听承诺齐全时可上架；缺一不可', () => {
  const before = presets.PRESETS.length;
  let added = null;
  try {
    added = presets.registerPreset({ ...VALID_NEW }, ATTEST);
    assert.equal(added.presetId, VALID_NEW.presetId);
    assert.equal(presets.PRESETS.length, before + 1);
    assert.equal(presets.PRESET_BY_ID.get(VALID_NEW.presetId).name, '带货女·暖心');
    assert.throws(() => presets.registerPreset({ ...VALID_NEW }, ATTEST), /重复|已存在/, '同一 presetId 不可重复上架');
    assert.throws(() => presets.registerPreset({ ...VALID_NEW, presetId: 'pv-test-dup' }, { ...ATTEST, rightsConfirmed: false }), /合规/);
    assert.throws(() => presets.registerPreset({ ...VALID_NEW, presetId: 'pv-test-dup' }, { ...ATTEST, previewChecked: false }), /试听/);
    assert.throws(() => presets.registerPreset({ ...VALID_NEW, presetId: 'pv-test-dup' }, { ...ATTEST, reviewer: '' }), /reviewer|负责人/);
    assert.throws(() => presets.registerPreset({ ...VALID_NEW, presetId: 'pv-test-dup' }, null), /合规|试听/);
  } finally {
    const idx = presets.PRESETS.findIndex((p) => p.presetId === VALID_NEW.presetId);
    if (idx >= 0) presets.PRESETS.splice(idx, 1);
    presets.PRESET_BY_ID.delete(VALID_NEW.presetId);
  }
  assert.equal(presets.PRESETS.length, before, '测试清理后目录应恢复');
});

test('P2-1 registerPreset：假映射、重复 presetId 一律拒绝上架', () => {
  assert.throws(
    () => presets.registerPreset({ ...VALID_NEW, presetId: 'pv-test-fake', providerVoices: { aliyun: 'made-up' } }, ATTEST),
    /aliyun/
  );
  assert.throws(
    () => presets.registerPreset({ ...VALID_NEW, presetId: 'pv-dh-f-01' }, ATTEST),
    /重复|已存在/
  );
});

/* -------------------- 4. ensurePresets -------------------- */

test('P2-1 ensurePresets：幂等补齐，只上架通过校验的音色', () => {
  const list = [];
  const uid = (() => { let n = 0; return () => 'v-' + (++n); })();
  const added1 = presets.ensurePresets(list, uid, () => '2026-12-07T00:00:00.000Z');
  assert.equal(added1, presets.listablePresets().length);
  assert.equal(list.length, added1);
  const added2 = presets.ensurePresets(list, uid, () => '2026-12-07T00:00:00.000Z');
  assert.equal(added2, 0, '第二次调用不应重复上架');
  assert.ok(list.every((v) => v.engine === '系统内置' && v.mode === 'builtin'));
});

/* -------------------- 5. H5 音色库列表 -------------------- */

test('P2-1 H5：音色库有场景标签 chips，行内展示 tags；保留情感稳定与语种/方言筛选', () => {
  assert.ok(h5.includes('VOICE_SCENE_TAGS'), '应定义场景标签集');
  assert.ok(h5.includes('data-voice-tag'), '应有场景标签 chips');
  assert.ok(h5.includes("STATE.voiceFilter.tag"), '筛选状态应含 tag');
  assert.ok(h5.includes("tag: '全部'"), 'tag 默认应为全部');
  assert.ok(h5.includes('情感稳定'), '应保留“情感稳定”标签');
  assert.ok(h5.includes('id="vfLangH5"'), '应保留语种筛选');
  assert.ok(h5.includes('id="vfDialectH5"'), '应保留方言筛选');
  assert.ok(h5.includes('v.tags'), '行内应展示音色 tags');
});
