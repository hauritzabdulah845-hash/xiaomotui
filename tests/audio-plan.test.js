/**
 * 音频编排引擎 + TTS 适配层 回归用例
 * 运行：node --test tests/audio-plan.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const plan = require('../lib/audio-plan');
const tts = require('../lib/tts');

/** 确定性随机：依次返回给定序列，用完循环 */
function seq(values) {
  let i = 0;
  return () => values[i++ % values.length];
}

/* ---------------- 模式识别 ---------------- */

test('模式识别：id / key / 中文名 都能认', () => {
  assert.equal(plan.normalizeMode('4'), 'fragment');
  assert.equal(plan.normalizeMode('fragment'), 'fragment');
  assert.equal(plan.normalizeMode('碎片化音频模式'), 'fragment');
  assert.equal(plan.normalizeMode('3'), 'assistant');
  assert.equal(plan.normalizeMode(7), 'remix');
  assert.equal(plan.normalizeMode('不存在'), 'off');
  assert.equal(plan.normalizeMode(null), 'off');
});

test('八种模式齐全且 value 与同行一致', () => {
  const vals = Object.values(plan.MODES).map((m) => m.value).sort();
  assert.deepEqual(vals, ['0', '1', '2', '3', '4', '5', '6', '7']);
  assert.equal(plan.MODES.assistant.playScript, false, '助播模式不播稿');
  assert.equal(plan.MODES.chatty.aiReply, true, '唠星人只互动');
});

/* ---------------- 碎音频切分 ---------------- */

test('碎音频切分：总时长对齐、条数合理、长度有抖动', () => {
  const total = 6 * 3600 * 1000; // 6 小时
  const chunks = plan.chunkPlan(total, 30, seq([0.05, 0.3, 0.55, 0.8, 0.95, 0.42]));
  assert.ok(chunks.length > 600, '6 小时切 30 秒应得到 600+ 条，实际 ' + chunks.length);
  assert.equal(chunks[0].startMs, 0);
  assert.ok(chunks[chunks.length - 1].endMs <= total);
  const durs = new Set(chunks.slice(0, 20).map((c) => c.durMs));
  assert.ok(durs.size > 3, '长度应有抖动，不应全等');
  // 连续无空洞
  for (let i = 1; i < 200; i++) assert.equal(chunks[i].startMs, chunks[i - 1].endMs);
});

test('碎音频切分：异常输入不炸', () => {
  assert.deepEqual(plan.chunkPlan(0, 30), []);
  assert.deepEqual(plan.chunkPlan(-5, 30), []);
  assert.ok(Array.isArray(plan.chunkPlan(10000, 1)));
});

/* ---------------- 过滤 ---------------- */

test('过滤词命中就跳过该条碎音频', () => {
  const cfg = { skipWords: ['不能说'] };
  assert.equal(plan.shouldSkipAudio({ url: 'a', durMs: 5000, text: '这句不能说' }, cfg), true);
  assert.equal(plan.shouldSkipAudio({ url: 'a', durMs: 5000, text: '这句可以' }, cfg), false);
  assert.equal(plan.shouldSkipAudio({ url: '', durMs: 5000 }, cfg), true, '没地址跳过');
  assert.equal(plan.shouldSkipAudio({ url: 'a', durMs: 800 }, cfg), true, '太短跳过');
});

/* ---------------- 编排：AI 稿 ---------------- */

test('关闭模式：按顺序循环播话术，播完回到第一段', () => {
  let st = plan.initState({
    mode: '2',
    scripts: [{ text: '第一段' }, { text: '第二段' }],
  });
  const seen = [];
  for (let i = 0; i < 4; i++) {
    const r = plan.planNext(st, 1000 * i, { rnd: seq([0.5]) });
    seen.push(r.item.text);
    st = r.state;
  }
  assert.deepEqual(seen, ['第一段', '第二段', '第一段', '第二段']);
  assert.equal(st.playedCount, 4);
});

test('无话术时返回 idle 而不是报错', () => {
  const st = plan.initState({ mode: '2', scripts: [] });
  const r = plan.planNext(st, 0, { rnd: seq([0.5]) });
  assert.equal(r.action, 'idle');
  assert.equal(r.item, null);
});

/* ---------------- 编排：碎片化 ---------------- */

