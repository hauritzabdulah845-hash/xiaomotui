/**
 * 长跑压测：指标聚合 / 判定 / 报告渲染 回归测试
 * 运行：node --test tests/soak-metrics.test.js
 *
 * 为什么这些用例值得存在：
 *   压测要跑 8 小时才出一份结论，一旦判定逻辑写错，结论就是错的，
 *   而且是那种「看起来很专业、实际在骗人」的错。
 *   这里用几十毫秒构造事件流，把每条判定规则和每类假故障都钉死。
 */
'use strict';
const test = require('node:test');

const assert = require('node:assert/strict');
const M = require('../lib/soak-metrics');
const { THRESHOLDS, summarize, judge } = M;

test('重连阈值必须留出余量：不能等于客户端退避封顶', () => {
  /*
   * 真事：30 分钟长跑判 C 级，唯一一条「最长重连 15003ms」超阈值，
   * 而客户端退避封顶正好 15000ms —— 阈值踩在自己的设计值上，
   * 只要断连次数够多就必然误判。这种阈值会把好产品判成坏产品。
   */
  const P = require('../lib/live-protocol');
  const ceiling = 15000; // backoffMs 的封顶值
  const th = THRESHOLDS.maxReconnectMs;
  assert.ok(th > ceiling * 1.2,
    '最长重连阈值(' + th + 'ms) 离退避封顶(' + ceiling + 'ms) 太近，必然误判');
});

test('重连 15003ms（旧误判值）现在应该判通过', () => {
  const events = [
    { t: 0, kind: 'start' },
    { t: 10, kind: 'open' },
    { t: 20, kind: 'close' },
    { t: 20 + 15003, kind: 'reconnect' },
  ];
  const m = summarize(events);
  assert.equal(m.maxReconnectMs, 15003);
  const j = judge(m);
  const item = j.rows.find((x) => x.key === 'maxReconnectMs');
  assert.equal(item.ok, true, '15003ms 在 20s 阈值内不该判不合格');
});

const T0 = 1700000000000;
/** 造事件：按秒偏移 */
function ev(list) {
  return list.map((x) => Object.assign({ t: T0 + x[0] * 1000 }, x[1]));
}

/** 一段健康的事件流：每 5 秒播完一条并立刻拿到下一条 */
function healthy(n) {
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push([(i - 1) * 5, { kind: 'play', seq: i, text: '第 ' + i + ' 段话术内容' }]);
    out.push([(i - 1) * 5 + 4.9, { kind: 'played', seq: i }]);
  }
  return out;
}

/* ---------------- 排序 ---------------- */

test('事件乱序进来也能按时间排好', () => {
  const r = M.sortEvents([{ t: 3 }, { t: 1 }, { t: 2 }]);
  assert.deepEqual(r.map((x) => x.t), [1, 2, 3]);
});

/* ---------------- 断音 ---------------- */

test('队列制播放：下一条帧早就到了，断音记 0（不是「上一帧到下一帧」的间隔）', () => {
  // 播放器实际行为：play#1 在 0s 到、play#2 在 0.1s 就到（预推），第 5 秒才播完 #1
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }],
    [0.1, { kind: 'play', seq: 2 }],
    [5, { kind: 'played', seq: 1 }],
    [9.9, { kind: 'played', seq: 2 }],
  ]));
  assert.equal(m.gapCount, 0, '预推到位不应算断音');
  assert.equal(m.maxGapMs, 0);
});

test('真断音：播完后 4 秒才拿到下一条', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }],
    [5, { kind: 'played', seq: 1 }],
    [9, { kind: 'play', seq: 2 }],
    [14, { kind: 'played', seq: 2 }],
  ]), { thresholds: { maxGapMs: 2000 } });
  assert.equal(m.gapCount, 1);
  assert.equal(m.maxGapMs, 4000);
  assert.ok(m.incidents.some((x) => x.kind === 'gap'));
});

test('最后一条播完就收工，不算断音', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }],
    [5, { kind: 'played', seq: 1 }],
  ]));
  assert.equal(m.gapCount, 0);
});

