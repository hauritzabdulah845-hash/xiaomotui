/**
 * WS 协议层 + 五类互动语 + 云播控会话中枢 回归测试
 * 运行：node --test tests/ws-hub.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const ws = require('../lib/ws-server');
const inter = require('../lib/interaction');
const H = require('../lib/live-hub');
const P = require('../lib/live-protocol');
const plan = require('../lib/audio-plan');

/* ---------------- 帧编解码 ---------------- */

test('acceptKey 与 RFC 6455 标准向量一致', () => {
  assert.equal(ws.acceptKey('dGhlIHNhbXBsZSBub25jZQ=='), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
});

test('短文本帧（客户端掩码）往返', () => {
  const key = Buffer.from([1, 2, 3, 4]);
  const f = ws.encodeFrame(ws.OP.TEXT, '你好 live', { mask: true, maskKey: key });
  assert.equal(f[0] & 0x0f, ws.OP.TEXT);
  assert.equal(f[1] & 0x80, 0x80);
  const d = ws.decodeFrames(f);
  assert.equal(d.error, null);
  assert.equal(d.frames.length, 1);
  assert.equal(d.frames[0].payload.toString('utf8'), '你好 live');
  assert.equal(d.frames[0].masked, true);
  assert.equal(d.rest.length, 0);
});

test('126 / 127 扩展长度都能正确解码', () => {
  const a = 'x'.repeat(300);
  const b = 'y'.repeat(70000);
  for (const s of [a, b]) {
    const f = ws.encodeFrame(ws.OP.BIN, Buffer.from(s), { mask: true, maskKey: Buffer.from([9, 8, 7, 6]) });
    const d = ws.decodeFrames(f);
    assert.equal(d.error, null, s.length + ' 字节不应报错');
    assert.equal(d.frames[0].payload.toString(), s);
  }
});

test('粘包：一次收到多帧能全部解出', () => {
  const one = (s) => ws.encodeFrame(ws.OP.TEXT, s, { mask: true, maskKey: Buffer.from([1, 1, 1, 1]) });
  const both = Buffer.concat([one('a'), one('b'), one('c')]);
  const d = ws.decodeFrames(both);
  assert.equal(d.frames.length, 3);
  assert.deepEqual(d.frames.map(f => f.payload.toString()), ['a', 'b', 'c']);
  assert.equal(d.rest.length, 0);
});

test('半包：数据没收全时留在 rest，不误解析', () => {
  const f = ws.encodeFrame(ws.OP.TEXT, 'abcdefgh', { mask: true, maskKey: Buffer.from([2, 2, 2, 2]) });
  const d = ws.decodeFrames(f.slice(0, f.length - 3));
  assert.equal(d.frames.length, 0);
  assert.ok(d.rest.length > 0);
  const d2 = ws.decodeFrames(Buffer.concat([d.rest, f.slice(f.length - 3)]));
  assert.equal(d2.frames[0].payload.toString(), 'abcdefgh');
});

test('分片：fin=0 的 text + continuation 能重组', () => {
  const k = Buffer.from([3, 3, 3, 3]);
  const a = ws.encodeFrame(ws.OP.TEXT, '前半', { mask: true, maskKey: k, fin: false });
  const b = ws.encodeFrame(ws.OP.CONT, '后半', { mask: true, maskKey: k });
  const d = ws.decodeFrames(Buffer.concat([a, b]));
  assert.equal(d.frames.length, 2);
  assert.equal(d.frames[0].fin, false);
  assert.equal(d.frames[1].fin, true);
  assert.equal(Buffer.concat(d.frames.map(f => f.payload)).toString('utf8'), '前半后半');
});

test('控制帧 opcode 正确：ping / pong / close', () => {
  for (const [op, name] of [[ws.OP.PING, 'ping'], [ws.OP.PONG, 'pong'], [ws.OP.CLOSE, 'close']]) {
    const f = ws.encodeFrame(op, Buffer.alloc(0));
    assert.equal(f[0] & 0x0f, op, name);
    assert.equal(ws.decodeFrames(f).frames[0].opcode, op);
  }
});

test('协议违规：RSV 位、超长 payload 都返回 error', () => {
  const bad = ws.encodeFrame(ws.OP.TEXT, 'x');
  bad[0] = bad[0] | 0x40;
  assert.match(ws.decodeFrames(bad).error || '', /RSV/);
  const big = ws.encodeFrame(ws.OP.TEXT, 'z'.repeat(3000));
  assert.match(ws.decodeFrames(big, 1000).error || '', /超过上限/);
});

test('客户端帧必须掩码：decodeFrames 会标出 masked=false', () => {
  const f = ws.encodeFrame(ws.OP.TEXT, 'plain');
  assert.equal(ws.decodeFrames(f).frames[0].masked, false);
});

/* ---------------- 五类互动语 ---------------- */

test('昵称清洗：控制字符与引号被剥离，超长截断', () => {
  assert.equal(inter.normalizeNick('<script>\u0001'), 'script');
  assert.equal(inter.normalizeNick(''), '这位朋友');
  assert.ok(inter.normalizeNick('一二三四五六七八九十十一十二十三', 6).length <= 7);
});

test('占位符渲染：[昵称] [时间] [在线] [平台]', () => {
  const s = inter.render('欢迎[昵称]，现在是[时间]，在线[在线]人（[平台]）', {
    nickname: '小王', time: '下午1点', online: 128, platform: '抖音',
  });
  assert.equal(s, '欢迎小王，现在是下午1点，在线128人（抖音）');
});

test('选词确定性：同一 seed 永远同一句', () => {
  const t = ['A', 'B', 'C'];
  assert.equal(inter.pickTemplate(t, 4), inter.pickTemplate(t, 4));
  assert.equal(inter.pickTemplate(t, 4), 'B');
});

test('节流：同类最小间隔内不重复触发', () => {
  let st = inter.initState();
  const r1 = inter.shouldFire(st, inter.KINDS.WELCOME, 1000);
  assert.equal(r1.fire, true);
  st = r1.state;
  const r2 = inter.shouldFire(st, inter.KINDS.WELCOME, 1000 + 3000);
  assert.equal(r2.fire, false);
  assert.match(r2.reason, /不足/);
  const r3 = inter.shouldFire(r2.state, inter.KINDS.WELCOME, 1000 + 9000);
  assert.equal(r3.fire, true);
});

test('节流：每分钟上限生效，滑出窗口后恢复', () => {
  const cfg = Object.assign({}, inter.DEFAULT_CFG, {
    minIntervalMs: { welcome: 0, follow: 0, thumb: 0, reply: 0, clock: 0 },
    maxPerMinute: { welcome: 0, follow: 0, thumb: 3, reply: 0, clock: 0 },
  });
  let st = inter.initState(cfg);
  const now = 100000;
  const fired = [];
  for (let i = 0; i < 5; i++) {
    const r = inter.shouldFire(st, inter.KINDS.THUMB, now + i * 1000, cfg);
    st = r.state;
    fired.push(r.fire);
  }
  assert.deepEqual(fired, [true, true, true, false, false], '同一分钟内第 4 次起应被拦住');
  assert.match(inter.shouldFire(st, inter.KINDS.THUMB, now + 5000, cfg).reason, /上限/);
  assert.equal(inter.shouldFire(st, inter.KINDS.THUMB, now + 61000, cfg).fire, true, '滑出 60 秒窗口应恢复');
});

test('关闭后一律不触发；未知类型不触发', () => {
  const off = Object.assign({}, inter.DEFAULT_CFG, { enabled: false });
  assert.equal(inter.shouldFire(inter.initState(off), inter.KINDS.WELCOME, 1000, off).fire, false);
  assert.equal(inter.shouldFire(inter.initState(), 'unknown', 1000).fire, false);
});

test('makeInteraction 产出可插播条目，含优先级与来源', () => {
  const r = inter.makeInteraction({
    state: inter.initState(), kind: inter.KINDS.FOLLOW, now: 1000,
    ctx: { nickname: '阿强' },
  });
  assert.ok(r.item);
  assert.equal(r.item.source, '互动语');
  assert.ok(r.item.text.includes('阿强'));
  assert.ok(r.item.priority > 0);
});

test('批量事件：触发与跳过分别归类', () => {
  const r = inter.processEvents([
    { kind: 'welcome', now: 1000, ctx: { nickname: 'A' } },
    { kind: 'welcome', now: 2000, ctx: { nickname: 'B' } },
    { kind: 'welcome', now: 9000, ctx: { nickname: 'C' } },
  ]);
  assert.equal(r.fired.length, 2);
  assert.equal(r.skipped.length, 1);
});

/* ---------------- 会话中枢 ---------------- */

function fakeConn() {
  return {
    id: crypto.randomBytes(4).toString('hex'),
    closed: false, ready: false, meta: {}, sent: [], _h: {},
    send(o) { this.sent.push(o); return true; },
    close(code, reason) { this.closed = true; this.sent.push({ type: '__close', code, reason }); return true; },
    on(ev, fn) { this._h[ev] = fn; return this; },
    emit(ev, arg) { if (this._h[ev]) this._h[ev](arg, this); },
    last(type) { return this.sent.filter(x => x.type === type).pop(); },
  };
}

function makeHub(over) {
  let clock = 1700000000000;
  const events = [];
  const task = {
    id: 'T1', name: '测试直播', platform: '抖音',
    stream: [
      { key: 'p1', name: '开场', text: '欢迎来到直播间，今天讲三件事。' },
      { key: 'p2', name: '卖点', text: '第一件是省时间，第二件是省人力。' },
    ],
    voice: { anchor: '晓雅' },
  };
  const cfg = Object.assign({
    now: () => clock,
    log: () => {},
    rnd: () => 0.5,
    authenticate: (token, taskId) => token === 'good' ? { tenantId: 'tenantA', userId: 'u1', username: 'tester', role: '企业管理员' } : null,
    loadTask: (tid, id) => id === 'T1' ? task : null,
    onEvent: (tid, id, ev) => events.push({ tid, id, ev }),
  }, over || {});
  const hub = H.createHub(cfg);
  return { hub, task, events, setNow: (n) => { clock = n; }, getNow: () => clock };
}

test('状态迁移表：只允许合法路径', () => {
  assert.equal(H.canTransition('idle', 'live'), false);
  assert.equal(H.canTransition('idle', 'connecting'), true);
  assert.equal(H.canTransition('live', 'reconnecting'), true);
  assert.equal(H.canTransition('failed', 'live'), false);
  assert.equal(H.canTransition('reconnecting', 'live'), true);
});

test('hello 鉴权失败：回 error 并关闭连接', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  const r = await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'bad', taskId: 'T1' }));
  assert.equal(r.ok, false);
  assert.equal(c.last(P.S2C.ERROR).code, 401);
  assert.equal(c.closed, true);
});

