'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('zlib');

const bc = require('../lib/barrage-collector');
const sb = require('../lib/secretbox');

test('1. 分享口令与 13 平台直播间链接解析 + SSRF 内网拦截', () => {
  const dyShort = bc.parseShareUrl('7.48 复制打开抖音，看看【旗舰店直播】 https://v.douyin.com/iY3K2abc/ 直接开播！');
  assert.equal(dyShort.ok, true);
  assert.equal(dyShort.platform, 'douyin');
  assert.equal(dyShort.shortLink, true);
  assert.equal(dyShort.roomId, 'iY3K2abc');

  const bili = bc.parseShareUrl('https://live.bilibili.com/21452505?from=search');
  assert.equal(bili.ok, true);
  assert.equal(bili.platform, 'bilibili');
  assert.equal(bili.roomId, '21452505');
  assert.equal(bili.recommendedMode, 'native-ws');

  const buyin = bc.parseShareUrl('https://buyin.jinritemai.com/dashboard/live/control?room_id=998877');
  assert.equal(buyin.platform, 'douyin_ecommerce');
  assert.equal(buyin.roomId, '998877');

  const ks = bc.parseShareUrl('https://live.kuaishou.com/u/kuaishou_host_01');
  assert.equal(ks.platform, 'kuaishou');
  assert.equal(ks.roomId, 'kuaishou_host_01');

  const wx = bc.parseShareUrl('https://channels.weixin.qq.com/platform/live/liveBuild?objectId=wxobj_88');
  assert.equal(wx.platform, 'wechat_channels');

  const tb = bc.parseShareUrl('https://tbzb.taobao.com/live/room?liveId=5566');
  assert.equal(tb.platform, 'taobao');

  const pdd = bc.parseShareUrl('https://mms.pinduoduo.com/live?showId=pdd99');
  assert.equal(pdd.platform, 'pinduoduo_merchant');

  const jd = bc.parseShareUrl('https://jdlive.jd.com/room?id=jd77');
  assert.equal(jd.platform, 'jd');

  const xhs = bc.parseShareUrl('https://ark.xiaohongshu.com/live/center?room_id=xhs123');
  assert.equal(xhs.platform, 'xiaohongshu');

  assert.equal(bc.isPrivateOrLoopbackHost('127.0.0.1'), true);
  assert.equal(bc.isPrivateOrLoopbackHost('localhost'), true);
  assert.equal(bc.isPrivateOrLoopbackHost('192.168.1.10'), true);
  assert.equal(bc.isPrivateOrLoopbackHost('169.254.169.254'), true);
  assert.equal(bc.isPrivateOrLoopbackHost('10.0.0.1'), true);
  assert.equal(bc.isPrivateOrLoopbackHost('::1'), true);
  assert.equal(bc.isPrivateOrLoopbackHost('live.douyin.com'), false);
  assert.equal(bc.catalogSummary().length, 13);
});

test('2. B站二进制数据包编解码（含 zlib protoVer=2 与指令归一）', () => {
  const dmJson = { cmd: 'DANMU_MSG', info: [[], '这件羽绒服怎么洗', [10086, '小鹿同学']] };
  const giftJson = { cmd: 'SEND_GIFT', data: { uname: '王总', giftName: '小花花', num: 3 } };
  const inner = Buffer.concat([
    bc.encodeBiliPacket(5, dmJson, 0),
    bc.encodeBiliPacket(5, giftJson, 0),
  ]);
  const compressed = zlib.deflateSync(inner);
  const outer = Buffer.concat([
    bc.encodeBiliPacket(3, Buffer.from([0, 0, 1, 200]), 1), // 人气 = 456
    bc.encodeBiliPacket(5, compressed, 2),
  ]);

  const pkts = bc.decodeBiliPackets(outer);
  assert.equal(pkts.length, 3);
  assert.equal(pkts[0].popularity, 456);

  const e1 = bc.parseBiliCmd(pkts[1].json);
  assert.deepEqual(e1, { kind: 'reply', nickname: '小鹿同学', content: '这件羽绒服怎么洗', uid: '10086' });

  const e2 = bc.parseBiliCmd(pkts[2].json);
  assert.equal(e2.kind, 'gift');
  assert.equal(e2.nickname, '王总');
  assert.equal(e2.giftName, '小花花');
  assert.equal(e2.giftCount, 3);
});

