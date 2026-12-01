'use strict';
/**
 * 音色复刻轮询器回归测试。
 *
 * 用内存假 store / DB 造出「真实模式 + 训练中」的音色，
 * 驱动 queryClone 的不同结果，验证状态迁移与各种放弃条件。
 */

const test = require('node:test');
const assert = require('node:assert');
const { AsyncLocalStorage } = require('node:async_hooks');

const { startVoiceClonePoller } = require('../lib/voice-clone-poller');
const { STATUS } = require('../lib/voice-clone');

/* ---------------- 测试夹具 ---------------- */

/** 造一个只有单个租户的内存 store */
function makeStore(tenantId, DB) {
  const als = new AsyncLocalStorage();
  let saved = 0;
  return {
    als,
    saved: () => saved,
    loadData: () => DB,
    forEachTenant(fn) {
      return als.run({ tenantId, dataTenant: tenantId, userId: 'system' }, () => fn(tenantId));
    },
    save() { saved++; },
  };
}

function makePoller(DB, opts) {
  const o = opts || {};
  const store = makeStore('t-test', DB);
  const events = [];
  const poller = startVoiceClonePoller({
    store,
    DB,
    saveDB: () => store.save(),
    queryClone: o.queryClone || (async () => ({ status: STATUS.PENDING })),
    realCapable: o.realCapable || (() => true),
    intervalMs: 600000,       // 测试里不让它自己跑，手动调 tick()
    maxPolls: o.maxPolls,
    maxAgeMs: o.maxAgeMs,
    errorLimit: o.errorLimit,
    concurrency: o.concurrency,
    onEvent: (type, payload) => events.push({ type, payload }),
  });
  return { poller, store, events };
}

/** 造一个训练中的真实音色 */
function pendingVoice(over) {
  return Object.assign({
    id: 'v1', name: '主播-A', mode: 'real', provider: 'aliyun',
    providerVoiceId: 'cosyvoice-v2-zxab12-abc',
    status: STATUS.PENDING,
    createdAt: new Date().toISOString(),
    pollCount: 0, pollErrors: 0,
  }, over || {});
}

/* ---------------- 状态迁移 ---------------- */

test('PENDING → 训练完成：状态、trainedAt、事件都正确', async () => {
  const DB = { voiceClones: [pendingVoice()], settings: {} };
  const { poller, store, events } = makePoller(DB, {
    queryClone: async () => ({ status: STATUS.READY }),
  });
  await poller.tick();
  const v = DB.voiceClones[0];
  assert.strictEqual(v.status, STATUS.READY);
  assert.ok(v.trainedAt, '应记录完成时间');
  assert.strictEqual(v.pollCount, 1);
  assert.ok(v.lastPolledAt);
  assert.strictEqual(v.failReason, '');
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].type, 'ready');
  assert.strictEqual(events[0].payload.voiceId, 'cosyvoice-v2-zxab12-abc');
  assert.ok(store.saved() > 0, '状态变化应落库');
  poller.stop();
});

test('仍然 PENDING：只累加 pollCount，不改状态', async () => {
  const DB = { voiceClones: [pendingVoice()], settings: {} };
  const { poller } = makePoller(DB, { queryClone: async () => ({ status: STATUS.PENDING }) });
  await poller.tick();
  await poller.tick();
  const v = DB.voiceClones[0];
  assert.strictEqual(v.status, STATUS.PENDING);
  assert.strictEqual(v.pollCount, 2);
  assert.ok(!v.trainedAt);
  poller.stop();
});

test('服务商返回 UNDEPLOYED → 训练失败 + 给出原因', async () => {
  const DB = { voiceClones: [pendingVoice()], settings: {} };
  const { poller, events } = makePoller(DB, {
    queryClone: async () => ({ status: STATUS.FAILED }),
  });
  await poller.tick();
  const v = DB.voiceClones[0];
  assert.strictEqual(v.status, STATUS.FAILED);
  assert.match(v.failReason, /UNDEPLOYED/);
  assert.strictEqual(events[0].type, 'failed');
  poller.stop();
});

/* ---------------- 不该被处理的情况 ---------------- */

test('跳过非真实模式（演示 / 内置）', async () => {
  const DB = {
    voiceClones: [
      pendingVoice({ id: 'v1', mode: 'demo' }),
      pendingVoice({ id: 'v2', mode: 'builtin' }),
    ],
    settings: {},
  };
  let called = 0;
  const { poller } = makePoller(DB, { queryClone: async () => { called++; return { status: STATUS.READY }; } });
  const n = await poller.tick();
  assert.strictEqual(n, 0);
  assert.strictEqual(called, 0);
  assert.strictEqual(DB.voiceClones[0].status, STATUS.PENDING);
  poller.stop();
});

test('跳过已完成的音色（不重复查）', async () => {
  const DB = { voiceClones: [pendingVoice({ status: STATUS.READY })], settings: {} };
  let called = 0;
  const { poller } = makePoller(DB, { queryClone: async () => { called++; return { status: STATUS.READY }; } });
  await poller.tick();
  assert.strictEqual(called, 0);
  poller.stop();
});

test('跳过没有 providerVoiceId 的记录', async () => {
  const DB = { voiceClones: [pendingVoice({ providerVoiceId: '' })], settings: {} };
  let called = 0;
  const { poller } = makePoller(DB, { queryClone: async () => { called++; } });
  await poller.tick();
  assert.strictEqual(called, 0);
  poller.stop();
});

test('租户没配 key（realCapable=false）时不下发请求', async () => {
  const DB = { voiceClones: [pendingVoice()], settings: {} };
  let called = 0;
  const { poller } = makePoller(DB, {
    realCapable: () => false,
    queryClone: async () => { called++; return { status: STATUS.READY }; },
  });
  await poller.tick();
  assert.strictEqual(called, 0);
  assert.strictEqual(DB.voiceClones[0].status, STATUS.PENDING);
  poller.stop();
});

