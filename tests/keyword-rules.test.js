'use strict';
/**
 * 关键词规则引擎 + 弹幕合并窗口 的回归测试。
 * 运行：node --test tests/keyword-rules.test.js
 */
const test = require('node:test');
const assert = require('node:assert');

const kw = require('../lib/keyword-rules');
const { createMerger } = require('../lib/reply-merger');

const T = (text) => text.toLowerCase();

test('优先级：数字大的先命中，哪怕匹配方式更宽松', () => {
  const rules = [
    { id: 'low', keyword: '价格', reply: '低优先级', priority: 0, matchType: '精确' },
    { id: 'high', keyword: '价格', reply: '高优先级', priority: 9, matchType: '包含' },
  ];
  const r = kw.matchRules(T('价格'), rules, { scope: 's1' });
  assert.equal(r.hit.id, 'high');
});

test('同优先级按特异性：精确 > 前缀 > 正则 > 包含', () => {
  const rules = [
    { id: 'inc', keyword: '多少钱', reply: '包含', priority: 0, matchType: '包含' },
    { id: 're', keyword: '^多少钱$', reply: '正则', priority: 0, matchType: '正则' },
    { id: 'pre', keyword: '多少钱', reply: '前缀', priority: 0, matchType: '前缀' },
    { id: 'exact', keyword: '多少钱', reply: '精确', priority: 0, matchType: '精确' },
  ];
  assert.equal(kw.matchRules('多少钱', rules, {}).hit.id, 'exact');
  // 去掉精确，剩下的按前缀 > 正则 > 包含
  assert.equal(kw.matchRules('多少钱', rules.filter(r => r.id !== 'exact'), {}).hit.id, 'pre');
  assert.equal(kw.matchRules('多少钱', rules.filter(r => r.id === 'inc' || r.id === 're'), {}).hit.id, 're');
});

test('包含匹配不再被更长的句子误伤（精确/正则可收紧）', () => {
  const exact = [{ id: 'e', keyword: '多少钱', reply: 'R', matchType: '精确' }];
  assert.equal(kw.matchRules('这个多少钱都不值', exact, {}).hit, null);
  const inc = [{ id: 'i', keyword: '多少钱', reply: 'R', matchType: '包含' }];
  assert.ok(kw.matchRules('这个多少钱都不值', inc, {}).hit);
});

test('正则：能匹配数字价格，非法正则只让该条失效', () => {
  const ok = [{ id: 'num', keyword: '^\\d+\\s*元?$', reply: '价格', matchType: '正则' }];
  assert.equal(kw.matchRules('39元', ok, {}).hit.id, 'num');
  assert.equal(kw.matchRules('39元包邮吗', ok, {}).hit, null);

  const bad = [
    { id: 'bad', keyword: '([a-z', reply: 'x', matchType: '正则' },
    { id: 'good', keyword: '包邮', reply: '包邮说明', matchType: '包含' },
  ];
  const r = kw.matchRules('包邮吗', bad, {});
  assert.equal(r.hit.id, 'good');
  assert.equal(r.invalid.length, 1);
  assert.equal(r.invalid[0].id, 'bad');
  assert.match(r.invalid[0].error, /正则不合法/);
});

test('正则：嵌套量词与超长正则在编译期就被拒', () => {
  const r1 = kw.compileRules([{ id: 'a', keyword: '(a+)+$', reply: 'x', matchType: '正则' }]);
  assert.equal(r1.rules.length, 0);
  assert.match(r1.invalid[0].error, /嵌套量词/);

  const long = 'a'.repeat(200);
  const r2 = kw.compileRules([{ id: 'b', keyword: long, reply: 'x', matchType: '正则' }]);
  assert.equal(r2.rules.length, 0);
  assert.match(r2.invalid[0].error, /超过/);
});

