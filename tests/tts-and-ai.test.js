/**
 * Batch 1 测试 1：TTS 方言/语种/多音字/计费与缓存 + Voice Clone 2.0 + Live AI 改写/翻译/带货问答
 * 运行：node --test tests/tts-and-ai.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tts = require('../lib/tts');
const vc = require('../lib/voice-clone');
const liveAi = require('../lib/live-ai');

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'zx-tts-'));
}

test('tts: 默认百炼模型为 cosyvoice-v3-flash（支持系统音色）且多音字规则替换准确', () => {
  assert.equal(tts.DEFAULT_ALIYUN_MODEL, 'cosyvoice-v3-flash');
  assert.equal(tts.DEFAULT_ALIYUN_VOICE, 'longxiaochun_v3');
  const d = tts.describe({ ttsProvider: 'aliyun', ttsApiKey: 'sk-test' });
  assert.equal(d.model, 'cosyvoice-v3-flash');

  const r = tts.applyPolyphoneRules('重要活动今天重新开场，行业领先', '重=chong2, 行=hang2');
  assert.equal(r.applied, 2);
  assert.ok(r.text.includes('chong2要活动今天chong2新开场'));
  assert.ok(r.text.includes('hang2业领先'));
});

test('tts: billableChars 正确按阿里百炼 1汉字=2字符 与火山 1汉字=1字符 统计', () => {
  // 2 个汉字 + 2 个字母数字 = 2*2 + 2 = 6
  assert.equal(tts.billableChars('你好AB', 'aliyun', 'cosyvoice-v3.5-flash'), 6);
  // 火山引擎：1 字符 = 1
  assert.equal(tts.billableChars('你好AB', 'volc', 'doubao-2.0'), 4);
});

test('tts: normalizeLanguageHint 支持 10 语种与方言提示', () => {
  assert.equal(tts.normalizeLanguageHint('英语', ''), 'en');
  assert.equal(tts.normalizeLanguageHint('日语', ''), 'ja');
  assert.equal(tts.normalizeLanguageHint('中文', '粤语'), 'yue');
  assert.equal(tts.normalizeLanguageHint('中文', '广东'), 'yue');
  assert.equal(tts.normalizeLanguageHint('中文', '普通话'), 'zh');
});

test('tts: synthesize 透传方言 instruction、支持两步音频下载，并精准计算缓存命中省字数', async (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });

  const calls = [];
  global.fetch = async (url, init) => {
    if (String(url).includes('cdn.example.com')) {
      return new Response(Buffer.from('ID3-mock-mp3-data'), {
        status: 200,
        headers: { 'Content-Type': 'audio/mpeg' },
      });
    }
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    return new Response(JSON.stringify({ output: { audio: { url: 'https://cdn.example.com/mock.mp3' } } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const cfg = { ttsProvider: 'aliyun', ttsApiKey: 'sk-test', ttsVoice: 'longanhuan_v3', ttsRetries: 0 };
  const r1 = await tts.synthesize({
    text: '欢迎来到直播间',
    dialect: '四川',
    language: '中文',
    polyphoneRules: '欢迎=huan1ying2',
    config: cfg,
    dataDir: dir,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.cached, false);
  assert.ok(r1.billableChars > 0);
  assert.equal(r1.appliedPolyphone, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.model, 'cosyvoice-v3-flash');
  assert.equal(calls[0].url, 'https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.equal(calls[0].body.input.voice, 'longanhuan_v3');
  assert.equal(calls[0].body.input.instruction, '请用四川话表达。');
  assert.equal(calls[0].body.input.language_hints, undefined, '中文默认不强制传 language_hints');

  // 相同参数第二次调用命中磁盘缓存：零网络请求且 savedChars > 0
  const r2 = await tts.synthesize({
    text: '欢迎来到直播间',
    dialect: '四川',
    language: '中文',
    polyphoneRules: '欢迎=huan1ying2',
    config: cfg,
    dataDir: dir,
  });
  assert.equal(r2.ok, true);
  assert.equal(r2.cached, true);
  assert.equal(r2.billableChars, 0);
  assert.ok(r2.savedChars > 0);
  assert.equal(calls.length, 1, '命中缓存不得重复请求远端 TTS');
});

test('tts: 老模型拒绝 instruction 时自动剥离重试并成功出声', async (t) => {
  const dir = makeTmpDir();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });

  let n = 0;
  global.fetch = async (url, init) => {
    if (String(url).includes('cdn.example.com')) {
      return new Response(Buffer.from('mp3-ok'), { status: 200 });
    }
    n++;
    const body = JSON.parse(init.body);
    if (n === 1 && body.input.instruction) {
      return new Response(JSON.stringify({ code: 'InvalidParameter', message: 'instruction unsupported' }), { status: 400 });
    }
    return new Response(JSON.stringify({ output: { audio: { url: 'https://cdn.example.com/ok.mp3' } } }), { status: 200 });
  };

  const r = await tts.synthesize({
    text: '老模型测试',
    voice: 'longanhuan_v3',
    dialect: '四川',
    config: { ttsProvider: 'aliyun', ttsApiKey: 'sk', ttsModel: 'cosyvoice-v1', ttsRetries: 0 },
    dataDir: dir,
  });
  assert.equal(r.ok, true);
  assert.equal(n, 2);
});

test('voice-clone: 火山 V3 create/query 与 custom query/delete 完整闭环', async (t) => {
  const origFetch = global.fetch;
  t.after(() => { global.fetch = origFetch; });

  const seen = [];
  global.fetch = async (url, init) => {
    const body = init && init.body ? JSON.parse(init.body) : null;
    seen.push({ url: String(url), body });
    const u = String(url);
    if (u.includes('example.com/a.mp3')) {
      return new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 });
    }
    if (u.includes('/api/v3/tts/get_voice')) {
      return new Response(JSON.stringify({ status: 2 }), { status: 200 });
    }
    if (body && body.action === 'query_voice') {
      return new Response(JSON.stringify({ status: 'OK' }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: true, request_id: 'req_v3' }), { status: 200 });
  };

  const vcfg = { ttsProvider: 'volc', ttsApiKey: 'volc-tok', ttsModel: 'app123', ttsBaseUrl: 'https://openspeech.bytedance.com/api/v1/tts' };
  const c1 = await vc.buildClone({ name: '火山测试', url: 'https://example.com/a.mp3', language: '英语', settings: vcfg });
  assert.equal(c1.ok, true);
  assert.ok(String(c1.voiceId).startsWith('zx_'), 'V3 后付费应返回 zx_ 自定义代号：' + c1.voiceId);
  const create = seen.find(h => h.url.includes('/api/v3/tts/voice_clone'));
  assert.ok(create, '应调用 V3 voice_clone');
  assert.equal(create.body.speaker_id, 'custom_speaker_id');
  assert.equal(create.body.custom_speaker_id, c1.voiceId);
  assert.equal(create.body.audio.data, Buffer.from([1, 2, 3, 4]).toString('base64'));

  const q1 = await vc.queryClone(c1.voiceId, vcfg);
  assert.equal(q1.status, '训练完成');

  const ccfg = { ttsProvider: 'custom', ttsBaseUrl: 'https://my-tts.example.com/clone', ttsApiKey: 'k' };
  const q2 = await vc.queryClone('cv-99', ccfg);
  assert.equal(q2.status, '训练完成');
  const d2 = await vc.deleteClone('cv-99', ccfg);
  assert.equal(d2.ok, true);
});

test('live-ai: rewriteLiveLine 按模式改写并触发合规红线拦截', async () => {
  // off 模式不走 LLM，原样走 local 通道
  const off = await liveAi.rewriteLiveLine({ text: '原话术测试', mode: 'off', ai: { configured: () => true } });
  assert.equal(off.text, '原话术测试');
  assert.equal(off.source, 'local');

  // AI 改写含红线词时自动丢弃，退回安全原句
  const badAi = {
    configured: () => true,
    chat: async () => '全网最低价绝对有效包治百病',
  };
  const guarded = await liveAi.rewriteLiveLine({
    text: '这款产品材质扎实，直播间专属补贴价很划算。',
    mode: 'humanized',
    customerPrompt: '语气干脆利落',
    ai: badAi,
  });
  assert.equal(guarded.source, 'compliance-fallback');
  assert.ok(guarded.text.includes('材质扎实'));

  // 合规 AI 改写正常返回
  const goodAi = {
    configured: () => true,
    chat: async () => '欢迎刚进来的朋友，这款材质特别扎实，今天直播间补贴价非常划算！',
  };
  const ok = await liveAi.rewriteLiveLine({
    text: '这款产品材质扎实',
    mode: 'free',
    product: { name: '便携榨汁杯', price: 79, sellingPoints: ['600ml容量', 'Type-C充电'] },
    ai: goodAi,
  });
  assert.equal(ok.source, 'ai');
  assert.ok(ok.text.includes('材质'));
});

test('live-ai: translateForLive 支持多语种，replyBulletWithAI 依据商品素材回答', async () => {
  const tr = await liveAi.translateForLive({
    text: '欢迎来到直播间，现在下单立减20元',
    targetLanguage: '英语',
    ai: {
      configured: () => true,
      chat: async () => 'Welcome to our livestream! Order now for $20 off.',
    },
  });
  assert.equal(tr.translated, true);
  assert.match(tr.text, /Welcome/);

  const zh = await liveAi.translateForLive({ text: '不变中文', targetLanguage: '中文' });
  assert.equal(zh.translated, false);
  assert.equal(zh.text, '不变中文');

  // 违禁弹幕直接阻断
  const blocked = await liveAi.replyBulletWithAI({
    question: '加微信私下转账返现',
    nickname: '路人',
  });
  assert.equal(blocked.blocked, true);

  // 未命中本地规则时走 AI + 商品素材依据
  const r = await liveAi.replyBulletWithAI({
    question: '这个杯子充电方便吗',
    nickname: '小鹿',
    product: { name: '便携榨汁杯 600ml', price: 79, sellingPoints: ['Type-C 充电', '打 15 杯'] },
    customerPrompt: '热情简洁回答',
    ai: {
      configured: () => true,
      chat: async () => '小鹿您好，这款便携榨汁杯用 Type-C 充电很方便，充满一次能打 15 杯，今天活动价 79 元。',
    },
  });
  assert.equal(r.blocked, false);
  assert.equal(r.source, 'ai');
  assert.ok(r.reply.includes('Type-C'));
});
