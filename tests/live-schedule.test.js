const test = require('node:test');
const assert = require('node:assert/strict');
const sch = require('../lib/live-schedule');
const hubLib = require('../lib/live-hub');

test('live-schedule: resolveActiveProduct 与 nextProductInQueue 正确追踪当前主推商品', () => {
  const products = [
    { id: 'p1', name: '防晒衣', price: 79, status: '在售' },
    { id: 'p2', name: '遮阳帽', price: 39, status: '在售' },
    { id: 'p3', name: '旧款包', price: 99, status: '下架' },
  ];
  const task = {
    id: 't1',
    productId: 'p1',
    productQueue: [{ productId: 'p1', startSeg: 0, endSeg: 0 }, { productId: 'p2', startSeg: 1, endSeg: 1 }, { productId: 'p3', startSeg: 2, endSeg: 2 }],
    stream: [
      { key: 'a1', productId: 'p1', text: '讲防晒衣' },
      { key: 'a2', productId: 'p2', text: '讲遮阳帽' },
    ],
  };

  assert.equal(sch.resolveActiveProduct({ task, item: task.stream[1], products }).id, 'p2');
  assert.equal(sch.resolveActiveProduct({ task, item: null, segIndex: 1, products }).id, 'p2');
  assert.equal(sch.resolveActiveProduct({ task, item: null, segIndex: 0, products }).id, 'p1');

  // 手动置顶覆盖分段映射
  task.activeProductId = 'p1';
  assert.equal(sch.resolveActiveProduct({ task, item: null, segIndex: 1, products }).id, 'p1');

  const n1 = sch.nextProductInQueue(task, products);
  assert.equal(n1.product.id, 'p2');
  // 跳过下架商品 p3，回绕到 p1
  task.activeProductId = 'p2';
  const n2 = sch.nextProductInQueue(task, products);
  assert.equal(n2.product.id, 'p1');
});

test('live-schedule: pickTimeSlot 支持日间与跨午夜分时段策略', () => {
  const slots = [
    { id: 'morning', name: '早场', start: '08:00', end: '12:00', scriptId: 'sc1' },
    { id: 'night', name: '夜场', startHM: '22:00', endHM: '02:00', scriptId: 'sc2' },
  ];
  const dMorning = new Date('2026-12-01T09:30:00');
  const dLateNight = new Date('2026-12-02T01:15:00');
  const dGap = new Date('2026-12-01T15:00:00');

  assert.equal(sch.pickTimeSlot(slots, dMorning.getTime()).id, 'morning');
  assert.equal(sch.pickTimeSlot(slots, dLateNight.getTime()).id, 'night');
  assert.equal(sch.pickTimeSlot(slots, dGap.getTime()), null);
});

test('live-schedule: evaluateAutoSchedule 支持每日定时与单次预约开播/关播且不重复触发', () => {
  const tsStart = new Date('2026-12-01T09:00:00').getTime();
  const tsStop = new Date('2026-12-01T22:30:00').getTime();
  const task = {
    status: '待开播',
    schedule: { enabled: true, dailyStart: '09:00', dailyStop: '22:30' },
  };
  const r1 = sch.evaluateAutoSchedule(task, tsStart);
  assert.equal(r1.action, 'start');
  Object.assign(task.schedule, r1.marker);
  task.status = '直播中';

  // 同一天不再重复触发 start
  const r2 = sch.evaluateAutoSchedule(task, tsStart + 60000);
  assert.equal(r2.action, 'none');

  // 到点自动关播
  const r3 = sch.evaluateAutoSchedule(task, tsStop);
  assert.equal(r3.action, 'stop');
});

