'use strict';
/** 抖音弹幕帧解码：手造 protobuf 帧验证 PushFrame->Response->Message->事件 全链路 */
const { test } = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const B = require('../lib/douyin-bullet');

function varint(v) { let x = BigInt(v); const out = []; do { let b = Number(x & 0x7fn); x >>= 7n; if (x > 0n) b |= 0x80; out.push(b); } while (x > 0n); return Buffer.from(out); }
function field(n, wire, payload) { return Buffer.concat([varint((BigInt(n) << 3n) | BigInt(wire)), payload]); }
function strF(n, s) { const b = Buffer.from(s, 'utf8'); return field(n, 2, Buffer.concat([varint(b.length), b])); }
function bytesF(n, b) { return field(n, 2, Buffer.concat([varint(b.length), b])); }
function intF(n, v) { return field(n, 0, varint(v)); }

function userMsg(nickname) { return strF(3, nickname); }
function chatMsg(nickname, content) { return Buffer.concat([bytesF(2, userMsg(nickname)), strF(3, content)]); }
function memberMsg(nickname, count) { return Buffer.concat([bytesF(2, userMsg(nickname)), intF(3, count)]); }
function likeMsg(nickname, count, total) { return Buffer.concat([intF(2, count), intF(3, total), bytesF(5, userMsg(nickname))]); }
function giftMsg(nickname, giftName, diamond, count) {
  const gift = Buffer.concat([intF(6, diamond), strF(8, giftName)]);
  return Buffer.concat([bytesF(7, userMsg(nickname)), bytesF(15, gift), intF(29, count)]);
}
function wrapMessage(method, payload) { return Buffer.concat([strF(1, method), bytesF(2, payload)]); }
function makeFrame(messages, needAck) {
  const respParts = messages.map((m) => bytesF(1, m));
  respParts.push(strF(5, 'internal-ext-xyz'));
  if (needAck) respParts.push(intF(9, 1));
  const resp = Buffer.concat(respParts);
  const frame = Buffer.concat([
    intF(1, 7), intF(2, 123456),
    strF(6, 'gzip'), strF(7, 'msg'),
    bytesF(8, zlib.gzipSync(resp)),
  ]);
  return frame;
}

test('chat/member/like/gift 四类事件解码', () => {
  const frame = makeFrame([
    wrapMessage('WebcastChatMessage', chatMsg('小明', '这个多少钱？')),
    wrapMessage('WebcastMemberMessage', memberMsg('小红', 128)),
    wrapMessage('WebcastLikeMessage', likeMsg('阿强', 3, 999)),
    wrapMessage('WebcastGiftMessage', giftMsg('榜一大哥', '嘉年华', 3000, 2)),
    wrapMessage('WebcastSomethingUnknown', chatMsg('x', 'y')),
  ], true);
  const { events, ack } = B.decodeFrame(frame);
  assert.equal(events.length, 4);
  assert.deepEqual(events[0], { type: 'chat', nickname: '小明', content: '这个多少钱？' });
  assert.deepEqual(events[1], { type: 'member', nickname: '小红', memberCount: 128 });
  assert.deepEqual(events[2], { type: 'like', nickname: '阿强', count: 3, total: 999 });
  assert.deepEqual(events[3], { type: 'gift', nickname: '榜一大哥', giftName: '嘉年华', diamondCount: 3000, count: 2 });
  assert.ok(ack && ack.internalExt === 'internal-ext-xyz' && ack.logId === 123456);
});

test('非 msg 帧（心跳）不产生事件', () => {
  const frame = Buffer.concat([intF(1, 1), strF(7, 'hb')]);
  const { events, payloadType } = B.decodeFrame(frame);
  assert.equal(payloadType, 'hb');
  assert.equal(events.length, 0);
});

test('web_rid 解析', () => {
  assert.equal(B.parseWebRid('https://live.douyin.com/123456789'), '123456789');
  assert.equal(B.parseWebRid('123456789'), '123456789');
  assert.equal(B.parseWebRid('https://example.com/x'), '');
});

test('心跳/ack 帧编码可被通用解码读回', () => {
  const hb = B.encodePushFrame({ seqId: 42, payloadType: 'hb' });
  const f = B.decodeFields(hb);
  assert.equal(Number(f.get(1)[0]), 42);
  assert.equal(f.get(7)[0].toString(), 'hb');
});
