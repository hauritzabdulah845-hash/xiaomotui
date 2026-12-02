'use strict';
/**
 * 抖音直播弹幕采集（私有 WSS 协议，与小魔推/帮卖同路数）
 * ─────────────────────────────────────────────────────────────
 * 链路：抓直播间页拿 room_id 等参数 → 签名 → 连 wss://webcast100-ws-web-lq.douyin.com
 *      → PushFrame(gzip) → Response → Message[] → 按 method 解 Chat/Member/Social/Like/Gift
 *
 * ⚠️ 风险说明（必须让客户知情）：这是抖音私有协议，不是开放平台官方接口。
 * 平台改协议/改签名会失效；账号存在被风控/封禁风险。默认关闭，任务里手动开启才采集，
 * 且只采集自己绑定的直播间、只读不发（本模块没有任何发送弹幕的能力）。
 *
 * 签名是这条链路最脆弱的一环，三种来源按优先级：
 *   1. signServiceUrl：外部签名服务（POST {roomId,userUniqueId} → {signature}），小魔推同款做法
 *   2. signJsPath：本地 sign.js（抖音网页端签名脚本），用 vm 执行 get_sign(md5)
 *   3. 都没有：不带 signature 直连（大概率被拒，留作兜底尝试）
 *
 * 零第三方依赖：protobuf 手写解码（只解需要的字段），gzip 用 zlib，WS 用 Node 全局 WebSocket。
 */
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const vm = require('vm');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const WSS_HOST = 'wss://webcast100-ws-web-lq.douyin.com/webcast/im/push/v2/';

/* ---------------- protobuf 极简编解码 ---------------- */

function readVarint(buf, pos) {
  let result = 0n, shift = 0n;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7n;
    if (shift > 70n) break;
  }
  return [result, pos];
}

/** 通用解码：fieldNo -> [values]，varint 为 BigInt，length-delimited 为 Buffer */
function decodeFields(buf) {
  const fields = new Map();
  let pos = 0;
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  while (pos < b.length) {
    const [tag, p1] = readVarint(b, pos); pos = p1;
    const fieldNo = Number(tag >> 3n);
    const wire = Number(tag & 7n);
    let val;
    if (wire === 0) { const [v, p2] = readVarint(b, pos); pos = p2; val = v; }
    else if (wire === 2) {
      const [len, p2] = readVarint(b, pos); pos = p2;
      const n = Number(len);
      val = b.subarray(pos, pos + n); pos += n;
    } else if (wire === 5) { val = b.subarray(pos, pos + 4); pos += 4; }
    else if (wire === 1) { val = b.subarray(pos, pos + 8); pos += 8; }
    else break;
    if (!fields.has(fieldNo)) fields.set(fieldNo, []);
    fields.get(fieldNo).push(val);
  }
  return fields;
}

function getStr(fields, n) {
  const v = fields.get(n);
  return v && v.length && Buffer.isBuffer(v[0]) ? v[0].toString('utf8') : '';
}
function getInt(fields, n) {
  const v = fields.get(n);
  return v && v.length ? Number(v[0]) : 0;
}
function getMsg(fields, n) {
  const v = fields.get(n);
  return v && v.length && Buffer.isBuffer(v[0]) ? decodeFields(v[0]) : new Map();
}
function getAll(fields, n) { return fields.get(n) || []; }

function encodeVarint(v) {
  let x = BigInt(v);
  const out = [];
  do { let byte = Number(x & 0x7fn); x >>= 7n; if (x > 0n) byte |= 0x80; out.push(byte); } while (x > 0n);
  return Buffer.from(out);
}
function encodeField(n, wire, payload) {
  return Buffer.concat([encodeVarint((BigInt(n) << 3n) | BigInt(wire)), payload]);
}
function encodeStringField(n, s) {
  const b = Buffer.from(String(s), 'utf8');
  return encodeField(n, 2, Buffer.concat([encodeVarint(b.length), b]));
}
function encodeBytesField(n, b) {
  return encodeField(n, 2, Buffer.concat([encodeVarint(b.length), b]));
}
function encodeVarintField(n, v) { return encodeField(n, 0, encodeVarint(v)); }

/** PushFrame 编码（心跳 hb / 应答 ack 用） */
function encodePushFrame(o) {
  const parts = [];
  if (o.seqId != null) parts.push(encodeVarintField(1, o.seqId));
  if (o.logId != null) parts.push(encodeVarintField(2, o.logId));
  if (o.payloadType) parts.push(encodeStringField(7, o.payloadType));
  if (o.payload) parts.push(encodeBytesField(8, Buffer.isBuffer(o.payload) ? o.payload : Buffer.from(String(o.payload), 'utf8')));
  return Buffer.concat(parts);
}

