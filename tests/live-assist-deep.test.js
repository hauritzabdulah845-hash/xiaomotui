'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const live = require('../lib/live-assist');
const liveAi = require('../lib/live-ai');
const eng = require('../lib/live-engine');
const plan = require('../lib/audio-plan');

test('行业模板库与风格积木：至少 10 个行业、4 种风格与万能句库', () => {
  const inds = live.listIndustries();
  const styles = live.listStyles();
  const snips = live.listSnippetBank();
  assert.ok(inds.length >= 10);
  assert.ok(styles.length >= 4);
  assert.ok(snips.length >= 4);

  const gb = live.buildScript({
    scene: 'groupbuy',
    platform: 'meituan',
    industry: '餐饮美食',
    style: 'store',
    product: '双人川味火锅套餐',
    selling: '鲜切吊龙 + 现熬牛油锅底 + 周末不加价',
    price: '128元',
  });
  assert.equal(gb.length, 7);
  const fullText = gb.map((x) => x.text).join('\n');
  assert.match(fullText, /核销/);
  assert.match(fullText, /随时退/);
  assert.ok(fullText.length >= 450, '团购深度话术应足够饱满，实际 ' + fullText.length + ' 字');

  const vars = live.variants({
    scene: 'goods',
    platform: 'douyin',
    industry: '服饰穿搭',
    product: '冰丝防晒衣',
    selling: 'UPF50+防晒、凉感透气',
    price: '79元',
  }, 3);
  assert.equal(vars.length, 3);
  assert.notEqual(vars[0].paras[0].text, vars[1].paras[0].text);
});

test('话术合规一键洗白：将医疗/收益/紧迫词改写为安全表述且不破坏商品价格', () => {
  const dirty = '家人们这款神药保证能好、根治顽疾、全网最低只要79元、稳赚不赔、最后机会赶紧买！';
  const res = live.autoFixCompliance(dirty);
  assert.ok(res.fixedCount >= 5);
  assert.equal(res.afterAudit.hardCount, 0);
  assert.equal(res.afterAudit.softCount, 0);
  assert.match(res.text, /79元/);
});

test('同义泛化防重：生成多组 ||| 轮播池并支撑 splitScript + audio-plan 不重复轮播', () => {
  const raw = '欢迎来到直播间，这款便携榨汁杯今天只要79元，充一次电能打15杯，支持七天无理由退换。';
  const gen = live.generalizeVariants(raw, { count: 3 });
  assert.equal(gen.variants.length, 3);
  assert.ok(gen.pooledText.includes('|||'));
  gen.variants.forEach((v) => assert.match(v, /79元/));

  const segs = eng.splitScript('【开场】欢迎大家进直播间\n【卖点循环】' + gen.pooledText);
  assert.equal(segs.length, 2);
  assert.equal(segs[1].alts.length, 3);

  let st = plan.initState({
    mode: '1',
    scripts: segs.map((s, i) => ({ id: s.key || ('s' + i), name: s.name, text: s.text, alts: s.alts })),
  });
  const seenAlts = new Set();
  for (let i = 0; i < 6; i++) {
    const r = plan.planNext(st, 1000 + i * 10000, { rnd: () => ((i * 0.37) % 1) });
    st = r.state;
    if (r.item && r.item.name === '卖点循环') seenAlts.add(r.item.text);
  }
  assert.ok(seenAlts.size >= 2, '循环播放同一段落时应随机抽出不同防重变体');
});

test('四维弹幕屏蔽与 AI 生成降级/直出闭环', async () => {
  const guards = {
    hostNicknames: ['主播小雅', '场控号'],
    blockedUsers: ['黑粉001'],
    blockedQuestionWords: ['外挂', '脚本引流'],
    blockedReplyWords: ['加微', '私聊转账'],
  };
  assert.equal(live.checkBarrageGuard({ nickname: '主播小雅', content: '欢迎大家', guards }).layer, 'hostEcho');
  assert.equal(live.checkBarrageGuard({ nickname: '黑粉001', content: '多少钱', guards }).layer, 'blockedUser');
  assert.equal(live.checkBarrageGuard({ nickname: '路人甲', content: '你这用外挂了吗', guards }).layer, 'blockedQuestion');
  assert.equal(live.checkBarrageGuard({ nickname: '路人乙', content: '冰丝防晒衣怎么买', guards }).pass, true);
  assert.equal(live.checkReplyGuard({ reply: '请加微联系客服', guards }).pass, false);

  // 未配置 AI 时优雅降级本地行业深度引擎
  const localOut = await liveAi.generateStructuredScriptWithAI({
    brief: { scene: 'goods', industry: '美业丽人', product: '水光护理套餐', price: '198元' },
    count: 2,
    ai: { configured: () => false },
  });
  assert.equal(localOut.source, 'local');
  assert.equal(localOut.versions.length, 2);

  // 配置 mock AI 时直出并自动清洗红线词
  const mockAi = {
    configured: () => true,
    chat: async () => JSON.stringify([
      { name: '开场留人', text: '全网最低价来了，先停一下看我们这款水光护理套餐！' },
      { name: '核心体验', text: '到店温和补水舒缓，全程无隐形推销，详情页写得清清楚楚。' },
      { name: '核销保障', text: '团购只要198元，支持随时退和过期自动退，不用不花钱。' },
    ]),
  };
  const aiOut = await liveAi.generateStructuredScriptWithAI({
    brief: { scene: 'groupbuy', industry: '美业丽人', product: '水光护理套餐', price: '198元' },
    count: 1,
    ai: mockAi,
  });
  assert.equal(aiOut.source, 'ai');
  assert.equal(aiOut.versions[0].paras.length, 3);
  assert.ok(!aiOut.versions[0].paras[0].text.includes('全网最低'), 'AI 产物里的极限词应被自动洗白');
});