test('3. 抖音纯 JS Protobuf 帧解码（PushFrame -> gzip Response -> Chat/Member/Ack）', () => {
  // 构造 User { nickname(field 3) = '成都张姐' }
  const userBuf = bc.encodeProtoFieldBytes(3, Buffer.from('成都张姐', 'utf8'));
  // 构造 WebcastChatMessage { user(2), content(3) = '今天发货吗' }
  const chatPayload = Buffer.concat([
    bc.encodeProtoFieldBytes(2, userBuf),
    bc.encodeProtoFieldBytes(3, Buffer.from('今天发货吗', 'utf8')),
  ]);
  // 构造 WebcastMemberMessage { user(2), online(3) = 520 }
  const memPayload = Buffer.concat([
    bc.encodeProtoFieldBytes(2, bc.encodeProtoFieldBytes(3, Buffer.from('新朋友阿凯', 'utf8'))),
    bc.encodeProtoFieldVarint(3, 520),
  ]);
  const msg1 = Buffer.concat([
    bc.encodeProtoFieldBytes(1, Buffer.from('WebcastChatMessage', 'utf8')),
    bc.encodeProtoFieldBytes(2, chatPayload),
  ]);
  const msg2 = Buffer.concat([
    bc.encodeProtoFieldBytes(1, Buffer.from('WebcastMemberMessage', 'utf8')),
    bc.encodeProtoFieldBytes(2, memPayload),
  ]);
  // Response { messages(1), needAck(7)=1, internalExt(9)='ext-ok' }
  const respBuf = Buffer.concat([
    bc.encodeProtoFieldBytes(1, msg1),
    bc.encodeProtoFieldBytes(1, msg2),
    bc.encodeProtoFieldVarint(7, 1),
    bc.encodeProtoFieldBytes(9, Buffer.from('ext-ok', 'utf8')),
  ]);
  const gzResp = zlib.gzipSync(respBuf);
  const pushFrame = Buffer.concat([
    bc.encodeProtoFieldVarint(2, 99887766),
    bc.encodeProtoFieldBytes(7, Buffer.from('msg', 'utf8')),
    bc.encodeProtoFieldBytes(8, gzResp),
  ]);

  const decoded = bc.decodeDouyinPushFrame(pushFrame);
  assert.equal(decoded.logId, 99887766);
  assert.equal(decoded.needAck, true);
  assert.equal(decoded.internalExt, 'ext-ok');
  assert.equal(decoded.events.length, 2);
  assert.equal(decoded.events[0].kind, 'reply');
  assert.equal(decoded.events[0].nickname, '成都张姐');
  assert.equal(decoded.events[0].content, '今天发货吗');
  assert.equal(decoded.events[1].kind, 'welcome');
  assert.equal(decoded.events[1].online, 520);

  const ack = bc.buildDouyinAckFrame(decoded.logId, decoded.internalExt);
  const ackFields = bc.decodeProtoFields(ack);
  assert.equal(ackFields[2][0], 99887766);
  assert.equal(ackFields[7][0].toString('utf8'), 'ack');
});