/* ---------------- 消息解码：PushFrame -> 标准化事件 ---------------- */

function userNick(userFields) { return getStr(userFields, 3); }

/** 单条 Message -> 事件对象（不认识的 method 返回 null） */
function decodeMessage(method, payload) {
  const f = decodeFields(payload);
  switch (method) {
    case 'WebcastChatMessage':
      return { type: 'chat', nickname: userNick(getMsg(f, 2)), content: getStr(f, 3) };
    case 'WebcastMemberMessage':
      return { type: 'member', nickname: userNick(getMsg(f, 2)), memberCount: getInt(f, 3) };
    case 'WebcastSocialMessage':
      // action: 1=关注；shareType>0 多为分享
      return { type: 'social', nickname: userNick(getMsg(f, 2)), action: getInt(f, 4), shareType: getInt(f, 3) };
    case 'WebcastLikeMessage':
      return { type: 'like', nickname: userNick(getMsg(f, 5)), count: getInt(f, 2), total: getInt(f, 3) };
    case 'WebcastGiftMessage': {
      const gift = getMsg(f, 15);
      return {
        type: 'gift', nickname: userNick(getMsg(f, 7)),
        giftName: getStr(gift, 8) || getStr(gift, 2), diamondCount: getInt(gift, 6),
        count: getInt(f, 29) || getInt(f, 5) || 1,
      };
    }
    case 'WebcastRoomUserSeqMessage':
      return {
        type: 'roomstats', total: getInt(f, 3), popularity: getInt(f, 6),
        totalUser: getInt(f, 7), onlineStr: getStr(f, 8) || getStr(f, 9),
      };
    case 'WebcastControlMessage':
      return { type: 'control', status: getInt(f, 2) };
    default:
      return null;
  }
}

/**
 * 一个 WS 二进制帧 -> { events:[], ack?: {logId, internalExt} }
 * 帧结构：PushFrame{ payloadType:'msg', payloadEncoding:'gzip', payload: gzip(Response) }
 */
function decodeFrame(buf) {
  const frame = decodeFields(buf);
  const payloadType = getStr(frame, 7);
  if (payloadType !== 'msg') return { events: [], payloadType };
  let payload = getAll(frame, 8)[0];
  if (!payload || !payload.length) return { events: [], payloadType };
  if (getStr(frame, 6) === 'gzip') {
    try { payload = zlib.gunzipSync(payload); } catch (e) { return { events: [], payloadType, error: 'gunzip: ' + e.message }; }
  }
  const resp = decodeFields(payload);
  const events = [];
  for (const rawMsg of getAll(resp, 1)) {
    const m = decodeFields(rawMsg);
    const method = getStr(m, 1);
    const body = getAll(m, 2)[0];
    if (!method || !body) continue;
    try {
      const ev = decodeMessage(method, body);
      if (ev) events.push(ev);
    } catch (e) { /* 单条坏消息不拖垮整帧 */ }
  }
  const out = { events, payloadType };
  if (getInt(resp, 9)) out.ack = { logId: getInt(frame, 2), internalExt: getStr(resp, 5) };
  return out;
}

/* ---------------- 直播间信息抓取 ---------------- */

/** 从直播间地址提取 web_rid（https://live.douyin.com/123456 或纯数字） */
function parseWebRid(input) {
  const s = String(input || '').trim();
  const m = s.match(/live\.douyin\.com\/(\d{6,})/) || s.match(/^(\d{6,})$/);
  return m ? m[1] : '';
}

async function fetchText(url, headers) {
  const r = await fetch(url, { headers: Object.assign({ 'User-Agent': UA }, headers || {}), redirect: 'follow', signal: AbortSignal.timeout(30000) });
  return { status: r.status, text: await r.text(), headers: r.headers };
}

/** 拿 ttwid（WSS 连接的 cookie 凭证） */
async function fetchTtwid() {
  try {
    const r = await fetch('https://live.douyin.com/', { headers: { 'User-Agent': UA }, redirect: 'manual' });
    const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    for (const c of cookies) {
      const m = String(c).match(/ttwid=([^;]+)/);
      if (m) return m[1];
    }
  } catch (e) { /* 拿不到就空，连接时可能被拒 */ }
  return '';
}

/**
 * 抓直播间页，解析内部 room_id 与 WSS 连接参数。
 * 现代抖音页面是 JS 应用壳，room 数据多由 /webcast/room/web/enter/ 接口下发（需 a_bogus 签名），
 * SSR 里不一定有。这里多路尝试：页面内嵌 JSON 多种转义形态 → enter 接口裸调（无签名多半被拒，留作尝试）。
 * 都拿不到时抛错，提示改用浏览器内核或手动填内部 room_id。
 */
