'use strict';
/**
 * 直播播控引擎回归测试
 * 运行：node --test tests/live-engine.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const eng = require('../lib/live-engine');

const T0 = new Date(2026, 11, 1, 9, 0, 0).getTime();
const mkTask = (patch) => eng.defaultTask(Object.assign({
  id: 't1',
  stream: [
    { key: 'a', name: '开场', text: '一'.repeat(40) },
    { key: 'b', name: '讲解', text: '二'.repeat(40), minutes: 2 },
    { key: 'c', name: '循环', text: '三'.repeat(40), loop: true },
  ],
}, patch || {}));

test('时间轴：按字数折算时长，显式 minutes 优先，loop 起点可求', () => {
  const tl = eng.buildTimeline([
    { name: 'a', text: '一'.repeat(40) },          // 40 字 / 4 = 10s
    { name: 'b', text: '二'.repeat(8), minutes: 2 }, // 显式 2 分钟
    { name: 'c', text: '三'.repeat(40), loop: true },
  ]);
  assert.equal(tl.items[0].durMs, 10000);
  assert.equal(tl.items[1].durMs, 120000);
  assert.equal(tl.loopFrom, 2);
  assert.equal(tl.items[2].startMs, 130000);
  assert.equal(tl.totalMs, 140000);
});

test('时间轴：极短文本也有最短时长，不会一段 0 秒', () => {
  const tl = eng.buildTimeline([{ name: 'a', text: '好' }]);
  assert.ok(tl.items[0].durMs >= 8000, '应不小于 8 秒');
});

test('状态机：开播 → 暂停 → 恢复 → 关播，暂停期间不累计时长', () => {
  let t = mkTask();
  let r = eng.start(t, T0);
  t = r.task;
  assert.equal(t.status, '直播中');

  t = eng.pause(t, T0 + 10000).task;
  assert.equal(t.status, '已暂停');
  const pausedAt = eng.elapsedMs(t, T0 + 60000);
  assert.equal(pausedAt, 10000, '暂停后时间不再累加');

  t = eng.resume(t, T0 + 60000).task;
  assert.equal(t.status, '直播中');
  assert.equal(eng.elapsedMs(t, T0 + 70000), 20000, '恢复后继续累加');

  t = eng.stop(t, T0 + 70000).task;
  assert.equal(t.status, '已结束');
});

test('状态机：已结束再开播会清零计时', () => {
  let t = eng.start(mkTask(), T0).task;
  t = eng.stop(t, T0 + 5000).task;
  assert.equal(t.status, '已结束');
  t = eng.start(t, T0 + 10000).task;
  assert.equal(t.progress.elapsedMs, 0, '重新开播应从零开始');
});

test('播控：next / seek 结束后停在合法区间', () => {
  let t = eng.start(mkTask(), T0).task;
  t = eng.seek(t, 1, T0 + 1000).task;
  assert.equal(eng.computeState(t, T0 + 2000).cursor, 1);
  const r = eng.next(t, T0 + 2000);
  assert.equal(eng.computeState(r.task, T0 + 3000).cursor, 2);
  // 越界 seek 会被夹到最后一页
  const last = eng.seek(t, 999, T0 + 2000).task;
  assert.equal(eng.computeState(last, T0 + 2500).cursor, 2);
});

test('循环段：超过总时长后回绕到循环起点，不会结束', () => {
  let t = eng.start(mkTask(), T0).task;
  const st = eng.computeState(t, T0 + 300000);
  assert.equal(st.looped, true);
  assert.equal(st.cursor, 2, '回绕后停在循环段');
});

test('报时：整点对齐到下一个整点，半点对齐到 :00/:30', () => {
  const at = new Date(2026, 11, 1, 10, 7, 0).getTime();
  const hourly = eng.nextTellTimeAt({ enabled: true, style: '仅整点' }, at);
  assert.equal(new Date(hourly).getMinutes(), 0);
  assert.equal(new Date(hourly).getHours(), 11);

  const half = eng.nextTellTimeAt({ enabled: true, style: '每半点' }, at);
  assert.equal(new Date(half).getMinutes(), 30);
  assert.equal(new Date(half).getHours(), 10);
});

test('报时：免打扰时段整体跳过', () => {
  const late = new Date(2026, 11, 1, 23, 30, 0).getTime();
  const next = eng.nextTellTimeAt({ enabled: true, style: '完整', quietStart: '23:00', quietEnd: '08:00' }, late);
  const d = new Date(next);
  assert.equal(d.getHours(), 8, '应跳到次日 08:00');
  assert.equal(d.getDate(), 2);
});

test('报时：关闭后不再报', () => {
  assert.equal(eng.nextTellTimeAt({ enabled: false, style: '完整' }, T0), null);
});

test('报时文案：完整 / 自定义 / 人数开关', () => {
  const at = new Date(2026, 11, 1, 10, 30, 0).getTime();
  const full = eng.renderTellTime({ style: '完整', withOnline: true }, at, { online: 128 });
  assert.match(full, /上午10点30分/);
  assert.match(full, /128 人在线/);

  const noOnline = eng.renderTellTime({ style: '完整', withOnline: false }, at, { online: 128 });
  assert.ok(!/128/.test(noOnline), '关闭人数后不该出现人数');

  const custom = eng.renderTellTime(
    { style: '自定义', template: '现在{hour12}点{minuteCn}，{online}' },
    at,
    { online: 0 }
  );
  assert.match(custom, /现在10点三十/);
});

test('插话：未到冷场阈值不触发，达到阈值触发，超过每小时上限不触发', () => {
  const cfg = { enabled: true, idleSeconds: 90, maxPerHour: 3 };
  assert.equal(eng.insertPlan(cfg, { idleMs: 10000, countThisHour: 0, now: T0 }).due, false);
  const hit = eng.insertPlan(cfg, { idleMs: 120000, countThisHour: 1, now: T0, seed: 't1' });
  assert.equal(hit.due, true);
  assert.ok(hit.text.length > 0);
  assert.equal(eng.insertPlan(cfg, { idleMs: 999999, countThisHour: 3, now: T0 }).due, false);
  assert.equal(eng.insertPlan({ enabled: false }, { idleMs: 999999, countThisHour: 0, now: T0 }).due, false);
});

test('声音轮换：非循环段用主播，循环段用助播并按分钟轮换', () => {
  const t = mkTask({ voice: { anchor: 'A', partners: ['P1', 'P2'], rotateMinutes: 1 } });
  t.status = '直播中';
  t.progress = { elapsedMs: 0, runningSince: T0 };
  assert.equal(eng.voicePlan(t, T0 + 1000).role, '主播');
  // 第 3 段从 2 分 10 秒左右开始（40 字 = 10s + 120s）
  const loopAt = T0 + 135000;
  const p = eng.voicePlan(t, loopAt);
  assert.equal(p.role, '助播');
  assert.ok(['P1', 'P2'].includes(p.voiceId));
});

test('tick：同一时间只报一次，不重复补报', () => {
  const t = mkTask();
  const started = eng.start(t, new Date(2026, 11, 1, 10, 0, 20).getTime()).task;
  const once = eng.tick(started, new Date(2026, 11, 1, 10, 30, 5).getTime(), { online: 10 });
  assert.ok(once.events.some((e) => e.type === '报时'), '跨过 10:30 应报时');
  const twice = eng.tick(once.task, new Date(2026, 11, 1, 10, 30, 10).getTime(), { online: 10 });
  assert.ok(!twice.events.some((e) => e.type === '报时'), '十秒后不应重复报时');
});

test('tick：未开播不产生任何事件', () => {
  const t = mkTask();
  assert.equal(eng.tick(t, T0 + 600000).events.length, 0);
});

test('话术分段：优先按【小标题】切，并给「循环/卖点」段打循环标记', () => {
  const blocks = eng.splitScript(
    '【开场】欢迎来到直播间。\n【产品讲解】三十秒出汁。\n【卖点循环】再讲一遍卖点。\n【收尾】福利价到今晚。'
  );
  assert.equal(blocks.length, 4);
  assert.deepEqual(blocks.map((b) => b.name), ['开场', '产品讲解', '卖点循环', '收尾']);
  assert.equal(blocks[2].loop, true, '「卖点循环」应标为循环');
  assert.equal(blocks[0].loop, false);
});

test('话术分段：没有小标题时按句号切，每 3 句一段', () => {
  const blocks = eng.splitScript('第一句。第二句。第三句。第四句。');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].text, '第一句。第二句。第三句。');
});

test('话术分段：自动截取多版本第1版并剥离排版线/时长标记/可换提示', () => {
  const multiVer = [
    '【版本 1｜整篇原样】',
    '【第1段 · 开场】0-2分',
    '欢迎新朋友进直播间，点个关注！',
    '（可换：点关注进粉丝群 / 点左下角看详情）',
    '',
    '【第2段 · 核心卖点循环】3-5分',
    '夏季冰丝防晒衣今天只要79元。',
    '',
    '──────────',
    '',
    '【版本 2｜逐句加过渡】',
    '【第1段 · 开场】0-2分',
    '版本二不要被播报出来。'
  ].join('\n');
  const blocks = eng.splitScript(multiVer);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].name, '开场');
  assert.equal(blocks[0].text, '欢迎新朋友进直播间，点个关注！');
  assert.equal(blocks[1].name, '核心卖点循环');
  assert.equal(blocks[1].text, '夏季冰丝防晒衣今天只要79元。');
  assert.equal(blocks[1].loop, true);
});

test('话术分段：空文本返回空数组', () => {
  assert.deepEqual(eng.splitScript('   '), []);
});

test('插话后重置冷场计时，不会每 tick 连刷', () => {
  const cfg = { enabled: true, idleSeconds: 90, maxPerHour: 15 };
  const t = mkTask({ insert: cfg });
  t.status = '直播中';
  const t0 = new Date(2026, 11, 1, 10, 0, 0).getTime();
  t.progress = { elapsedMs: 0, runningSince: t0 - 200000, startedAt: t0 - 200000, insertCount: 0 };
  const first = eng.tick(t, t0, { online: 0 });
  assert.ok(first.events.some((e) => e.type === '插话'), '冷场 200 秒应插话');
  assert.equal(first.task.progress.lastChatAt, t0, '插话后应重置冷场起点');
  const second = eng.tick(first.task, t0 + 5000, { online: 0 });
  assert.ok(!second.events.some((e) => e.type === '插话'), '5 秒后不应再插');
});

test('时段读法：13 点是下午，不是中午', () => {
  assert.equal(eng.periodOf(12), '中午');
  assert.equal(eng.periodOf(13), '下午');
  assert.equal(eng.periodOf(23), '深夜');
});

test('报时：13 点读作「下午1点」，不出现「下午13点」', () => {
  const at = new Date(2026, 11, 1, 13, 0, 0).getTime();
  const text = eng.renderTellTime({ style: '完整', withOnline: false }, at, { online: 0 });
  assert.match(text, /下午1点0分/);
  assert.ok(!/下午13点/.test(text));
});


test('多版话术：明确选第 2 版，只解析第 2 版正文', () => {
  const content = '【版本 1｜自然】\n【开场】第一版内容。\n\n──────────\n\n【版本 2｜专业】\n【开场】第二版内容。';
  assert.equal(eng.scriptVersionTexts(content).length, 2);
  const chosen = eng.selectScriptVersion(content, 2);
  assert.match(chosen, /第二版内容/);
  assert.doesNotMatch(chosen, /第一版内容/);
  const stream = eng.splitScript(chosen);
  assert.equal(stream.length, 1);
  assert.match(stream[0].text, /第二版内容/);
  assert.throws(() => eng.selectScriptVersion(content, 3), /版本不存在/);
  assert.throws(() => eng.selectScriptVersion(content, 'x'), /版本不存在/);
});

test('旧单版和未显式选择版本保持兼容', () => {
  assert.equal(eng.selectScriptVersion('【开场】你好。', 1), '【开场】你好。');
  assert.match(eng.selectScriptVersion('【版本 1】\n甲\n──────────\n【版本 2】\n乙'), /甲/);
});
