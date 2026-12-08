'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const presets = require('../lib/voice-presets');
const tts = require('../lib/tts');

// 官方 cosyvoice-v3-flash 音色性别（help.aliyun.com/zh/model-studio/cosyvoice-voice-list 核对）
const OFFICIAL_GENDER = {
  longxiaochun_v3: '女声', longanxuan_v3: '女声', longyue_v3: '女声', longanqin_v3: '女声',
  longanwen_v3: '女声', longhua_v3: '女声', longfeifei_v3: '女声', longanya_v3: '女声',
  longxing_v3: '女声', longanhuan_v3: '女声', longwan_v3: '女声', longyingxiao_v3: '女声',
  longyingmu_v3: '女声', longyan_v3: '女声', longxiaoxia_v3: '女声', longanran_v3: '女声',
  longjiaxin_v3: '女声', longanmin_v3: '女声', loongava_v3: '女声', loongannie_v3: '女声',
  loongyuuna_v3: '女声', loongkyong_v3: '女声', longhuhu_v3: '女声',
  longshu_v3: '男声', longtian_v3: '男声', longsanshu_v3: '男声', longfei_v3: '男声',
  longanyang: '男声', longxiu_v3: '男声', longanzhi_v3: '男声', longnan_v3: '男声',
  longcheng_v3: '男声', longanyue_v3: '男声', longshange_v3: '男声', loongdavid_v3: '男声',
  loongtomoya_v3: '男声', loongjihun_v3: '男声', longniuniu_v3: '男声',
};
// 无官方对位音色、明确暂不可用（阿里通道）的预置
const ALIYUN_UNAVAILABLE = ['pv-dy-sc-m','pv-dy-hb-m','pv-dy-sh-f','pv-dy-sd-m','pv-dy-tj-m','pv-dy-jx-f','pv-dy-sx-m','pv-dy-gs-f','pv-dy-gz-f','pv-dy-yn-f','pv-dy-nx-m','pv-ml-fr-f','pv-ml-de-m','pv-ml-ru-f','pv-ml-th-f','pv-ml-vi-f','pv-ml-ms-f','pv-ml-es-f'];

test('每个预置要么有性别对位的阿里映射，要么明确暂不可用', () => {
  for (const p of presets.PRESETS) {
    const id = p.providerVoices && p.providerVoices.aliyun;
    if (ALIYUN_UNAVAILABLE.includes(p.presetId)) {
      assert.ok(!id, p.name + ' 应无阿里映射（暂不可用），实际 ' + id);
    } else {
      assert.ok(id, p.name + ' 应有阿里映射');
      assert.equal(OFFICIAL_GENDER[id], p.gender, p.name + ' 映射 ' + id + ' 性别不对位');
    }
  }
});

test('风格错位已修正：童声不再冒充带货音色', () => {
  const byId = (id) => presets.PRESET_BY_ID.get(id).providerVoices.aliyun;
  assert.equal(byId('pv-dh-m-04'), 'longfei_v3'); // 带货男·激情 热血磁性男
  assert.equal(byId('pv-dh-f-06'), 'longhua_v3'); // 带货女·甜美 元气甜美女
  assert.equal(byId('pv-dh-f-02'), 'longanxuan_v3'); // 带货女·激情 经典直播女
  assert.equal(byId('pv-dh-m-03'), 'longsanshu_v3'); // 带货男·沙哑 沉稳质感男
  assert.equal(byId('pv-dh-m-02'), 'longtian_v3'); // 带货男·磁性 磁性理智男
  assert.equal(byId('pv-dh-f-04'), 'longanqin_v3'); // 带货女·活泼 亲和活泼女
  assert.equal(byId('pv-sp-kid-f'), 'longhuhu_v3');
  assert.equal(byId('pv-sp-kid-m'), 'longniuniu_v3');
});

test('白名单放行 loong* 多语种音色，仍拒绝编造 ID', () => {
  const base = { presetId: 'pv-test-ko', name: '测试韩语女', language: '韩语', dialect: '普通话', tags: ['清新'] };
  assert.equal(presets.validatePreset({ ...base, providerVoices: { aliyun: 'loongkyong_v3' } }).ok, true);
  assert.equal(presets.validatePreset({ ...base, providerVoices: { aliyun: 'fake-voice' } }).ok, false);
  for (const p of presets.PRESETS) assert.equal(presets.validatePreset(p).ok, true, p.name + ' 应通过上架门');
});

test('存量刷新：旧映射同步为目录最新映射，克隆音色不受影响，幂等', () => {
  const list = [
    { id: 'a', presetId: 'pv-dh-m-04', providerVoices: { aliyun: 'longjielidou_v3' } },
    { id: 'b', presetId: 'pv-dy-gd-m', providerVoices: {} },
    { id: 'c', mode: 'real', providerVoiceId: 'cosyvoice-v3.5-flash-abc', providerVoices: { aliyun: 'keep-me' } },
  ];
  const changed = presets.ensurePresets(list, () => 'uid-' + Math.random(), () => 'now');
  assert.ok(changed > 0);
  assert.equal(list[0].providerVoices.aliyun, 'longfei_v3');
  assert.equal(list[1].providerVoices.aliyun, 'longanyue_v3');
  assert.equal(list[2].providerVoices.aliyun, 'keep-me');
  assert.equal(presets.ensurePresets(list, () => 'uid-x', () => 'now'), 0);
});

test('方言指令只对支持 Instruct 的音色按官方格式下发', () => {
  assert.equal(tts.buildAliyunInstruction({ voice: 'longanhuan_v3', dialect: '四川' }), '请用四川话表达。');
  assert.equal(tts.buildAliyunInstruction({ voice: 'longanhuan_v3', dialect: '河南' }), '请用河南话表达。');
  assert.equal(tts.buildAliyunInstruction({ voice: 'longanyue_v3', dialect: '广东' }), '');
  assert.equal(tts.buildAliyunInstruction({ voice: 'longxiaochun_v3', dialect: '四川' }), '');
  assert.equal(tts.buildAliyunInstruction({ voice: 'longanhuan_v3', dialect: '湖北' }), '');
});