test('断音的 P95 / 平均 / 最长三个数各自算对', () => {
  const list = [[0, { kind: 'play', seq: 1 }], [5, { kind: 'played', seq: 1 }]];
  // 第 2 条：等 1 秒；第 3 条：等 2 秒；第 4 条：等 3 秒
  list.push([6, { kind: 'play', seq: 2 }], [11, { kind: 'played', seq: 2 }]);
  list.push([13, { kind: 'play', seq: 3 }], [18, { kind: 'played', seq: 3 }]);
  list.push([21, { kind: 'play', seq: 4 }], [26, { kind: 'played', seq: 4 }]);
  const m = M.summarize(ev(list), { thresholds: { maxGapMs: 10000 } });
  assert.equal(m.gapCount, 0, '阈值放大后都不算断音');
  assert.equal(m.maxGapMs, 3000);
  assert.equal(m.avgGapMs, 2000);
});

/* ---------------- 丢帧 ---------------- */

test('丢帧：下发了 #2，但 #3 都播完了 #2 还没播 → 记 1 次', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }], [5, { kind: 'played', seq: 1 }],
    [5, { kind: 'play', seq: 2 }], [5.1, { kind: 'play', seq: 3 }],
    [10, { kind: 'played', seq: 3 }],
  ]));
  assert.equal(m.lostFrames, 1);
  assert.deepEqual(m.lostSeqs, [2]);
});

test('收工截断：最后一条还没播完不算丢帧', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }], [5, { kind: 'played', seq: 1 }],
    [5, { kind: 'play', seq: 2 }],
  ]));
  assert.equal(m.lostFrames, 0, '压测到点收工不该凭空多一个丢帧');
});

test('插播让在飞的那条延后播完，不算丢帧', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }],
    [2, { kind: 'play', seq: 2 }],       // 插播
    [3, { kind: 'played', seq: 2 }],
    [4, { kind: 'played', seq: 1 }],     // 插播后才播完 #1
    [4, { kind: 'play', seq: 3 }],
    [9, { kind: 'played', seq: 3 }],
  ]));
  assert.equal(m.lostFrames, 0);
});

/* ---------------- 重复 / 重播 ---------------- */

test('重播：已播完的 #1 又被下发', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }], [5, { kind: 'played', seq: 1 }],
    [5, { kind: 'play', seq: 2 }], [10, { kind: 'played', seq: 2 }],
    [11, { kind: 'play', seq: 1 }],   // 重播
  ]));
  assert.equal(m.seqBreaks, 1);
});

test('重连时服务端重发当前条（同 seq）不算重播', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }],
    [3, { kind: 'close' }],
    [4, { kind: 'reconnect' }],
    [4, { kind: 'play', seq: 1 }],     // 续播重发
    [9, { kind: 'played', seq: 1 }],
  ]));
  assert.equal(m.seqBreaks, 0);
  assert.equal(m.dupArrivals, 1);
  assert.equal(m.reconnectCount, 1);
});

test('在飞的条目被插播顶掉再回来，不算重播', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }],
    [2, { kind: 'play', seq: 2 }],
    [3, { kind: 'play', seq: 1 }],     // 同一条重发，但还没播完
    [8, { kind: 'played', seq: 1 }],
    [9, { kind: 'played', seq: 2 }],
  ]));
  assert.equal(m.seqBreaks, 0);
});

test('同一个 seq 播完两次 → 重复播放计数', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }], [5, { kind: 'played', seq: 1 }],
    [6, { kind: 'played', seq: 1 }],
    [7, { kind: 'play', seq: 2 }], [12, { kind: 'played', seq: 2 }],
  ]));
  assert.equal(m.dupPlays, 1);
});

/* ---------------- 内容去重 ---------------- */