/* ---------------- 放弃条件 ---------------- */

test('轮询次数到上限 → 标失败，不再查', async () => {
  const DB = { voiceClones: [pendingVoice({ pollCount: 5 })], settings: {} };
  let called = 0;
  const { poller } = makePoller(DB, {
    maxPolls: 5,
    queryClone: async () => { called++; return { status: STATUS.PENDING }; },
  });
  await poller.tick();
  const v = DB.voiceClones[0];
  assert.strictEqual(v.status, STATUS.FAILED);
  assert.match(v.failReason, /轮询次数/);
  assert.strictEqual(called, 0);
  poller.stop();
});

test('创建太久还没好 → 标失败', async () => {
  const old = new Date(Date.now() - 31 * 60 * 1000).toISOString();
  const DB = { voiceClones: [pendingVoice({ createdAt: old })], settings: {} };
  const { poller } = makePoller(DB, { maxAgeMs: 30 * 60 * 1000, queryClone: async () => ({ status: STATUS.READY }) });
  await poller.tick();
  const v = DB.voiceClones[0];
  assert.strictEqual(v.status, STATUS.FAILED);
  assert.match(v.failReason, /超过/);
  poller.stop();
});

test('连续查询异常到阈值 → 标失败并保留最后一次错误', async () => {
  const DB = { voiceClones: [pendingVoice({ pollErrors: 2 })], settings: {} };
  const { poller } = makePoller(DB, {
    errorLimit: 3,
    queryClone: async () => { throw new Error('ECONNRESET'); },
  });
  await poller.tick();
  const v = DB.voiceClones[0];
  assert.strictEqual(v.status, STATUS.FAILED);
  assert.match(v.failReason, /连续 3 次查询失败/);
  assert.match(v.failReason, /ECONNRESET/);
  poller.stop();
});

test('偶发异常不标失败，只累加错误数', async () => {
  const DB = { voiceClones: [pendingVoice()], settings: {} };
  const { poller } = makePoller(DB, {
    errorLimit: 5,
    queryClone: async () => { throw new Error('timeout'); },
  });
  await poller.tick();
  const v = DB.voiceClones[0];
  assert.strictEqual(v.status, STATUS.PENDING);
  assert.strictEqual(v.pollErrors, 1);
  assert.match(v.lastPollError, /timeout/);
  poller.stop();
});

test('异常后成功后把 pollErrors 归零', async () => {
  // 先让一次查询抛错（累加 pollErrors），再让它成功 —— 失败计数应被清掉
  const DB = { voiceClones: [pendingVoice({ pollErrors: 3, lastPollError: 'x' })], settings: {} };
  let mode = 'error';
  const { poller } = makePoller(DB, {
    queryClone: async () => {
      if (mode === 'error') throw new Error('flaky');
      return { status: STATUS.READY };
    },
  });
  await poller.tick();
  assert.strictEqual(DB.voiceClones[0].status, STATUS.PENDING);
  assert.strictEqual(DB.voiceClones[0].pollErrors, 4);

  mode = 'ok';
  await poller.tick();
  assert.strictEqual(DB.voiceClones[0].pollErrors, 0, '成功后错误计数应归零');
  assert.strictEqual(DB.voiceClones[0].status, STATUS.READY);
  poller.stop();
});

/* ---------------- 其他 ---------------- */

test('queryClone 返回 null 时保持原状态，只刷时间戳', async () => {
  const DB = { voiceClones: [pendingVoice()], settings: {} };
  const { poller } = makePoller(DB, { queryClone: async () => null });
  await poller.tick();
  const v = DB.voiceClones[0];
  assert.strictEqual(v.status, STATUS.PENDING);
  assert.ok(v.pollCount > 0);
  poller.stop();
});

test('统计自增正确', async () => {
  const DB = { voiceClones: [pendingVoice()], settings: {} };
  const { poller } = makePoller(DB, { queryClone: async () => ({ status: STATUS.READY }) });
  await poller.tick();
  assert.strictEqual(poller.stats.rounds, 1);
  assert.strictEqual(poller.stats.checked, 1);
  assert.strictEqual(poller.stats.became, 1);
  poller.stop();
});

test('并发上限生效：多个音色分批查询', async () => {
  const list = [];
  for (let i = 0; i < 7; i++) list.push(pendingVoice({ id: 'v' + i, providerVoiceId: 'pv' + i }));
  const DB = { voiceClones: list, settings: {} };
  let active = 0, peak = 0;
  const { poller } = makePoller(DB, {
    concurrency: 2,
    queryClone: async () => {
      active++; peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { status: STATUS.READY };
    },
  });
  await poller.tick();
  assert.ok(peak <= 2, '并发峰值应 ≤ 2，实际 ' + peak);
  assert.strictEqual(DB.voiceClones.filter((v) => v.status === STATUS.READY).length, 7);
  poller.stop();
});

test('stop() 后 tick 不再处理', async () => {
  const DB = { voiceClones: [pendingVoice()], settings: {} };
  let called = 0;
  const { poller } = makePoller(DB, { queryClone: async () => { called++; return { status: STATUS.READY }; } });
  poller.stop();
  await poller.tick();
  assert.strictEqual(called, 0);
});

test('没有任何待查音色时不报错、不计入 checked', async () => {
  const DB = { voiceClones: [], settings: {} };
  const { poller } = makePoller(DB);
  const n = await poller.tick();
  assert.strictEqual(n, 0);
  assert.strictEqual(poller.stats.checked, 0);
  poller.stop();
});