test('hello 任务不存在：回 404', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  const r = await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'NOPE' }));
  assert.equal(r.ok, false);
  assert.equal(c.last(P.S2C.ERROR).code, 404);
});

test('hello 成功：先回 hello，再立即下发第一条 play', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  const r = await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  assert.equal(r.ok, true);
  assert.ok(c.last(P.S2C.HELLO));
  const play = c.last(P.S2C.PLAY);
  assert.ok(play);
  assert.equal(play.seq, 1);
  assert.equal(play.textOnly, true, '未配 TTS 时应降级为纯文本');
  assert.ok(play.text.includes('欢迎'));
  const s = hub.sessions.get('T1');
  assert.equal(s.status, H.LINK.LIVE);
  assert.equal(s.players.size, 1);
});

test('seq 单调；played 重复上报被忽略，不重复推进', async () => {
  const { hub, events } = makeHub();
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');
  const first = s.seq;
  const a = await hub.handle(c, P.frame(P.C2S.PLAYED, { seq: first, reason: 'ended' }));
  assert.equal(a.pushed, true);
  assert.equal(s.seq, first + 1);
  const b = await hub.handle(c, P.frame(P.C2S.PLAYED, { seq: first, reason: 'ended' }));
  assert.equal(b.ok, false);
  assert.match(b.reason, /重复上报/);
  assert.equal(s.seq, first + 1, '重复上报不得再推进');
  assert.equal(events.length, 1, '播报流水只记一次');
});

