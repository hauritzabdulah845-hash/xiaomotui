const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const ai = require('../lib/ai');
const schema = require('../lib/schema');
const { mergeRecord } = require('../lib/record-merge');
const hubLib = require('../lib/live-hub');
const P = require('../lib/live-protocol');

test('ai: resolveConfig 按 租户独立密钥 > 平台托管池 > 本地兜底 解析，且 allowPlatformKeyPool=false 禁止继承平台池', () => {
  const platDb = {
    settings: {
      aiProvider: 'openai',
      aiBaseUrl: 'https://platform.example.com/v1',
      aiModel: 'gpt-4o-mini',
      aiApiKey: 'sk-platform-hosted-1234',
    },
  };
  ai.setPlatformDB(() => platDb.settings);

  // 未配置独立 Key 的租户默认继承平台托管池
  const t1Settings = {};
  const c1 = ai.resolveConfig(t1Settings);
  assert.equal(c1.sourceMode, 'platform');
  assert.equal(c1.apiKey, 'sk-platform-hosted-1234');
  assert.equal(ai.configured(t1Settings), true);

  // 租户关闭平台托管开关后回落为未配置
  const t2Settings = { allowPlatformKeyPool: false };
  const c2 = ai.resolveConfig(t2Settings);
  assert.equal(c2.sourceMode, 'local');
  assert.equal(ai.configured(t2Settings), false);

  // 租户填了自己的 Key 时优先级高于平台池
  const t3Settings = { aiApiKey: 'sk-tenant-own-9999', aiModel: 'deepseek-chat' };
  const c3 = ai.resolveConfig(t3Settings);
  assert.equal(c3.sourceMode, 'tenant');
  assert.equal(c3.apiKey, 'sk-tenant-own-9999');
  assert.equal(c3.model, 'deepseek-chat');

  ai.setPlatformDB(null);
});

test('ai: probe() 零 Token 探测精确识别五档状态（unconfigured / configured_unverified / ready / quota_exhausted / unreachable）', async () => {
  let mode = 'ok';
  const srv = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      if (mode === 'ok') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-4o-mini' }, { id: 'gpt-4o' }] }));
      } else if (mode === 'quota') {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } }));
      } else if (mode === 'unauth') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
      }
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`;
  ai.setPlatformDB(null);

  try {
    // 1. unconfigured
    const r1 = await ai.probe({ settings: { allowPlatformKeyPool: false } });
    assert.equal(r1.state, 'unconfigured');
    assert.equal(r1.ok, false);

    // 2. configured_unverified
    const okSettings = { aiBaseUrl: baseUrl, aiApiKey: 'sk-123456', aiModel: 'gpt-4o-mini' };
    const r2 = await ai.probe({ settings: okSettings, verify: false });
    assert.equal(r2.state, 'configured_unverified');

    // 3. ready
    mode = 'ok';
    const r3 = await ai.probe({ settings: okSettings, verify: true });
    assert.equal(r3.state, 'ready');
    assert.equal(r3.ok, true);
    assert.ok(Array.isArray(r3.models) && r3.models.includes('gpt-4o-mini'));

    // 4. quota_exhausted
    mode = 'quota';
    const r4 = await ai.probe({ settings: okSettings, verify: true });
    assert.equal(r4.state, 'quota_exhausted');
    assert.equal(r4.ok, false);

    // 5. unreachable
    mode = 'unauth';
    const r5 = await ai.probe({ settings: okSettings, verify: true });
    assert.equal(r5.state, 'unreachable');
    assert.equal(r5.ok, false);
  } finally {
    srv.close();
  }
});

test('live-hub: semiAutoReply 拦截进待确认池并支持 approve/rewrite/skip 与 triggerSoundFx 广播', async () => {
  const sent = [];
  const task = {
    id: 't-semi',
    name: '半自动测试场',
    semiAutoReply: true,
    audio: { mode: '0' },
    stream: [{ key: 's1', name: '循环讲解', text: '欢迎来到直播间，正在讲解热卖款。', loop: true }],
  };
  const hub = hubLib.createHub({
    log: () => {},
    authenticate: () => ({ tenantId: 't1', userId: 'u1', username: 'u', role: '企业管理员' }),
    loadTask: () => JSON.parse(JSON.stringify(task)),
    synthesize: async (text) => ({ ok: true, url: '/api/live/audio/mock.mp3', provider: 'mock', billableChars: text.length }),
    replyFor: async ({ content }) => ({ reply: '收到提问：' + content + '，今天下单立减20。', rule: '价格回复' }),
  });

  const conn = {
    id: 'c_semi',
    closed: false,
    on: () => {},
    send: (o) => { sent.push(typeof o === 'string' ? JSON.parse(o) : o); return true; },
    close: () => {},
  };
  hub.attach(conn);
  const hello = await hub.handle(conn, P.frame(P.C2S.HELLO, { token: 'tok', taskId: 't-semi' }));
  assert.equal(hello.ok, true);
  const s = hub.getSession('t-semi');

  // 触发音效广播
  const fx = hub.triggerSoundFx('t-semi', 'ding', { label: '上链接提示' });
  assert.equal(fx.ok, true);
  assert.equal(fx.sent, 1);
  const fxFrame = sent.find((f) => f.type === P.S2C.SOUNDFX);
  assert.equal(fxFrame.fxId, 'ding');

  // 半自动开启：收到弹幕进入 pendingReplies 且广播 PENDING_REPLY，不直接播报
  await hub.handle(conn, P.frame(P.C2S.BULLET, { nickname: '阿美', content: '多少钱一盒？', kind: 'reply' }));
  assert.equal(s.pendingReplies.length, 1);
  const pendingFrame = sent.find((f) => f.type === P.S2C.PENDING_REPLY);
  assert.equal(pendingFrame.item.nickname, '阿美');

  // 人工改写后放行（queueSize=1 会自动触发 pushForced -> advance 立即下发）
  const replyId = s.pendingReplies[0].id;
  const resolved = await hub.resolvePendingReply('t-semi', replyId, { decision: 'rewrite', overrideText: '阿美你好，今天到手只要 59 元！' });
  assert.equal(resolved.ok, true);
  assert.equal(s.pendingReplies.length, 0);

  const plays = sent.filter((f) => f.type === P.S2C.PLAY);
  assert.equal(plays.length, 2);
  assert.match(plays[1].text, /59 元/);

  // 热关闭 semiAutoReply
  hub.reloadTask('t-semi', Object.assign({}, task, { semiAutoReply: false }));
  assert.equal(s.semiAutoReply, false);
});

test('schema: settings.allowPlatformKeyPool / liveTasks.semiAutoReply / sessionTemplates 类型规范化正常', () => {
  const s1 = mergeRecord({}, { allowPlatformKeyPool: 'false' }, schema.schemaOf('settings')).record;
  assert.equal(s1.allowPlatformKeyPool, false);

  const t1 = mergeRecord({}, { semiAutoReply: '1' }, schema.schemaOf('liveTasks')).record;
  assert.equal(t1.semiAutoReply, true);

  const tpl = mergeRecord({}, {
    name: '晚间高频模板',
    productQueue: ['p1', 'p2'],
    timeSlots: [{ id: 'n1', start: '19:00', end: '22:00' }],
    semiAutoReply: 'true',
  }, schema.schemaOf('sessionTemplates')).record;
  assert.equal(tpl.name, '晚间高频模板');
  assert.deepEqual(tpl.productQueue, ['p1', 'p2']);
  assert.equal(tpl.semiAutoReply, true);
});
