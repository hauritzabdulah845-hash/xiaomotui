/**
 * TTS CosyVoice v3 修复回归测试（2026-12-08）
 * 根因：默认模型 cosyvoice-v3.5-flash 官方不支持系统音色 + 预置映射是 v1 无后缀 ID
 *       + 合成路径误用 Qwen-TTS 的 multimodal-generation，组合被阿里以 418 拒绝、试听无声。
 * 修复口径（官方文档核对）：
 *   - 默认模型 cosyvoice-v3-flash，默认兜底音色 longxiaochun_v3
 *   - 合成接口 POST /api/v1/services/audio/tts/SpeechSynthesizer
 *   - 预置 aliyun 映射全部为 v3-flash 官方列表 ID（_v3 后缀）
 *   - 存量旧无后缀 ID 解析时归一；418 给出人话指引
 * 运行：node --test tests/tts-cosyvoice-v3.test.js（mock fetch，不真调阿里、不用真实 Key）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tts = require('../lib/tts');
const voicePresets = require('../lib/voice-presets');
const pricing = require('../lib/pricing');

/* cosyvoice-v3-flash 官方系统音色列表中本目录用到的 ID（2026-12-08 对照官方音色列表核实） */
const OFFICIAL_V3_FLASH_VOICES = new Set([
  'longxiaochun_v3',
  'longanxuan_v3',
  'longyue_v3',
  'longanqin_v3',
  'longanwen_v3',
  'longhua_v3',
  'longfeifei_v3',
  'longanya_v3',
  'longxing_v3',
  'longanhuan_v3',
  'longwan_v3',
  'longyingxiao_v3',
  'longyingmu_v3',
  'longyan_v3',
  'longxiaoxia_v3',
  'longanran_v3',
  'longjiaxin_v3',
  'longanmin_v3',
  'loongava_v3',
  'loongannie_v3',
  'loongyuuna_v3',
  'loongkyong_v3',
  'longhuhu_v3',
  'longshu_v3',
  'longtian_v3',
  'longsanshu_v3',
  'longfei_v3',
  'longanyang',
  'longxiu_v3',
  'longanzhi_v3',
  'longnan_v3',
  'longcheng_v3',
  'longanyue_v3',
  'longshange_v3',
  'loongdavid_v3',
  'loongtomoya_v3',
  'loongjihun_v3',
  'longniuniu_v3',
]);

test('默认模型/兜底音色/成本口径对齐 cosyvoice-v3-flash', () => {
  assert.equal(tts.DEFAULT_ALIYUN_MODEL, 'cosyvoice-v3-flash');
  assert.equal(tts.DEFAULT_ALIYUN_VOICE, 'longxiaochun_v3');
  assert.equal(pricing.DEFAULT_MODEL, 'cosyvoice-v3-flash');
  assert.equal(pricing.TTS_RATES['cosyvoice-v3-flash'], 1.0);
  assert.equal(pricing.TTS_RATES['cosyvoice-v3.5-flash'], 0.8);
  const d = tts.describe({ ttsProvider: 'aliyun', ttsApiKey: 'sk-test' });
  assert.equal(d.model, 'cosyvoice-v3-flash');
});

test('预置 aliyun 映射全部在 v3-flash 官方列表内，无旧无后缀 ID', () => {
  let mapped = 0;
  for (const p of voicePresets.PRESETS) {
    const id = voicePresets.mappedVoiceId(p, 'aliyun');
    if (!id) continue;
    mapped++;
    assert.ok(OFFICIAL_V3_FLASH_VOICES.has(id), p.presetId + ' 映射 ' + id + ' 不在官方 v3-flash 列表');
    assert.ok(/_v3$/.test(id) || id === 'longanyang', id + ' 应为 _v3 后缀（longanyang 为官方无后缀标杆音色）');
  }
  assert.ok(mapped >= 10, '应有至少 10 个已映射预置音色，实际 ' + mapped);
});