test('碎片化模式：主音频占比 100 时只出主音频', () => {
  let st = plan.initState({
    mode: '4',
    hostRatio: 100,
    scripts: [{ text: 'Ai话术一' }],
    hostAudios: [{ id: 'h1', url: 'u1', durMs: 20000 }],
    auxAudios: [{ id: 'a1', url: 'u2', durMs: 20000 }],
    hostGapSec: 0,
    auxGapSec: 0,
  });
  const r = plan.planNext(st, 100000, { rnd: seq([0.99]) });
  assert.equal(r.action, 'host');
  assert.equal(r.item.id, 'h1');
});

test('碎片化模式：没有上传素材时退化成 AI 稿，不卡住直播', () => {
  const st = plan.initState({ mode: '4', hostRatio: 50, scripts: [{ text: '兜底话术' }] });
  const r = plan.planNext(st, 0, { rnd: seq([0.1]) });
  assert.equal(r.action, 'script');
  assert.equal(r.item.text, '兜底话术');
});

test('碎片化模式：主辅交替出现', () => {
  let st = plan.initState({
    mode: '4',
    hostRatio: 50,
    scripts: [{ text: 'x' }],
    hostAudios: [{ id: 'h', url: 'u', durMs: 20000 }],
    auxAudios: [{ id: 'a', url: 'u2', durMs: 20000 }],
    hostGapSec: 0, auxGapSec: 0,
  });
  const rnd = seq([0.1, 0.9]); // 必须在循环外，否则每轮都从头取、恒定选同一分支
  const acts = [];
  for (let i = 0; i < 6; i++) {
    const r = plan.planNext(st, 1000 * i, { rnd });
    acts.push(r.action);
    st = r.state;
  }
  assert.ok(acts.includes('host'), '应出现主音频');
  assert.ok(acts.includes('aux'), '应出现辅音频，实际：' + acts.join(','));
});

/* ---------------- 编排：助播 / 二创 ---------------- */

test('助播模式：无互动时 idle，不播稿', () => {
  const st = plan.initState({ mode: '3', scripts: [{ text: '不该播' }] });
  const r = plan.planNext(st, 0, { rnd: seq([0.5]) });
  assert.equal(r.action, 'idle');
});

test('二创模式：只播二创音频', () => {
  const st = plan.initState({
    mode: '7',
    remixAudios: [{ id: 'r1', url: 'u', durMs: 9000 }],
  });
  const r = plan.planNext(st, 0, { rnd: seq([0.5]) });
  assert.equal(r.action, 'remix');
  assert.equal(r.item.id, 'r1');
});

test('防连续重复：下一条撞上刚播过的 id 时顺延', () => {
  let st = plan.initState({
    mode: '4', hostRatio: 100, hostGapSec: 0,
    scripts: [{ text: 'x' }],
    hostAudios: [{ id: 'H1', url: 'u', durMs: 20000 }, { id: 'H2', url: 'u', durMs: 20000 }],
  });
  // 人为制造「游标指向 H1、上一条也是 H1」的场景
  st = Object.assign({}, st, { lastItemId: 'H1', cursor: { script: 0, host: 0, aux: 0, remix: 0 } });
  const r = plan.planNext(st, 100000, { rnd: () => 0.05 });
  assert.equal(r.item.id, 'H2', '应顺延到 H2，不该连播 H1');
  assert.equal(r.state.lastItemId, 'H2', '本轮 id 要记进状态供下一轮比对');
});

test('防连续重复：池里只有一条时不误跳', () => {
  let st = plan.initState({
    mode: '4', hostRatio: 100, hostGapSec: 0,
    scripts: [{ text: 'x' }],
    hostAudios: [{ id: 'H1', url: 'u', durMs: 20000 }],
  });
  st = Object.assign({}, st, { lastItemId: 'H1' });
  const r = plan.planNext(st, 100000, { rnd: () => 0.05 });
  assert.equal(r.action, 'host');
  assert.equal(r.item.id, 'H1', '没别的可选时应照常播，不能返回空');
});

/* ---------------- 强制插播 ---------------- */

test('强制插播优先于一切，且先进先出', () => {
  let st = plan.initState({ mode: '2', scripts: [{ text: '稿' }] });
  st = plan.pushForced(st, { kind: '插话', text: '第一条插话' });
  st = plan.pushForced(st, { kind: '报时', text: '第二条报时' });
  const r1 = plan.planNext(st, 0, { rnd: seq([0.5]) });
  assert.equal(r1.action, 'forced');
  assert.equal(r1.item.text, '第一条插话');
  const r2 = plan.planNext(r1.state, 1, { rnd: seq([0.5]) });
  assert.equal(r2.item.text, '第二条报时');
  const r3 = plan.planNext(r2.state, 2, { rnd: seq([0.5]) });
  assert.equal(r3.action, 'script', '插播完回到正常播报');
});