test('同规则最小间隔：冷却中跳过，并继续看下一条命中规则', () => {
  kw.resetGates();
  const rules = [
    { id: 'r1', keyword: '价格', reply: 'A', matchType: '包含', priority: 5, minIntervalSeconds: 60 },
    { id: 'r2', keyword: '价格', reply: 'B', matchType: '包含', priority: 1 },
  ];
  const t0 = 1_000_000;
  const first = kw.matchRules('价格', rules, { scope: 'room1', nowMs: t0 });
  assert.equal(first.hit.id, 'r1');
  assert.equal(first.gated.length, 0);

  const second = kw.matchRules('价格', rules, { scope: 'room1', nowMs: t0 + 1000 });
  assert.equal(second.hit.id, 'r2', '高优先级规则冷却中，应回落到下一条');
  assert.equal(second.gated.length, 1);
  assert.equal(second.gated[0].id, 'r1');
  assert.equal(second.gated[0].waitMs, 59000);

  const third = kw.matchRules('价格', rules, { scope: 'room1', nowMs: t0 + 60000 });
  assert.equal(third.hit.id, 'r1', '冷却结束后重新可用');
});

test('同规则最小间隔按 scope 隔离（不同房间互不影响）', () => {
  kw.resetGates();
  const rules = [{ id: 'g', keyword: '包邮', reply: 'R', matchType: '包含', minIntervalSeconds: 60 }];
  const t0 = 2_000_000;
  assert.ok(kw.matchRules('包邮', rules, { scope: 'roomA', nowMs: t0 }).hit);
  assert.ok(kw.matchRules('包邮', rules, { scope: 'roomB', nowMs: t0 + 1 }).hit);
  assert.equal(kw.matchRules('包邮', rules, { scope: 'roomA', nowMs: t0 + 1 }).hit, null);
});

test('停用规则不参与；空关键词回报无效；英文忽略大小写', () => {
  const rules = [
    { id: 'off', keyword: '价格', reply: 'A', enabled: '停用' },
    { id: 'empty', keyword: '   ', reply: 'B' },
    { id: 'en', keyword: 'Price', reply: 'C', matchType: '包含' },
  ];
  const c = kw.compileRules(rules);
  assert.deepEqual(c.rules.map(r => r.id), ['en']);
  assert.ok(c.invalid.some(i => i.id === 'empty'));
  assert.equal(kw.matchRules(T('the PRICE is 39'), rules, {}).hit.id, 'en');
});

test('规则体检：重复 / 无回复 / 同优先级 / 非法正则都能报出来', () => {
  const list = [
    { id: '1', keyword: '价格', reply: 'A', matchType: '包含', priority: 0 },
    { id: '2', keyword: '价格', reply: 'B', matchType: '包含', priority: 0 },
    { id: '3', keyword: '库存', reply: '', matchType: '包含', priority: 0 },
    { id: '4', keyword: '([', reply: 'C', matchType: '正则' },
    { id: '5', keyword: '发货', reply: 'D', matchType: '包含', priority: 3 },
  ];
  const a = kw.auditRules(list);
  assert.equal(a.total, 5);
  assert.equal(a.active, 4);
  assert.equal(a.invalid, 1);
  const text = a.issues.map(i => i.level + ':' + i.text).join('\n');
  assert.match(text, /error:.*正则不合法/);
  assert.match(text, /warn:.*重复/);
  assert.match(text, /warn:.*没有回复内容/);
  assert.match(text, /info:.*优先级 0 有 3 条/);
});

test('合并窗口：窗口内多条只产生一个 leader，回复一次', async () => {
  const m = createMerger();
  const p1 = m.enqueue('k1', { text: '多少钱' }, { windowMs: 120, maxItems: 10 });
  const p2 = m.enqueue('k1', { text: '包邮吗' }, { windowMs: 120, maxItems: 10 });
  const p3 = m.enqueue('k1', { text: '有货吗' }, { windowMs: 120, maxItems: 10 });
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);

  assert.equal(r1.leader, true);
  assert.equal(r2.leader, false);
  assert.equal(r3.leader, false);
  assert.equal(r1.count, 3);
  assert.deepEqual(r1.texts, ['多少钱', '包邮吗', '有货吗']);
  assert.equal(r1.mergedText, '多少钱 ｜ 包邮吗 ｜ 有货吗');
  assert.equal(r2.count, 3, 'follower 拿到同一份快照');
});