async function fetchRoomInfo(webRid, cookie) {
  const { status, text } = await fetchText('https://live.douyin.com/' + webRid, cookie ? { Cookie: cookie } : {});
  if (status !== 200) throw new Error('直播间页 HTTP ' + status);
  const pick = (re) => { const m = text.match(re); return m ? m[1] : ''; };
  let roomId = pick(/"roomId"\s*:\s*"(\d{10,})"/) || pick(/"room_id"\s*:\s*"?(\d{10,})"?/)
    || pick(/roomId\\?":\\?"(\d{10,})/) || pick(/room_id\\?":\\?"(\d{10,})/)
    || pick(/"id_str"\s*:\s*"(\d{10,})"/);
  let internalExt = pick(/"internal_ext"\s*:\s*"([^"]+)"/) || pick(/internal_ext=([^&"\\]+)/);
  let cursor = pick(/"cursor"\s*:\s*"([^"]+)"/);
  let title = pick(/"title"\s*:\s*"([^"]{1,80})"/);
  if (!roomId) {
    // enter 接口兜底（无 a_bogus 时多半返回风控错误，拿到什么算什么）
    try {
      const q = new URLSearchParams({
        aid: '6383', app_name: 'douyin_web', live_id: '1', device_platform: 'web', language: 'zh-CN',
        enter_from: 'web_live', cookie_enabled: 'true', screen_width: '1920', screen_height: '1080',
        browser_language: 'zh-CN', browser_platform: 'Win32', browser_name: 'Mozilla',
        browser_version: UA, web_rid: String(webRid), is_need_double_stream: 'false',
      });
      const r = await fetchText('https://live.douyin.com/webcast/room/web/enter/?' + q.toString(), cookie ? { Cookie: cookie } : {});
      const j = JSON.parse(r.text);
      const room = j && j.data && j.data.data && j.data.data[0];
      if (room && (room.id_str || room.id)) {
        roomId = String(room.id_str || room.id);
        title = room.title || title;
        internalExt = (j.data && j.data.internal_ext) || internalExt;
        cursor = (j.data && j.data.cursor) || cursor;
      }
    } catch (e) { /* 兜底失败就走抛错 */ }
  }
  if (!roomId) throw new Error('未解析到 room_id（页面需签名接口下发；请改用浏览器内核，或在任务里手动填内部 room_id）');
  return { roomId, webRid, internalExt, cursor, title, status: pick(/"status"\s*:\s*(\d+)/) };
}

/* ---------------- 签名 ---------------- */

const SIGN_PARAMS = 'live_id,aid,version_code,webcast_sdk_version,room_id,sub_room_id,sub_channel_id,did_rule,user_unique_id,device_platform,device_type,ac,identity'.split(',');

function signMd5(roomId, userUniqueId) {
  const vals = {
    live_id: '1', aid: '6383', version_code: '180800', webcast_sdk_version: '1.0.14',
    room_id: String(roomId), sub_room_id: '', sub_channel_id: '', did_rule: '3',
    user_unique_id: String(userUniqueId), device_platform: 'web', device_type: '', ac: '', identity: 'audience',
  };
  const s = SIGN_PARAMS.map((k) => k + '=' + (vals[k] || '')).join(',');
  return crypto.createHash('md5').update(s).digest('hex');
}

/**
 * 取 WSS signature。opts: { signServiceUrl, signJsPath, fetchImpl }
 * 返回 '' 表示没签出来（连接大概率被拒，但仍尝试，错误会如实上报）。
 */
async function getSignature(roomId, userUniqueId, opts) {
  const o = opts || {};
  if (o.signServiceUrl) {
    try {
      const r = await fetch(o.signServiceUrl, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId: String(roomId), userUniqueId: String(userUniqueId), md5: signMd5(roomId, userUniqueId) }),
      });
      const j = await r.json().catch(() => ({}));
      if (j && (j.signature || j.sign)) return String(j.signature || j.sign);
    } catch (e) { /* 落到下一种 */ }
  }
  if (o.signJsPath && fs.existsSync(o.signJsPath)) {
    try {
      const code = fs.readFileSync(o.signJsPath, 'utf8');
      const ctx = vm.createContext({ console: { log() {} } });
      vm.runInContext(code, ctx, { timeout: 3000 });
      if (typeof ctx.get_sign === 'function') return String(ctx.get_sign(signMd5(roomId, userUniqueId)) || '');
    } catch (e) { /* 落到无签名 */ }
  }
  return '';
}