/* ---------------- 随机化 ---------------- */

test('语速与停顿在设定区间内随机，且不越界', () => {
  const st = plan.initState({ mode: '2', scripts: [{ text: 'x' }], speedRange: [0.9, 1.1], pauseRange: [1, 3] });
  const speeds = [];
  for (let i = 0; i < 20; i++) {
    const r = plan.planNext(st, i, { rnd: Math.random });
    speeds.push(r.speed);
    assert.ok(r.speed >= 0.9 && r.speed <= 1.1, '语速越界：' + r.speed);
    assert.ok(r.pauseMs >= 1000 && r.pauseMs <= 3000, '停顿时长越界：' + r.pauseMs);
  }
  assert.ok(new Set(speeds).size > 5, '语速应随机，不该固定');
});

/* ---------------- 失败自愈 ---------------- */

test('5 分钟内失败 10 次触发强制换签名，窗口过后自动恢复', () => {
  let st = plan.initState({ mode: '2' });
  const t0 = 1000000;
  let tripped = false;
  for (let i = 0; i < 10; i++) {
    const r = plan.recordFailure(st, t0 + i * 1000);
    st = r.state;
    if (r.tripped) tripped = true;
  }
  assert.equal(tripped, true);
  assert.equal(plan.forceRefreshActive(st, t0 + 20000), true, '触发后应处于强制刷新期');
  assert.equal(plan.forceRefreshActive(st, t0 + 10 * 60 * 1000), false, '窗口过后应恢复');
});

test('零星失败不触发强制刷新', () => {
  let st = plan.initState({ mode: '2' });
  for (let i = 0; i < 3; i++) {
    const r = plan.recordFailure(st, 1000 + i * 1000);
    st = r.state;
    assert.equal(r.tripped, false);
  }
});

/* ---------------- 开播自检 ---------------- */

test('开播自检：缺素材要说清楚缺什么', () => {
  const st = plan.initState({ mode: '4', scripts: [{ text: 'x' }] });
  const v = plan.validate(st, {});
  assert.equal(v.ok, false);
  assert.ok(v.problems.some((p) => p.includes('碎音频-主')));

  const st2 = plan.initState({ mode: '2', scripts: [{ text: 'x' }] });
  assert.equal(plan.validate(st2, {}).ok, true);
});

test('全自由模式缺商品描述要拦住', () => {
  const st = plan.initState({ mode: '0', scripts: [{ text: 'x' }] });
  const v = plan.validate(st, {});
  assert.equal(v.ok, false);
  assert.ok(v.problems.some((p) => p.includes('商品')));
  assert.equal(plan.validate(st, { goods: '保温杯 39 元' }).ok, true);
});

/* ---------------- TTS ---------------- */

test('TTS：时长估算随字数增长、随语速缩短', () => {
  const short = tts.estDurationMs('你好', 1);
  const long = tts.estDurationMs('你好'.repeat(50), 1);
  assert.ok(long > short);
  const fast = tts.estDurationMs('你好'.repeat(50), 2);
  assert.ok(fast < long, '语速 2 倍应更短');
  assert.equal(tts.estDurationMs('', 1), 0);
});

test('TTS：未配置时降级为 text-only，不抛错', async () => {
  const r = await tts.synthesize({ text: '你好', config: {} });
  assert.equal(r.ok, false);
  assert.equal(r.mode, 'text-only');
  assert.ok(r.durationMs > 0, '仍要给出估算时长，供排时间轴');
  assert.ok(r.reason.includes('未配置'));
});

test('TTS：能力描述不泄露密钥', () => {
  const d = tts.describe({ ttsProvider: 'openai', ttsApiKey: 'sk-secret-123', ttsModel: 'tts-1' });
  assert.equal(d.configured, true);
  assert.equal(d.provider, 'openai');
  assert.ok(!JSON.stringify(d).includes('sk-secret-123'), '不能带出密钥');
});

test('TTS：custom 供应商只需 baseUrl 就算已配置', () => {
  assert.equal(tts.configured({ ttsProvider: 'custom', ttsBaseUrl: 'http://127.0.0.1:9880/tts' }), true);
  assert.equal(tts.configured({ ttsProvider: 'openai' }), false, '缺 key 不算配置好');
});