test('内容去重率：全是同一句时算 100%，说明模板没变化', () => {
  const list = [];
  for (let i = 1; i <= 4; i++) {
    list.push([(i - 1) * 5, { kind: 'play', seq: i, text: '欢迎来到直播间' }]);
    list.push([(i - 1) * 5 + 4, { kind: 'played', seq: i }]);
  }
  const m = M.summarize(ev(list));
  assert.equal(m.distinctTexts, 1);
  assert.equal(m.distinctRatio, 0.25);
});

test('空文本不参与去重统计（避免除零）', () => {
  const m = M.summarize(ev([[0, { kind: 'play', seq: 1, text: '' }], [1, { kind: 'played', seq: 1 }]]));
  assert.equal(m.distinctTexts, 0);
  assert.equal(m.distinctRatio, 0);
});

/* ---------------- 判定 ---------------- */

test('健康流判 A 级', () => {
  const m = M.summarize(ev(healthy(6)));
  const v = M.judge(m);
  assert.equal(v.grade, 'A');
  assert.equal(v.pass, true);
  assert.equal(v.issues.length, 0);
});

test('有断音判 C 级，且问题清单里点名是哪一项', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }], [5, { kind: 'played', seq: 1 }],
    [12, { kind: 'play', seq: 2 }], [17, { kind: 'played', seq: 2 }],
  ]));
  const v = M.judge(m);
  assert.equal(v.grade, 'C');
  assert.equal(v.pass, false);
  assert.ok(v.issues.some((x) => x.includes('断音')));
});

test('只有耗时不达标（重连慢）判 B 级：可用但要优化', () => {
  const list = healthy(4);
  list.push([20, { kind: 'close' }], [60, { kind: 'reconnect' }]);
  const m = M.summarize(ev(list), { thresholds: { maxReconnectMs: 15000 } });
  const v = M.judge(m);
  assert.equal(m.maxReconnectMs, 40000);
  assert.equal(v.grade, 'B');
  assert.equal(v.pass, true, 'B 级应当算通过');
});

test('完全没有流量判 D 级（防止「空跑 8 小时也算通过」）', () => {
  const v = M.judge(M.summarize([]));
  assert.equal(v.grade, 'D');
  assert.equal(v.pass, false);
});

test('服务端报错帧直接判不合格', () => {
  const list = healthy(3);
  list.push([16, { kind: 'error', text: '令牌过期' }]);
  const m = M.summarize(ev(list));
  const v = M.judge(m);
  assert.equal(m.errorCount, 1);
  assert.equal(v.pass, false);
});

test('多项崩坏判 D 级（不是 C）', () => {
  const m = M.summarize(ev([
    [0, { kind: 'play', seq: 1 }], [10, { kind: 'played', seq: 1 }],
    [20, { kind: 'play', seq: 2 }],
    [21, { kind: 'play', seq: 1 }],
    [22, { kind: 'played', seq: 1 }],
    [23, { kind: 'error', text: 'x' }],
    [30, { kind: 'play', seq: 3 }],
  ]), { thresholds: { maxGapMs: 1000 } });
  const v = M.judge(m);
  assert.equal(v.grade, 'D');
  assert.ok(v.issues.length >= 3);
});

test('阈值可以覆盖：放宽断音阈值后同一份数据变判 A', () => {
  const list = [
    [0, { kind: 'play', seq: 1 }], [5, { kind: 'played', seq: 1 }],
    [8, { kind: 'play', seq: 2 }], [13, { kind: 'played', seq: 2 }],
  ];
  const strict = M.judge(M.summarize(ev(list), { thresholds: { maxGapMs: 1000 } }));
  const loose = M.judge(M.summarize(ev(list), { thresholds: { maxGapMs: 5000 } }));
  assert.equal(strict.grade, 'C');
  assert.equal(loose.grade, 'A');
});

/* ---------------- 服务端交叉核对 ---------------- */

test('交叉核对：两边一致时标记无偏差', () => {
  const m = M.summarize(ev(healthy(3)));
  const c = M.crossCheck(m, { pushed: 3, played: 3, errors: 0 });
  assert.equal(c.available, true);
  assert.equal(c.mismatch, false);
});