test('live-schedule: buildSessionReview 汇总场次口播、弹幕互动、未命中热词与商品', () => {
  const rev = sch.buildSessionReview({
    session: {
      id: 'sess1', taskId: 't1', task: '晚场专场', platform: '抖音',
      startedAt: '2026-12-01T12:00:00.000Z',
      endedAt: '2026-12-01T12:30:00.000Z',
      minutes: 30, hours: 0.5,
    },
    task: { id: 't1', name: '晚场专场', productId: 'p1', productQueue: ['p1', 'p2'] },
    playLogs: [
      { taskId: 't1', type: '话术', name: '卖点讲解', createdAt: '2026-12-01T12:05:00.000Z' },
      { taskId: 't1', type: '话术', name: '卖点讲解', createdAt: '2026-12-01T12:15:00.000Z' },
      { taskId: 't1', type: '切品', name: '遮阳帽', createdAt: '2026-12-01T12:20:00.000Z' },
    ],
    chats: [
      { direction: '收到', content: '多少钱', createdAt: '2026-12-01T12:10:00.000Z' },
      { direction: '自动回复', content: '79元', createdAt: '2026-12-01T12:10:05.000Z' },
    ],
    unmatchedBullets: [
      { text: '孕妇能穿吗', hits: 4, adopted: false, updatedAt: '2026-12-01T12:18:00.000Z' },
    ],
    products: [
      { id: 'p1', name: '防晒衣', price: 79 },
      { id: 'p2', name: '遮阳帽', price: 39 },
    ],
  });
  assert.equal(rev.metrics.durationMinutes, 30);
  assert.equal(rev.metrics.totalPlays, 3);
  assert.equal(rev.metrics.chatsCount, 1);
  assert.equal(rev.metrics.repliedCount, 1);
  assert.equal(rev.metrics.unmatchedCount, 1);
  assert.equal(rev.topSegments[0].name, '卖点讲解');
  assert.equal(rev.topSegments[0].count, 2);
  assert.equal(rev.productsMentioned.length, 2);
});

test('live-hub: 助播循环段音色轮换与 reloadTask 热更新商品/话术', async () => {
  const P = require('../lib/live-protocol');
  let nowMs = 1000000;
  const voicesSeen = [];
  const taskObj = {
    id: 't-hub',
    name: '热更新任务',
    productId: 'p1',
    activeProductId: 'p1',
    voice: { anchor: 'v-main', partners: ['v-p1', 'v-p2'], rotateMinutes: 1 },
    audio: { mode: '0' },
    stream: [{ key: 's1', name: '循环卖点', text: '正在讲解防晒衣', loop: true }],
  };
  const hub = hubLib.createHub({
    now: () => nowMs,
    rnd: () => 0.5,
    log: () => {},
    authenticate: () => ({ tenantId: 't1', userId: 'u1', username: 'u', role: '企业管理员' }),
    loadTask: () => JSON.parse(JSON.stringify(taskObj)),
    synthesize: async (text, opts) => {
      voicesSeen.push(opts.voice);
      return { ok: true, url: '/api/live/audio/mock.mp3', provider: 'mock', billableChars: 10 };
    },
  });

  const sent = [];
  const conn = {
    id: 'c_test_1',
    closed: false,
    on: () => {},
    send: (o) => { sent.push(typeof o === 'string' ? JSON.parse(o) : o); return true; },
    close: () => {},
  };
  hub.attach(conn);
  const res = await hub.handle(conn, P.frame(P.C2S.HELLO, { token: 'tok', taskId: 't-hub' }));
  assert.equal(res.ok, true);
  assert.equal(voicesSeen[0], 'v-p1');

  // 推进 61 秒，触发第二助播音色 v-p2 并热更新商品 p2
  nowMs += 61000;
  hub.reloadTask('t-hub', {
    id: 't-hub',
    name: '热更新任务',
    productId: 'p2',
    activeProductId: 'p2',
    voice: { anchor: 'v-main', partners: ['v-p1', 'v-p2'], rotateMinutes: 1 },
    audio: { mode: '0' },
    stream: [{ key: 's2', productId: 'p2', name: '新品遮阳帽', text: '现在切换讲解遮阳帽', loop: true }],
  });
  await hub.advance(hub.getSession('t-hub'), { force: true });
  assert.equal(voicesSeen[1], 'v-p2');
  const lastPlay = sent.filter((x) => x.type === P.S2C.PLAY).pop();
  assert.equal(lastPlay.productId, 'p2');
  assert.match(lastPlay.text, /遮阳帽/);
});