test('progress 更新剩余时长；bullet 触发互动语并插播', async () => {
  const { hub, setNow } = makeHub();
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');
  await hub.handle(c, P.frame(P.C2S.PROGRESS, { seq: 1, positionMs: 4000, durationMs: 12000 }));
  assert.equal(s.remainingMs, 8000);
  await hub.handle(c, P.frame(P.C2S.BULLET, { kind: 'welcome', nickname: '小美', content: '' }));
  assert.equal(s.stats.bullets, 1);
  assert.ok(c.sent.some(x => x.type === P.S2C.ADD_AUDIO), '应广播插播通知');
  const plays = c.sent.filter(x => x.type === P.S2C.PLAY);
  assert.ok(plays.some(p => String(p.text).includes('小美')), '互动语应立即插播（队列已被消费）');
});

test('播完之后断线重连，不重播已播完的那一条', async () => {
  /*
   * 30 分钟长跑压测抓到的真问题：
   *   onPlayed 播完后没有清 s.current，重连时 hi() 走「续播」分支，
   *   把**已播完**的最后一条原样重发 —— 客户听到「同一句话说了两遍」。
   *
   * 关键在于「播完那一刻没有下一条可推」：
   * 如果队列里还有内容，advance 会立刻把 current 换成新的一条，bug 就被掩盖了。
   * 真实场景里这发生在「话术播完一轮、进下一轮之前」的那几秒，
   * 也就是客户最容易在这时候锁屏/断网的时候。
   */
  const { hub, setNow } = makeHub();
  const c1 = fakeConn(); hub.attach(c1);
  await hub.handle(c1, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');

  // 把话术从 plan 里清空 → 播完这一条之后 advance 推不出新内容。
  // 注意字段名是 plan.scripts（不是 stream）：initState 把话术存在 scripts 里，
  // 只改 task.stream 是没用的，plan 里存的是拷贝。
  s.task.stream = [];
  s.plan = Object.assign({}, s.plan, { scripts: [], forced: [] });

  const first = c1.sent.filter((x) => x.type === P.S2C.PLAY).pop();
  await hub.handle(c1, P.frame(P.C2S.PLAYED, { seq: first.seq, reason: 'ended' }));

  const curAfter = s.current ? s.current.seq : null;
  assert.notEqual(curAfter, first.seq,
    '播完后 current 仍指向已播完的 #' + first.seq + '，断线重连会把它重播一次');

  c1.emit('close');
  await new Promise((r) => setTimeout(r, 10));

  const c2 = fakeConn(); hub.attach(c2);
  await hub.handle(c2, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const replayed = c2.sent.filter((x) => x.type === P.S2C.PLAY && x.seq === first.seq);
  assert.equal(replayed.length, 0, '重连后又把已播完的 #' + first.seq + ' 重发了一次');
});

test('播到一半断线重连：应该续发同一条（这时重发是对的）', async () => {
  // 上面那条守「不该重播」，这条守「该续播的还得续」—— 修 bug 时不能把功能一起关掉
  const { hub } = makeHub();
  const c1 = fakeConn(); hub.attach(c1);
  await hub.handle(c1, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');
  const first = c1.sent.filter((x) => x.type === P.S2C.PLAY).pop();
  await hub.handle(c1, P.frame(P.C2S.PROGRESS, { seq: first.seq, positionMs: 1000, durationMs: 8000 }));
  assert.ok(s.current, '播到一半时 current 应该还在');

  c1.emit('close');
  await new Promise((r) => setTimeout(r, 10));

  const c2 = fakeConn(); hub.attach(c2);
  await hub.handle(c2, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const resumed = c2.sent.filter((x) => x.type === P.S2C.PLAY && x.seq === first.seq);
  assert.equal(resumed.length, 1, '没播完的那条应该续发');
  assert.equal(c2.sent.find((x) => x.type === P.S2C.HELLO).resumed, true, 'hello 里应标记 resumed');
});

test('被限流掉弹幕不调用 replyFor（否则限流等于白烧 LLM token）', async () => {
  let calls = 0;
  const { hub, setNow } = makeHub({
    replyFor: () => { calls++; return '这是生成的回复'; },
  });
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');

  // reply 类互动语最小间隔 2 秒：第 1 条发，第 2 条必被限流
  await hub.handle(c, P.frame(P.C2S.BULLET, { kind: 'reply', nickname: '甲', content: '多少钱' }));
  assert.equal(calls, 1, '第一条要发，必须生成');
  setNow(1700000000000 + 500);
  const r = await hub.handle(c, P.frame(P.C2S.BULLET, { kind: 'reply', nickname: '乙', content: '有货吗' }));
  assert.equal(r.fired, false, '500ms 内第二条应被最小间隔拦下');
  assert.equal(calls, 1, '被限流的弹幕不能触发 LLM 生成 —— 这是纯浪费');

  // 过了间隔再发，才应该再生成一次
  setNow(1700000000000 + 3000);
  await hub.handle(c, P.frame(P.C2S.BULLET, { kind: 'reply', nickname: '丙', content: '包邮吗' }));
  assert.equal(calls, 2, '过了最小间隔应恢复正常生成');
});

test('等待对齐：生成慢于剩余时长时 holdUntil 生效，暂缓下发', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');
  await hub.handle(c, P.frame(P.C2S.PROGRESS, { seq: 1, positionMs: 1000, durationMs: 3000 }));
  await hub.handle(c, P.frame(P.C2S.BULLET, { kind: 'reply', nickname: '观众', content: '多少钱', genMs: 5000 }));
  assert.ok(c.sent.some(x => x.type === P.S2C.DENG_DANMU), '应下发等待提示');
  assert.ok(s.holdUntil > 0, '应进入段末等待');
  const before = s.seq;
  await hub.handle(c, P.frame(P.C2S.PLAYED, { seq: 1, reason: 'ended' }));
  assert.equal(s.seq, before, '等待期内不得下发新条');
});

test('TTS 注入成功：textOnly 翻转为 false 且带上 url', async () => {
  const { hub } = makeHub({
    synthesize: async () => ({ ok: true, url: '/api/live/audio/abc.mp3', provider: 'openai' }),
  });
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const play = c.last(P.S2C.PLAY);
  assert.equal(play.textOnly, false);
  assert.equal(play.url, '/api/live/audio/abc.mp3');
});

test('断线 → reconnecting；宽限期过 → failed', async () => {
  const { hub, setNow, getNow } = makeHub();
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');
  c.emit('close');
  assert.equal(s.status, H.LINK.RECONNECTING);
  setNow(getNow() + 61000);
  await hub.tick();
  assert.equal(s.status, H.LINK.FAILED);
  assert.equal(s.players.size, 0);
});

test('断线重连：重发 current（seq 不变），不重复计数', async () => {
  const { hub } = makeHub();
  const c1 = fakeConn(); hub.attach(c1);
  await hub.handle(c1, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');
  const cur = Object.assign({}, s.current);
  c1.emit('close');
  const c2 = fakeConn(); hub.attach(c2);
  const r = await hub.handle(c2, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  assert.equal(r.resumed, true);
  assert.equal(s.status, H.LINK.LIVE);
  assert.equal(s.stats.reconnects, 1);
  const replay = c2.sent.filter(x => x.type === P.S2C.PLAY).pop();
  assert.equal(replay.seq, cur.seq, '续播必须沿用原 seq');
  assert.equal(s.seq, cur.seq, '续播不得推进新 seq');
});

test('pause / resume / close 状态与广播', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  assert.equal(hub.pause('T1').ok, true);
  assert.ok(c.last(P.S2C.PAUSE));
  assert.equal(hub.resume('T1').ok, true);
  assert.ok(c.last(P.S2C.RESUME));
  assert.equal(hub.close('T1').ok, true);
  assert.ok(c.last(P.S2C.CLOSE));
  assert.equal(hub.sessions.get('T1').status, H.LINK.ENDED);
});

test('未鉴权直接发 played：回 409，不推进', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.PLAYED, { seq: 1 }));
  assert.equal(c.last(P.S2C.ERROR).code, 409);
  assert.equal(hub.sessions.size, 0);
});

test('describe / stats 汇总在线会话与计数', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  await hub.handle(c, P.frame(P.C2S.PLAYED, { seq: 1, reason: 'ended' }));
  const d = hub.describe();
  assert.equal(d.length, 1);
  assert.equal(d[0].taskId, 'T1');
  assert.ok(d[0].logs.length > 0);
  assert.equal(hub.stats().sessions, 1);
  assert.ok(hub.stats().played >= 1);
});