/* ---------------- WSS 连接（轻量内核） ---------------- */

function buildWssUrl(info, userUniqueId, signature) {
  const q = new URLSearchParams({
    app_name: 'douyin_web', version_code: '180800', webcast_sdk_version: '1.0.14',
    update_version_code: '1.0.14', compress: 'gzip', device_platform: 'web',
    cookie_enabled: 'true', screen_width: '1920', screen_height: '1080',
    browser_language: 'zh-CN', browser_platform: 'Win32', browser_name: 'Mozilla',
    browser_version: UA, browser_online: 'true', tz_name: 'Asia/Shanghai',
    identity: 'audience', live_id: '1', did_rule: '3', endpoint: 'live_pc',
    support_wrds: '1', user_unique_id: String(userUniqueId), im_path: '/webcast/im/fetch/',
    room_id: String(info.roomId), sub_room_id: '', sub_channel_id: '',
    cursor: info.cursor || '', internal_ext: info.internalExt || '',
    host: 'https://live.douyin.com', aid: '6383',
  });
  if (signature) q.set('signature', signature);
  return WSS_HOST + '?' + q.toString();
}

/**
 * 启动一个直播间弹幕采集器（轻量内核）。
 * @param {object} opts { webRid|roomUrl, signServiceUrl, signJsPath, onEvent(ev), onStatus(s), reconnect }
 * @returns {{ stop():void, stats:object }}
 */
function startCollector(opts) {
  const o = opts || {};
  const onEvent = typeof o.onEvent === 'function' ? o.onEvent : () => {};
  const onStatus = typeof o.onStatus === 'function' ? o.onStatus : () => {};
  const stats = { frames: 0, events: 0, reconnects: 0, lastError: '', connectedAt: 0 };
  let stopped = false;
  let ws = null;
  let hbTimer = null;
  let retryTimer = null;
  let seq = 0;

  async function connect() {
    if (stopped) return;
    try {
      onStatus({ state: 'connecting' });
      const ttwid = await fetchTtwid();
      const cookie = ttwid ? 'ttwid=' + ttwid : '';
      const info = await fetchRoomInfo(o.webRid, cookie);
      const userUniqueId = String(7300000000000000000n + BigInt(Math.floor(Math.random() * 1e9)));
      const signature = await getSignature(info.roomId, userUniqueId, o);
      if (!signature) stats.lastError = '未取得 signature（未配签名服务/sign.js），连接可能被拒';
      const url = buildWssUrl(info, userUniqueId, signature);
      ws = new WebSocket(url, { headers: { 'User-Agent': UA, Cookie: cookie, Origin: 'https://live.douyin.com' } });
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => {
        stats.connectedAt = Date.now();
        onStatus({ state: 'live', roomId: info.roomId, title: info.title });
        hbTimer = setInterval(() => {
          try { ws.send(encodePushFrame({ seqId: ++seq, payloadType: 'hb' })); } catch (e) {}
        }, 10000);
      };
      ws.onmessage = (ev) => {
        stats.frames++;
        try {
          const buf = Buffer.from(ev.data);
          const { events, ack } = decodeFrame(buf);
          if (ack) {
            try { ws.send(encodePushFrame({ seqId: ++seq, logId: ack.logId, payloadType: 'ack', payload: ack.internalExt })); } catch (e) {}
          }
          for (const e of events) { stats.events++; onEvent(e); }
        } catch (e) { stats.lastError = 'decode: ' + e.message; }
      };
      ws.onerror = (e) => { stats.lastError = 'ws error: ' + (e && e.message || 'unknown'); };
      ws.onclose = (e) => {
        if (hbTimer) { clearInterval(hbTimer); hbTimer = null; }
        onStatus({ state: 'closed', code: e && e.code, reason: e && e.reason });
        if (!stopped && o.reconnect !== false) {
          stats.reconnects++;
          retryTimer = setTimeout(connect, Math.min(30000, 3000 * stats.reconnects));
        }
      };
    } catch (e) {
      stats.lastError = e.message;
      onStatus({ state: 'error', error: e.message });
      if (!stopped && o.reconnect !== false) {
        stats.reconnects++;
        retryTimer = setTimeout(connect, Math.min(30000, 3000 * stats.reconnects));
      }
    }
  }

  connect();
  return {
    stats,
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (hbTimer) clearInterval(hbTimer);
      try { if (ws) ws.close(); } catch (e) {}
    },
  };
}

module.exports = {
  parseWebRid, fetchRoomInfo, fetchTtwid, getSignature, signMd5, buildWssUrl,
  decodeFrame, decodeMessage, decodeFields, encodePushFrame, startCollector, UA,
};