test('4. 浏览器伴侣脚本 v2.0 & Chrome MV3 扩展包生成 & barrageSignApiKey/biliCookie 加密', () => {
  const js = bc.renderCompanionScript({
    ingestUrl: 'https://live.example.com/api/barrage/ingest',
    collectorToken: 'tok_demo_123',
    taskId: 'task_001',
    brandName: '星火云播',
  });
  assert.ok(js.includes('==UserScript=='));
  assert.ok(js.includes('live.douyin.com'));
  assert.ok(js.includes('channels.weixin.qq.com'));
  assert.ok(js.includes('https://live.example.com/api/barrage/ingest'));
  assert.ok(js.includes('tok_demo_123'));
  assert.ok(js.includes('星火云播'));
  assert.ok(js.includes('🎯 选区'));
  assert.ok(js.includes('extractStructuredParts'));
  assert.doesNotThrow(() => new Function(js), '伴侣脚本必须语法合法');

  const files = bc.renderChromeExtensionFiles({
    ingestUrl: 'https://live.example.com/api/barrage/ingest',
    collectorToken: 'tok_demo_123',
    taskId: 'task_001',
    brandName: '星火云播',
  });
  assert.equal(files.length, 6);
  const mf = JSON.parse(files.find((f) => f.name === 'manifest.json').data);
  assert.equal(mf.manifest_version, 3);
  assert.equal(mf.background.service_worker, 'background.js');
  assert.doesNotThrow(() => new Function(files.find((f) => f.name === 'background.js').data));
  assert.doesNotThrow(() => new Function(files.find((f) => f.name === 'content.js').data));
  assert.doesNotThrow(() => new Function(files.find((f) => f.name === 'popup.js').data));

  const zipBuf = bc.buildChromeExtensionZip({
    ingestUrl: 'https://live.example.com/api/barrage/ingest',
    collectorToken: 'tok_demo_123',
    taskId: 'task_001',
  });
  assert.equal(zipBuf.readUInt32LE(0), 0x04034b50, 'ZIP 必须以 PK\\x03\\x04 开头');
  assert.ok(zipBuf.includes(Buffer.from('manifest.json', 'utf8')));
  assert.ok(zipBuf.includes(Buffer.from('background.js', 'utf8')));
  assert.equal(zipBuf.readUInt32LE(zipBuf.length - 22), 0x06054b50, 'ZIP 必须包含 EOCD 结尾');

  const box = sb.createSecretBox({ envKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', quiet: true });
  const codec = sb.makeCodec(box);
  const enc = codec.encode('settings', {
    barrageSignApiKey: 'secret-sign-key-999',
    barrageBiliCookie: 'SESSDATA=demo_cookie_123; buvid3=xyz',
  });
  assert.notEqual(enc.barrageSignApiKey, 'secret-sign-key-999');
  assert.notEqual(enc.barrageBiliCookie, 'SESSDATA=demo_cookie_123; buvid3=xyz');
  const dec = codec.decode('settings', enc);
  assert.equal(dec.barrageSignApiKey, 'secret-sign-key-999');
  assert.equal(dec.barrageBiliCookie, 'SESSDATA=demo_cookie_123; buvid3=xyz');
});

test('5. BarrageHub 事件去重、分类统计与会话生命周期', async () => {
  const routed = [];
  const hub = bc.createBarrageHub({
    onEvent: async (payload) => {
      routed.push(payload.event);
      return { ok: true };
    },
  });

  await hub.startCollector({
    tenantId: 't_demo',
    taskId: 'task_x',
    shareUrl: 'https://live.kuaishou.com/u/demo_host',
    mode: 'companion',
  });

  const ts = Date.now();
  const r1 = await hub.ingestEvents({
    tenantId: 't_demo',
    taskId: 'task_x',
    platform: 'kuaishou',
    events: [
      { kind: 'reply', nickname: '小王', content: '包邮吗', ts },
      { kind: 'reply', nickname: '小王', content: '包邮吗', ts }, // 重复，应丢弃
      { kind: 'welcome', nickname: '小美', online: 88, ts },
      { kind: 'gift', nickname: '老板', giftName: '玫瑰', giftCount: 5, ts },
    ],
  });
  assert.equal(r1.accepted, 3);
  assert.equal(r1.dedupDropped, 1);
  assert.equal(r1.online, 88);
  assert.equal(routed.length, 3);

  const info = hub.get('task_x');
  assert.equal(info.status, 'running');
  assert.equal(info.stats.reply, 1);
  assert.equal(info.stats.welcome, 1);
  assert.equal(info.stats.gift, 1);

  hub.stopCollector('task_x');
  assert.equal(hub.get('task_x').status, 'stopped');
});

test('6. BarrageHub WS 断线自动重连、Cookie 透传与手动停止取消重试', async () => {
  let attempts = 0;
  let seenCookie = '';
  const hub = bc.createBarrageHub({
    baseRetryMs: 30,
    maxReconnects: 3,
    connectBilibili: async ({ cookie, onStatus, onEvents }) => {
      attempts += 1;
      seenCookie = cookie || '';
      onStatus('running');
      if (attempts === 1) {
        setTimeout(() => onStatus('disconnected'), 10);
      } else {
        setTimeout(() => onEvents([{ kind: 'reply', nickname: '重连观众', content: '恢复了', ts: Date.now() }]), 10);
      }
      return { stop: () => {} };
    },
  });

  await hub.startCollector({
    tenantId: 't_demo',
    taskId: 'task_bili',
    shareUrl: 'https://live.bilibili.com/22625025',
    mode: 'native-ws',
    biliCookie: 'SESSDATA=abc; DedeUserID=888',
  });
  assert.equal(seenCookie, 'SESSDATA=abc; DedeUserID=888');

  // 等待第一次断线触发 reconnecting 并随后重连成功
  await new Promise((r) => setTimeout(r, 120));
  const st = hub.get('task_bili');
  assert.equal(attempts >= 2, true);
  assert.equal(st.status, 'running');
  assert.equal(st.reconnectCount, 0);
  assert.equal(st.stats.reply, 1);

  hub.stopCollector('task_bili');
  assert.equal(hub.get('task_bili').status, 'stopped');
});

test('7. 模式/链接校验：选错模式、坏链接、空链接当场报错，抖音自动无签名明示降级通道', async () => {
  const hub = bc.createBarrageHub({ onEvent: async () => ({ ok: true }) });

  // 坏链接：未知平台域名不再默认当抖音
  assert.equal(bc.parseShareUrl('https://example.com/live/123456').ok, false);
  // 无房间号
  assert.equal(bc.parseShareUrl('https://live.douyin.com/').ok, false);

  // 空链接
  await assert.rejects(
    hub.startCollector({ tenantId: 't', taskId: 'bad1', shareUrl: '', mode: 'auto' }),
    /空链接不能启动/);
  // 坏链接
  await assert.rejects(
    hub.startCollector({ tenantId: 't', taskId: 'bad2', shareUrl: 'https://example.com/live/123456', mode: 'auto' }),
    /不是支持的直播平台/);
  // 选错模式：抖音链接选 B站模式 / 快手链接选抖音模式 / B站链接选抖音模式
  await assert.rejects(
    hub.startCollector({ tenantId: 't', taskId: 'bad3', shareUrl: 'https://live.douyin.com/123456789', mode: 'native-ws' }),
    /B站贴链接采集.*抖音|改选/);
  await assert.rejects(
    hub.startCollector({ tenantId: 't', taskId: 'bad4', shareUrl: 'https://live.kuaishou.com/u/host1', mode: 'sign-wss' }),
    /抖音填链接采集.*改选/);
  await assert.rejects(
    hub.startCollector({ tenantId: 't', taskId: 'bad5', shareUrl: 'https://live.bilibili.com/21452505', mode: 'sign-wss' }),
    /改选/);
  // 无效模式
  await assert.rejects(
    hub.startCollector({ tenantId: 't', taskId: 'bad6', shareUrl: 'https://live.douyin.com/123456789', mode: 'whatever' }),
    /采集模式无效/);

  // 抖音自动 + 无签名配置：不静默降级，notice 明说等待 APP 壳内直连/电脑伴侣
  const sess = await hub.startCollector({
    tenantId: 't', taskId: 'dy_auto', shareUrl: 'https://live.douyin.com/123456789', mode: 'auto',
  });
  assert.equal(sess.platform, 'douyin');
  assert.equal(sess.mode, 'companion');
  assert.equal(sess.status, 'waiting');
  assert.match(sess.notice, /未配置签名服务/);
  assert.match(sess.notice, /已采条数大于 0 才算接通/);
  hub.stopCollector('dy_auto');
});