test('编排联动：多条播报不出现相邻重复素材', async () => {
  const { hub } = makeHub({
    rnd: Math.random,
    loadTask: () => ({
      id: 'T1', name: '联动', platform: '抖音',
      stream: [{ key: 'p1', text: '第一段话术' }, { key: 'p2', text: '第二段话术' }],
      audio: {
        mode: '4', hostRatio: 50, hostGapSec: 0, auxGapSec: 0,
        hostAudios: [{ id: 'H1', url: 'https://x/h1.mp3', durMs: 20000, text: '主一' }, { id: 'H2', url: 'https://x/h2.mp3', durMs: 20000, text: '主二' }],
        auxAudios: [{ id: 'A1', url: 'https://x/a1.mp3', durMs: 20000, text: '辅一' }, { id: 'A2', url: 'https://x/a2.mp3', durMs: 20000, text: '辅二' }],
      },
    }),
  });
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');
  const ids = [];
  for (let i = 1; i <= 8; i++) {
    const p = c.sent.filter(x => x.type === P.S2C.PLAY).pop();
    ids.push(p.itemId);
    await hub.handle(c, P.frame(P.C2S.PLAYED, { seq: i, reason: 'ended' }));
  }
  let dup = 0;
  for (let i = 1; i < ids.length; i++) if (ids[i] === ids[i - 1]) dup++;
  assert.equal(dup, 0, '相邻音频不能重复：' + ids.join(','));
  assert.ok(s.stats.played >= 8);
});

test('played(reason=error) 不计失败；只有 error 帧才触发强制换签名', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  await hub.handle(c, P.frame(P.C2S.HELLO, { token: 'good', taskId: 'T1' }));
  const s = hub.sessions.get('T1');
  for (let i = 1; i <= 12; i++) {
    await hub.handle(c, P.frame(P.C2S.PLAYED, { seq: i, reason: 'error' }));
  }
  assert.equal(s.stats.errors, 0, 'played 的结束原因不能计入失败次数');
  assert.equal(s.stats.forceRefresh, 0, '更不该误触发换签名');
  for (let i = 0; i < 10; i++) {
    await hub.handle(c, P.frame(P.C2S.ERROR, { itemId: 'x', code: 'media-error' }));
  }
  assert.equal(s.stats.errors, 10, '真正的音频加载失败应计数');
  assert.ok(s.stats.forceRefresh >= 1, '连续失败达到阈值应强制换签名');
});

test('非法 JSON 帧回 error，不打崩连接', async () => {
  const { hub } = makeHub();
  const c = fakeConn(); hub.attach(c);
  const r = await hub.handle(c, '{not json');
  assert.equal(r.ok, false);
  assert.equal(c.closed, false);
  assert.ok(c.last(P.S2C.ERROR));
});
