/**
 * 播控指令流协议 回归用例
 * 运行：node --test tests/live-protocol.test.js
 *
 * 除了协议本身，最后两例把「音频编排 → 指令下发 → 播放器上报 → 失败自愈」
 * 串成一条闭环，验证两个模块能对得上。
 */
const test = require('node:test');
const assert = require('node:assert');
const P = require('../lib/live-protocol');
const plan = require('../lib/audio-plan');

/* ---------------- 组帧与解析 ---------------- */

test('frame：带协议版本、类型、时间戳与序号', () => {
  const f = P.frame(P.S2C.PLAY, { itemId: 's1', url: '/audio/a.mp3' }, 7);
  assert.equal(f.proto, P.PROTO);
  assert.equal(f.type, 'play');
  assert.equal(f.seq, 7);
  assert.equal(f.itemId, 's1');
  assert.ok(f.ts > 0);
});

test('parse：接受对象与 JSON 字符串', () => {
  const o = { type: 'played', seq: 3, itemId: 's1', playedMs: 9000, reason: 'ended' };
  assert.equal(P.parse(o).ok, true);
  assert.equal(P.parse(JSON.stringify(o)).type, 'played');
});

test('parse：拒绝空帧、坏 JSON、未知指令', () => {
  assert.equal(P.parse('').ok, false);
  assert.equal(P.parse('{bad json').ok, false);
  assert.equal(P.parse({ type: 'hack' }).ok, false);
  assert.equal(P.parse(null).ok, false);
  assert.equal(P.parse({ type: 'hack' }).reason.includes('未知指令'), true);
});

test('所有服务端/客户端指令名互不重复', () => {
  const s = Object.values(P.S2C);
  const c = Object.values(P.C2S);
  assert.equal(new Set(s).size, s.length);
  assert.equal(new Set(c).size, c.length);
  assert.ok(s.includes('dengdanmu'), '等待对齐指令必须在协议里');
  assert.ok(c.includes('played'), '播放完成上报必须在协议里');
});

/* ---------------- 等待对齐（核心算法） ---------------- */

test('等待对齐：生成比剩余时长快 → 不等', () => {
  const r = P.shouldWait({ remainingMs: 12000, genMs: 4000 });
  assert.equal(r.wait, false);
  assert.equal(r.waitMs, 0);
  assert.ok(r.reason.includes('不用等'));
});

test('等待对齐：差 3 秒且在上限内 → 段末等 3 秒', () => {
  const r = P.shouldWait({ remainingMs: 2000, genMs: 5000, maxWaitMs: 8000 });
  assert.equal(r.wait, true);
  assert.equal(r.waitMs, 3000);
});

test('等待对齐：差 20 秒超出上限 → 放弃这次回复，不打断播放', () => {
  const r = P.shouldWait({ remainingMs: 0, genMs: 20000, maxWaitMs: 8000 });
  assert.equal(r.wait, false);
  assert.equal(r.waitMs, 0);
  assert.ok(r.reason.includes('跳过'));
});

test('等待对齐：等待时长不得超过上限', () => {
  const r = P.shouldWait({ remainingMs: 0, genMs: 7000, slackMs: 0, maxWaitMs: 3000 });
  // 0 + 0 < 7000 且 7000 - 0 > 3000 → 应判定来不及
  assert.equal(r.wait, false);
  const r2 = P.shouldWait({ remainingMs: 4000, genMs: 9000, maxWaitMs: 3000 });
  // 差 5s，但上限 3s；4000+1500 < 9000 且 5000 > 3000 → 来不及
  assert.equal(r2.wait, false, '超出上限必须放弃，不能死等');
});

test('等待对齐：零值/脏数据不崩', () => {
  const r = P.shouldWait({ remainingMs: -5, genMs: NaN });
  assert.equal(r.wait, false);
  assert.ok(typeof r.reason === 'string');
  assert.equal(P.shouldWait(null).wait, false);
});

/* ---------------- 重连退避 ---------------- */

test('重连退避：1s 起步、指数增长、15s 封顶', () => {
  assert.equal(P.backoffMs(0), 1000);
  assert.equal(P.backoffMs(1), 2000);
  assert.equal(P.backoffMs(2), 4000);
  assert.equal(P.backoffMs(3), 8000);
  assert.equal(P.backoffMs(4), 15000);
  assert.equal(P.backoffMs(10), 15000);
  assert.equal(P.backoffMs(-1), 1000);
  assert.equal(P.backoffMs(undefined), 1000);
});

/* ---------------- 下发水位 ---------------- */

test('下发水位：播放器缓冲充足时不再推', () => {
  const r = P.shouldPush({ now: 10000, lastPushAt: 0, queueSize: 3, lowWater: 1 });
  assert.equal(r.push, false);
});

test('下发水位：播放器空了立即推', () => {
  const r = P.shouldPush({ now: 10000, lastPushAt: 0, queueSize: 0 });
  assert.equal(r.push, true);
  assert.ok(r.reason.includes('已空'));
});