test('交叉核对：服务端多推了帧 → 判定有偏差', () => {
  const m = M.summarize(ev(healthy(3)));
  const c = M.crossCheck(m, { pushed: 6, played: 3, errors: 0 });
  assert.equal(c.mismatch, true);
  assert.equal(c.rows[0].diff, 3);
});

test('交叉核对：拿不到服务端数字时优雅降级', () => {
  const c = M.crossCheck(M.summarize(ev(healthy(1))), null);
  assert.equal(c.available, false);
  assert.deepEqual(c.rows, []);
});

/* ---------------- 报告渲染 ---------------- */

test('报告含结论、环境、指标、交叉核对四块，且带上等级', () => {
  const m = M.summarize(ev(healthy(4)), { timeScale: 2 });
  const v = M.judge(m);
  const md = M.renderMarkdown({
    meta: { base: 'http://127.0.0.1:8787', version: '2.4.1', user: 'demo', taskName: '压测任务', taskId: 'T1', bulletsPerMin: 4 },
    metrics: m, verdict: v, cross: M.crossCheck(m, { pushed: 4, played: 4, errors: 0 }),
  });
  assert.ok(md.startsWith('# 直播长跑压测报告'));
  assert.ok(md.includes('## 一、结论'));
  assert.ok(md.includes('## 二、压测环境'));
  assert.ok(md.includes('## 三、关键指标'));
  assert.ok(md.includes('## 四、服务端交叉核对'));
  assert.ok(md.includes('## 五、异常时间线'));
  assert.ok(md.includes('## 六、复现方式'));
  assert.ok(md.includes('| **A** |'), '结论要一眼看到等级');
  assert.ok(md.includes('2×'), '加速倍率必须写进报告，否则结论会被误解为真实时长');
});

test('报告在零异常时明确写「全程无异常事件」', () => {
  const m = M.summarize(ev(healthy(2)));
  const md = M.renderMarkdown({ meta: {}, metrics: m, verdict: M.judge(m), cross: {} });
  assert.ok(md.includes('全程无异常事件'));
});

test('异常很多时报告只列前 40 条并提示剩余数量', () => {
  const list = [];
  for (let i = 1; i <= 60; i++) {
    list.push([i * 10, { kind: 'play', seq: i }]);
    list.push([i * 10 + 1, { kind: 'played', seq: i }]);
  }
  for (let i = 0; i < 60; i++) list.push([1000 + i, { kind: 'error', text: 'e' + i }]);
  const m = M.summarize(ev(list));
  const md = M.renderMarkdown({ meta: {}, metrics: m, verdict: M.judge(m), cross: {} });
  assert.ok(md.includes('其余 ' + (m.incidents.length - 40) + ' 条见 JSON'));
});

test('峰值数字用可读单位（ms / s / m / h）', () => {
  assert.equal(M.fmtMs(0), '0ms');
  assert.equal(M.fmtMs(450), '450ms');
  assert.equal(M.fmtMs(1500), '1.5s');
  assert.equal(M.fmtMs(90000), '1m30s');
  assert.equal(M.fmtMs(3600000), '1h');
  assert.equal(M.fmtMs(8 * 3600000), '8h');
  assert.equal(M.fmtDuration(8 * 3600000 - 1000), '8h', '差 1 秒也要显示 8h');
});

test('8 小时健康流的窗口时长能算成 8h', () => {
  const list = [];
  const step = 30; // 每 30 秒一条，8 小时 = 960 条
  for (let i = 1; i <= 960; i++) {
    list.push([(i - 1) * step, { kind: 'play', seq: i, text: '第 ' + (i % 40) + ' 句' }]);
    list.push([(i - 1) * step + step - 0.5, { kind: 'played', seq: i }]);
  }
  const m = M.summarize(ev(list));
  assert.equal(M.fmtDuration(m.windowMs), '8h');
  assert.equal(m.playCount, 960);
  assert.equal(m.gapCount, 0);
  assert.equal(m.playsPerHour, 120);
  assert.equal(M.judge(m).grade, 'A');
});