test('合并窗口：条数达到上限立即触发，不等窗口结束', async () => {
  const m = createMerger();
  const t0 = Date.now();
  const ps = [
    m.enqueue('k2', { text: 'a' }, { windowMs: 5000, maxItems: 2 }),
    m.enqueue('k2', { text: 'b' }, { windowMs: 5000, maxItems: 2 }),
  ];
  const r = await ps[0];
  assert.equal(r.count, 2);
  assert.ok(Date.now() - t0 < 1000, '应立刻合并，不应等满 5 秒');
});

test('合并窗口：重复文本去重但计数保留', async () => {
  const m = createMerger();
  const ps = [
    m.enqueue('k3', { text: '666' }, { windowMs: 100, maxItems: 10 }),
    m.enqueue('k3', { text: '666' }, { windowMs: 100, maxItems: 10 }),
    m.enqueue('k3', { text: '多少钱' }, { windowMs: 100, maxItems: 10 }),
  ];
  const r = await ps[0];
  assert.equal(r.count, 3);
  assert.equal(r.unique, 2);
  assert.equal(r.dupes, 1);
  assert.equal(r.mergedText, '666 ｜ 多少钱');
});

test('合并窗口：不同房间互不干扰', async () => {
  const m = createMerger();
  const pa = m.enqueue('roomA', { text: 'A1' }, { windowMs: 100, maxItems: 10 });
  const pb = m.enqueue('roomB', { text: 'B1' }, { windowMs: 100, maxItems: 10 });
  const [ra, rb] = await Promise.all([pa, pb]);
  assert.equal(ra.count, 1);
  assert.equal(rb.count, 1);
  assert.equal(ra.leader && rb.leader, true);
});

test('合并窗口：窗口参数被夹到安全区间', async () => {
  const m = createMerger();
  const t0 = Date.now();
  const p = m.enqueue('k4', { text: 'x' }, { windowMs: 1, maxItems: 1 });
  const r = await p;
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 90, '窗口最小 100ms，不应立刻触发');
  assert.equal(r.count, 1);
});

test('dryRun：试匹配不消耗冷却，commitHit 之后才生效', () => {
  kw.resetGates();
  const rules = [{ id: 'd1', keyword: '包邮', reply: 'R', matchType: '包含', minIntervalSeconds: 60 }];
  const t0 = 3_000_000;
  // 模拟"多条弹幕逐条试匹配"：两次都应当能命中，且都不写入冷却
  assert.ok(kw.matchRules('包邮', rules, { scope: 's', nowMs: t0, dryRun: true }).hit);
  assert.ok(kw.matchRules('包邮', rules, { scope: 's', nowMs: t0 + 1, dryRun: true }).hit);
  // 真正选定后才 commit
  const hit = kw.matchRules('包邮', rules, { scope: 's', nowMs: t0 + 2, dryRun: true }).hit;
  kw.commitHit(hit, 's', t0 + 2);
  assert.equal(kw.matchRules('包邮', rules, { scope: 's', nowMs: t0 + 3 }).hit, null);
});

test('compareRules：优先级优先，其次特异性', () => {
  const a = { priority: 5, matchType: '包含' };
  const b = { priority: 1, matchType: '精确' };
  assert.ok(kw.compareRules(a, b) > 0, '高优先级胜出，哪怕匹配方式更宽松');
  const c = { priority: 5, matchType: '精确' };
  assert.ok(kw.compareRules(c, a) > 0, '同优先级下精确胜包含');
  assert.equal(kw.compareRules(a, a), 0);
});

test('合并语义：锚定正则在整段拼接文本上失效，逐条匹配才正确', () => {
  const rules = [{ id: 'num', keyword: '^\\d+\\s*元?$', reply: '价格', matchType: '正则' }];
  // 这正是"把多条拼成一段再匹配"会踩的坑
  assert.equal(kw.matchRules('39元 ｜ 包邮吗', rules, {}).hit, null);
  // 逐条匹配才对
  assert.ok(kw.matchRules('39元', rules, {}).hit);
});