test('下发水位：低水位不受上次下发节流，短句也能立即预合成下一条', () => {
  const near = P.shouldPush({ now: 10000, lastPushAt: 8000, queueSize: 1, lowWater: 1, leadMs: 6000 });
  assert.equal(near.push, true);
  assert.match(near.reason, /预合成/);
  const blocked = P.shouldPush({ now: 10000, lastPushAt: 8000, queueSize: 2, lowWater: 1, leadMs: 6000 });
  assert.equal(blocked.push, false);
});

/* ---------------- 协议描述 ---------------- */

test('describe：给出 wsPath、鉴权方式与双向指令表', () => {
  const d = P.describe();
  assert.equal(d.proto, P.PROTO);
  assert.equal(d.wsPath, '/ws/live');
  assert.ok(d.auth.includes('token'));
  assert.ok(d.serverToClient.DENG_DANMU === 'dengdanmu');
  assert.ok(d.clientToServer.PLAYED === 'played');
  assert.equal(d.timing.HEARTBEAT_MS, 20000);
});

/* ---------------- 联动：编排 → 指令 → 播放器 → 自愈 ---------------- */

test('联动：编排产出 → 组帧下发 → 播放器解析，字段能对上', () => {
  const st = plan.initState({
    mode: '2',
    scripts: [{ text: '欢迎来到直播间' }],
  });
  const r = plan.planNext(st, 1000, { rnd: () => 0.5 });
  assert.equal(r.action, 'script');

  const wire = JSON.stringify(P.frame(P.S2C.PLAY, {
    itemId: 'seg-1',
    text: r.item.text,
    speed: r.speed,
    pauseMs: r.pauseMs,
    durationMs: 3000,
    kind: 'script',
  }, 1));

  const parsed = P.parse(wire);
  assert.equal(parsed.ok, true, '播放器必须能解析服务端下发的帧');
  assert.equal(parsed.data.text, '欢迎来到直播间');
  assert.ok(parsed.data.speed >= 0.9, '随机语速要跟着指令一起下发');
  assert.equal(parsed.data.seq, 1);
});

test('联动：播放器上报 error → 触发 URL 换签名 → 之后重下发', () => {
  // 1) 服务端按编排准备了一条碎音频
  let st = plan.initState({
    mode: '4',
    hostRatio: 100,
    scripts: [{ text: '稿' }],
    hostAudios: [{ id: 'h1', url: 'https://oss/a.mp3?sign=OLD', durMs: 20000 }],
    hostGapSec: 0,
  });
  const r = plan.planNext(st, 500000, { rnd: () => 0.5 });
  assert.equal(r.action, 'host');

  // 2) 播放器连续上报加载失败（OSS 签名过期），服务端应触发强制换签名
  const frame = P.frame(P.C2S.ERROR, { itemId: 'h1', code: 'load_failed' }, 1);
  assert.equal(P.parse(frame).ok, true);

  const t0 = 1000000;
  let tripped = false;
  for (let i = 0; i < 10; i++) {
    const x = plan.recordFailure(st, t0 + i * 1000); // 必须基于上一轮状态累加
    st = x.state;
    if (x.tripped) tripped = true;
  }
  assert.equal(tripped, true, '5 分钟内 10 次失败应触发强制换签名');
  assert.equal(plan.forceRefreshActive(st, t0 + 30000), true);

  // 3) 换签名期内的下发帧要带 refresh 标记，播放器据此重新取地址
  const push = P.frame(P.S2C.PLAY, { itemId: 'h1', refresh: plan.forceRefreshActive(st, t0 + 30000) }, 2);
  assert.equal(push.refresh, true);
  assert.equal(P.parse(JSON.stringify(push)).ok, true);
});

test('联动：弹幕回复生成慢 → 决定是否段末等待，并把回复插进强制队列', () => {
  const st = plan.initState({ mode: '2', scripts: [{ text: '稿' }] });
  const decision = P.shouldWait({ remainingMs: 3000, genMs: 6000, maxWaitMs: 8000 });
  assert.equal(decision.wait, true);
  assert.equal(decision.waitMs, 3000);

  // 决定要等 → 回复进强制队列，下一轮 planNext 优先播它
  let s2 = plan.pushForced(st, { kind: '弹幕回复', text: '这位朋友问的是尺码，建议拍 L 码' });
  const r = plan.planNext(s2, 10000, { rnd: () => 0.5 });
  assert.equal(r.action, 'forced');
  assert.ok(r.item.text.includes('L 码'));

  // 决定不等 → 不插播，正常继续播稿
  const skip = P.shouldWait({ remainingMs: 0, genMs: 20000, maxWaitMs: 8000 });
  assert.equal(skip.wait, false);
  const r2 = plan.planNext(st, 10000, { rnd: () => 0.5 });
  assert.equal(r2.action, 'script', '来不及时应跳过回复，不能打断当前播放');
});


test('下发水位：空队列仍遵守防抖，避免异常重复拉取', () => {
  const near = P.shouldPush({ now: 10000, lastPushAt: 8000, queueSize: 0, lowWater: 1, leadMs: 6000 });
  assert.equal(near.push, false);
  const far = P.shouldPush({ now: 15000, lastPushAt: 8000, queueSize: 0, lowWater: 1, leadMs: 6000 });
  assert.equal(far.push, true);
});