test('存量旧无后缀 ID 归一到 v3，复刻 voice_id 与 longanyang 不受影响', () => {
  assert.equal(voicePresets.normalizeAliyunVoiceId('longxiaochun'), 'longxiaochun_v3');
  assert.equal(voicePresets.normalizeAliyunVoiceId('longjing'), 'longanwen_v3');
  assert.equal(voicePresets.normalizeAliyunVoiceId('longyiyun'), 'longxiu_v3');
  assert.equal(voicePresets.normalizeAliyunVoiceId('longxiaochun_v3'), 'longxiaochun_v3');
  assert.equal(voicePresets.normalizeAliyunVoiceId('cosyvoice-v3-flash-zxab12-xyz'), 'cosyvoice-v3-flash-zxab12-xyz');
  assert.equal(voicePresets.normalizeAliyunVoiceId('longanyang'), 'longanyang');
  // 存量库记录（旧映射）解析时直接归一
  const stale = { presetId: 'pv-dh-f-01', providerVoices: { aliyun: 'longxiaochun' } };
  assert.equal(voicePresets.mappedVoiceId(stale, 'aliyun'), 'longxiaochun_v3');
  // ensurePresets 刷新存量映射且幂等
  const list = [{ id: 'x1', presetId: 'pv-dh-f-01', providerVoices: { aliyun: 'longxiaochun' } }];
  let n = 0;
  const changed = voicePresets.ensurePresets(list, () => 'id' + (++n), () => '2026-12-08T00:00:00Z');
  assert.ok(changed > 0);
  assert.equal(list[0].providerVoices.aliyun, 'longxiaochun_v3');
  assert.equal(voicePresets.ensurePresets(list, () => 'id' + (++n), () => '2026-12-08T00:00:00Z'), 0);
});

test('aliyunSynthUrl：留空/域名/api-v1/完整地址/旧路径的归一', () => {
  const u = tts._internal.aliyunSynthUrl;
  const want = 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer';
  assert.equal(u(''), want);
  assert.equal(u('https://dashscope.aliyuncs.com'), want);
  assert.equal(u('https://dashscope.aliyuncs.com/'), want);
  assert.equal(u('https://dashscope.aliyuncs.com/api/v1'), want);
  assert.equal(u(want), want);
  // 业务空间域名
  assert.equal(
    u('https://ws-example.cn-beijing.maas.aliyuncs.com'),
    'https://ws-example.cn-beijing.maas.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer'
  );
  // 旧 multimodal-generation 完整地址改写为 CosyVoice 接口
  assert.equal(
    u('https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation'),
    want
  );
});

test('synthesize(aliyun) mock：请求 URL/body 为 v3 口径，旧兜底音色被归一', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-tts-v3-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });

  const calls = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('cdn.example.com')) {
      return new Response(Buffer.from('ID3-mock'), { status: 200 });
    }
    calls.push({ url: String(url), body: JSON.parse(init.body), auth: init.headers.Authorization });
    return new Response(
      JSON.stringify({ output: { audio: { url: 'https://cdn.example.com/a.mp3' } } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };

  // 平台池存量配置：模型留空走新默认、兜底音色还是旧 longxiaochun
  const r = await tts.synthesize({
    text: '欢迎来到直播间',
    config: { ttsProvider: 'aliyun', ttsApiKey: 'sk-test', ttsVoice: 'longxiaochun', ttsRetries: 0 },
    dataDir: dir,
  });
  assert.equal(r.ok, true, r.reason || '');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.equal(calls[0].body.model, 'cosyvoice-v3-flash');
  assert.equal(calls[0].body.input.voice, 'longxiaochun_v3');
  assert.equal(calls[0].body.input.text, '欢迎来到直播间');
});

test('errorHint：阿里 418 / InvalidParameter 给出模型与音色版本不匹配指引', () => {
  const hint = tts._internal.errorHint(
    { provider: 'aliyun' },
    new Error('TTS 返回 400 {"code":"InvalidParameter","message":"Engine return error code: 418"}')
  );
  assert.match(hint, /模型与音色版本不匹配/);
  assert.match(hint, /cosyvoice-v3-flash/);
  assert.match(hint, /longxiaochun_v3/);
});