test('播完条数偏差不超过断连次数时，判为预期并说明原因', () => {
  /*
   * 长跑实测：播放器 147、服务端 145（-2），断连 5 次。
   * 原因是断连窗口里播放器仍会在本地播完并上报，而那条连接已经断了。
   * 客户端口径必然比服务端多，天花板就是断连次数。
   */
  const r = M.crossCheck(
    { dupPlays: 2, playedCount: 147, playUniqueCount: 147, errorCount: 0, reconnectCount: 5 },
    { pushed: 147, played: 145, errors: 0 },
  );
  assert.equal(r.hintExplained, true);
  assert.match(r.hint, /断连 5 次/);
  assert.match(r.hint, /不是丢帧/);
});

test('偏差超过断连次数时，不能糊弄过去', () => {
  // 只断连 1 次却差 5 条 → 说明正常连接上也有上报丢失
  const r = M.crossCheck(
    { dupPlays: 0, playedCount: 150, playUniqueCount: 150, errorCount: 0, reconnectCount: 1 },
    { pushed: 150, played: 145, errors: 0 },
  );
  assert.equal(r.hintExplained, false);
  assert.match(r.hint, /需要单独排查/);
});

test('偏差和重复播放对不上时，不能糊弄过去', () => {
  // 差 5 而重播只有 1 → 说明另有上报丢失，必须报出来
  const r = M.crossCheck(
    { dupPlays: 1, playedCount: 150, playUniqueCount: 150, errorCount: 0 },
    { pushed: 150, played: 145, errors: 0 },
  );
  assert.equal(r.hintExplained, false);
  assert.match(r.hint, /需要单独排查/);
});

test('没有重复播放也没有偏差时，不产生无谓提示', () => {
  const r = M.crossCheck(
    { dupPlays: 0, playedCount: 100, playUniqueCount: 100, errorCount: 0, reconnectCount: 0 },
    { pushed: 100, played: 100, errors: 0 },
  );
  assert.equal(r.hint, undefined);
});

test('重发已播完的帧但播放器去重了 → 不算用户听到的重播', () => {
  /*
   * 30 分钟长跑的真实数据：#133 播完 4.3 秒后断连，重连时服务端又发了一次 #133，
   * 而播放器按 seq 去重直接丢弃 —— 用户什么都没多听到。
   * 旧逻辑把它算成「重播 1 次」直接判 C 级，逼人去修一个不存在的问题。
   */
  const events = ev([
    [0, { kind: 'start' }],
    [1, { kind: 'play', seq: 133 }],
    [5, { kind: 'played', seq: 133 }],
    [9, { kind: 'play', seq: 133 }], // 重连重发
    [12, { kind: 'play', seq: 134 }],
  ]);
  const m = M.summarize(events);
  assert.equal(m.seqBreaks, 1, '确实检测到「播完又下发」');
  assert.equal(m.replayDeduped, 1, '但它被播放器去重了');
  assert.equal(m.replayAudible, 0, '用户没有真的听到重复');
  const j = M.judge(m);
  assert.equal(j.rows.find((r) => r.key === 'replayAudible').ok, true);
  assert.equal(j.rows.find((r) => r.key === 'replayDeduped').ok, true, '这一项只观察，不该判失败');
});

test('重发之后播放器又播了一遍 → 这才是用户真听到的重复', () => {
  const events = ev([
    [0, { kind: 'start' }],
    [1, { kind: 'play', seq: 7 }],
    [5, { kind: 'played', seq: 7 }],
    [6, { kind: 'play', seq: 7 }],   // 重发
    [10, { kind: 'played', seq: 7 }], // 又播完了 → 用户真听了两遍
  ]);
  const m = M.summarize(events);
  assert.equal(m.replayAudible, 1);
  assert.equal(m.replayDeduped, 0);
  const j = M.judge(m);
  const row = j.rows.find((r) => r.key === 'replayAudible');
  assert.equal(row.ok, false, '真重播必须判失败');
  assert.equal(row.critical, true);
});