test('双模型分流：系统音色 v3-flash，克隆音色按记录/推断/历史配置走克隆模型', () => {
  assert.equal(tts.DEFAULT_ALIYUN_CLONE_MODEL, 'cosyvoice-v3.5-flash');
  assert.equal(tts.resolveAliyunSynthesisModel({ voiceKind: 'system', voiceId: 'longxiaochun_v3' }), 'cosyvoice-v3-flash');
  assert.equal(tts.resolveAliyunSynthesisModel({ voiceKind: 'clone', recordModel: 'cosyvoice-v3.5-flash', voiceId: 'x' }), 'cosyvoice-v3.5-flash');
  assert.equal(tts.resolveAliyunSynthesisModel({ voiceKind: 'clone', recordModel: 'cosyvoice-v2', voiceId: 'x' }), 'cosyvoice-v2');
  assert.equal(tts.inferAliyunCloneModel('cosyvoice-v3.5-flash-zxab12-xyz'), 'cosyvoice-v3.5-flash');
  assert.equal(tts.resolveAliyunSynthesisModel({ voiceKind: 'clone', voiceId: 'cosyvoice-v2-zxab12-xyz' }), 'cosyvoice-v2');
  // 存量无模型字段且 voice_id 无前缀：历史复刻配置 v2 优先；配置已切 v3-flash/为空则兜底历史默认 v3.5-flash
  assert.equal(tts.resolveAliyunSynthesisModel({ voiceKind: 'clone', voiceId: 'legacy-voice', cloneTargetModel: 'cosyvoice-v2' }), 'cosyvoice-v2');
  assert.equal(tts.resolveAliyunSynthesisModel({ voiceKind: 'clone', voiceId: 'legacy-voice', cloneTargetModel: 'cosyvoice-v3-flash' }), 'cosyvoice-v3.5-flash');
  assert.equal(tts.resolveAliyunSynthesisModel({ voiceKind: 'clone', voiceId: 'legacy-voice' }), 'cosyvoice-v3.5-flash');
});

test('synthesize(aliyun) 分流 mock：克隆音色请求 v3.5-flash + 克隆 voice_id', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-tts-split-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });
  const calls = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('cdn.example.com')) return new Response(Buffer.from('ID3-mock'), { status: 200 });
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ output: { audio: { url: 'https://cdn.example.com/a.mp3' } } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const model = tts.resolveAliyunSynthesisModel({ voiceKind: 'clone', recordModel: 'cosyvoice-v3.5-flash' });
  const r = await tts.synthesize({
    text: '克隆音色试听', voice: 'cosyvoice-v3.5-flash-zxab12-xyz', model,
    config: { ttsProvider: 'aliyun', ttsApiKey: 'sk-test', ttsModel: 'cosyvoice-v3-flash', ttsRetries: 0 },
    dataDir: dir,
  });
  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.model, 'cosyvoice-v3.5-flash');
  assert.equal(calls[0].body.model, 'cosyvoice-v3.5-flash');
  assert.equal(calls[0].body.input.voice, 'cosyvoice-v3.5-flash-zxab12-xyz');
});

test('cloneVoice 默认复刻目标 v3.5-flash 并回传 targetModel 供落库', async (t) => {
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ output: { voice_id: 'cosyvoice-v3.5-flash-zxab12-xyz' }, request_id: 'req-1' }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const r = await tts.cloneVoice({
    name: '测试克隆', url: 'https://example.com/sample.mp3', sampleSeconds: 12,
    config: { ttsProvider: 'aliyun', ttsApiKey: 'sk-test', ttsModel: 'cosyvoice-v3-flash' },
  });
  assert.equal(r.ok, true, r.reason || '');
  assert.equal(r.targetModel, 'cosyvoice-v3.5-flash');
  assert.equal(calls[0].body.input.target_model, 'cosyvoice-v3.5-flash');
});

test('pricing 双模型成本：系统 1.0、克隆 0.8、混合按占比', () => {
  assert.equal(pricing.SYSTEM_MODEL, 'cosyvoice-v3-flash');
  assert.equal(pricing.CLONE_MODEL, 'cosyvoice-v3.5-flash');
  assert.equal(pricing.blendedRate(0), 1.0);
  assert.equal(pricing.blendedRate(1), 0.8);
  assert.ok(Math.abs(pricing.blendedRate(0.5) - 0.9) < 1e-9);
  const split = pricing.costOf({ hours: 0, chars: 10000, cloneShare: 1 });
  assert.equal(split.rate, 0.8);
  assert.match(split.model, /split:/);
  const flagshipSystem = pricing.planMargin('flagship', { cloneShare: 0 });
  const flagshipClone = pricing.planMargin('flagship', { cloneShare: 1 });
  assert.ok(flagshipClone.gross > flagshipSystem.gross, '克隆占比越高成本越低');
});

test('server 分流接线：克隆记录 providerModel，合成按来源选模型', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(src, /item\.providerModel = r\.targetModel/);
  assert.match(src, /voiceKind = 'clone'/);
  assert.match(src, /resolveAliyunSynthesisModel/);
  assert.match(src, /voiceCloneTargetModel: 'cosyvoice-v3\.5-flash'/);
});
