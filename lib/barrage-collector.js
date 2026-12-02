'use strict';
/**
 * 智讯云播 · 多平台实时弹幕直连采集引擎（Batch 3，零第三方依赖）
 * ─────────────────────────────────────────────────────────────
 * 能力矩阵（对齐 13 大直播平台）：
 *   1. shareUrl / roomId 解析：支持抖音、快手、B站、视频号、淘宝、拼多多、京东、小红书、美团；
 *      含安全短链跳转解析（SSRF 拦截内网 IP，最多 3 跳）。
 *   2. B站原生二进制 WebSocket 客户端：手写 16 字节帧头 + zlib/brotli 解压 + 30s 心跳，直连公开弹幕流。
 *   3. 抖音 WSS 签名网关适配 + 纯 JS Protobuf 帧解析器（PushFrame/Response/Chat/Member/Like/Follow/Gift）。
 *   4. 13 平台「浏览器弹幕伴侣」脚本生成（Tampermonkey / 控制台一键粘贴，DOM 监听批量上报 /api/barrage/ingest）。
 *   5. BarrageHub 会话管理 + 事件幂等去重 + 实时房间统计。
 */

const crypto = require('crypto');
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const zlib = require('zlib');
const { URL } = require('url');

const caps = require('./platform-caps');

const COLLECTOR_CATALOG = [
  { id: 'douyin', name: '抖音普通直播', mode: 'sign-wss / companion', domains: ['live.douyin.com', 'v.douyin.com', 'iesdouyin.com'] },
  { id: 'douyin_ecommerce', name: '抖音电商 / 百应', mode: 'sign-wss / companion', domains: ['buyin.jinritemai.com', 'fxg.jinritemai.com'] },
  { id: 'douyin_group', name: '抖音团购', mode: 'sign-wss / companion', domains: ['life.douyin.com'] },
  { id: 'bilibili', name: 'B站直播', mode: 'native-ws / companion', domains: ['live.bilibili.com', 'b23.tv'] },
  { id: 'kuaishou', name: '快手普通直播', mode: 'companion', domains: ['live.kuaishou.com', 'v.kuaishou.com'] },
  { id: 'kuaishou_shop', name: '快手小店', mode: 'companion', domains: ['s.kwaixiaodian.com'] },
  { id: 'kuaishou_group', name: '快手团购', mode: 'companion', domains: ['kuaishou.com'] },
  { id: 'wechat_channels', name: '视频号', mode: 'companion', domains: ['channels.weixin.qq.com', 'finder.video.qq.com'] },
  { id: 'taobao', name: '淘宝直播', mode: 'companion', domains: ['liveplatform.taobao.com', 'tbzb.taobao.com', 'live.taobao.com', 'tb.cn'] },
  { id: 'pinduoduo', name: '拼多多达人', mode: 'companion', domains: ['live.pinduoduo.com', 'yangkeduo.com'] },
  { id: 'pinduoduo_merchant', name: '拼多多商家', mode: 'companion', domains: ['mms.pinduoduo.com'] },
  { id: 'jd', name: '京东直播', mode: 'companion', domains: ['jdlive.jd.com', 'live.jd.com', '3.cn'] },
  { id: 'xiaohongshu', name: '小红书', mode: 'companion', domains: ['xiaohongshu.com', 'ark.xiaohongshu.com', 'xhslink.com'] },
];

function catalogSummary() {
  return COLLECTOR_CATALOG.map((c) => Object.assign({}, c, { caps: caps.capsOf(c.id) }));
}

/* ================================================================== */
/* 1. 手机分享链接与房间号解析 + SSRF 安全短链还原                       */
/* ================================================================== */

function extractFirstUrl(raw) {
  const m = String(raw || '').match(/https?:\/\/[^\s"'<>，。；！？、]+/i);
  return m ? m[0].replace(/[),.!?]+$/, '') : '';
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (net.isIP(h)) {
    if (h === '::1' || h.startsWith('fe80:') || h.startsWith('fc') || h.startsWith('fd')) return true;
    const parts = h.split('.').map(Number);
    if (parts.length === 4) {
      if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
      if (parts[0] === 169 && parts[1] === 254) return true;
      if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
      if (parts[0] === 192 && parts[1] === 168) return true;
    }
  }
  return false;
}

function parseShareUrl(rawInput, fallbackPlatform) {
  const raw = String(rawInput || '').trim();
  const urlStr = extractFirstUrl(raw);
  const fb = caps.resolvePlatform(fallbackPlatform) || '';

  if (!urlStr) {
    // 裸房间号：如 "douyin:123456" 或纯数字
    const colon = /^([a-zA-Z0-9_\u4e00-\u9fa5]+)\s*[:：#]\s*([a-zA-Z0-9_-]{3,40})$/.exec(raw);
    if (colon) {
      const pid = caps.resolvePlatform(colon[1]) || fb || 'douyin';
      return {
        ok: true, platform: pid, platformName: caps.platformName(pid) || pid,
        roomId: colon[2], shortLink: false, cleanUrl: '',
        recommendedMode: pid === 'bilibili' ? 'native-ws' : (pid.startsWith('douyin') ? 'sign-wss' : 'companion'),
      };
    }
    if (/^[a-zA-Z0-9_-]{4,32}$/.test(raw)) {
      const pid = fb || 'douyin';
      return {
        ok: true, platform: pid, platformName: caps.platformName(pid) || pid,
        roomId: raw, shortLink: false, cleanUrl: '',
        recommendedMode: pid === 'bilibili' ? 'native-ws' : (pid.startsWith('douyin') ? 'sign-wss' : 'companion'),
      };
    }
    return { ok: false, error: '未识别到有效直播间链接或房间号' };
  }

  let u;
  try { u = new URL(urlStr); } catch (e) { return { ok: false, error: '链接格式无效' }; }
  const host = u.hostname.toLowerCase();
  const pathname = u.pathname || '';
  let platform = fb || '';
  let roomId = '';
  let shortLink = false;

  if (/v\.douyin\.com$/.test(host)) {
    platform = 'douyin'; shortLink = true; roomId = pathname.replace(/^\/+|\/+$/g, '').split('/')[0] || '';
  } else if (/douyin\.com$|iesdouyin\.com$/.test(host)) {
    platform = host.includes('life.') ? 'douyin_group' : 'douyin';
    const m = pathname.match(/\/(?:live\/|share\/live\/)?([0-9]{5,24})/) || u.searchParams.get('web_rid') || u.searchParams.get('room_id');
    roomId = Array.isArray(m) ? m[1] : (m || pathname.split('/').filter(Boolean).pop() || '');
  } else if (/jinritemai\.com$/.test(host)) {
    platform = 'douyin_ecommerce';
    roomId = u.searchParams.get('room_id') || pathname.split('/').filter(Boolean).pop() || 'buyin';
  } else if (/b23\.tv$/.test(host)) {
    platform = 'bilibili'; shortLink = true; roomId = pathname.replace(/^\/+|\/+$/g, '').split('/')[0] || '';
  } else if (/live\.bilibili\.com$/.test(host)) {
    platform = 'bilibili';
    const m = pathname.match(/\/([0-9]{1,15})/);
    roomId = m ? m[1] : (u.searchParams.get('room_id') || '');
  } else if (/v\.kuaishou\.com$/.test(host)) {
    platform = 'kuaishou'; shortLink = true; roomId = pathname.replace(/^\/+|\/+$/g, '').split('/')[0] || '';
  } else if (/kuaishou\.com$|kwaixiaodian\.com$/.test(host)) {
    platform = host.includes('kwaixiaodian') ? 'kuaishou_shop' : 'kuaishou';
    const m = pathname.match(/\/u\/([^/]+)/) || pathname.match(/\/live\/([^/]+)/);
    roomId = m ? m[1] : (u.searchParams.get('principalId') || pathname.split('/').filter(Boolean).pop() || '');
  } else if (/weixin\.qq\.com$|video\.qq\.com$/.test(host)) {
    platform = 'wechat_channels';
    roomId = u.searchParams.get('objectId') || u.searchParams.get('liveId') || pathname.split('/').filter(Boolean).pop() || 'channels';
  } else if (/tb\.cn$|taobao\.com$/.test(host)) {
    platform = 'taobao'; shortLink = host === 'tb.cn';
    roomId = u.searchParams.get('liveId') || u.searchParams.get('id') || pathname.split('/').filter(Boolean).pop() || 'taobao';
  } else if (/pinduoduo\.com$|yangkeduo\.com$/.test(host)) {
    platform = host.startsWith('mms.') ? 'pinduoduo_merchant' : 'pinduoduo';
    roomId = u.searchParams.get('showId') || u.searchParams.get('room_id') || pathname.split('/').filter(Boolean).pop() || 'pdd';
  } else if (/jd\.com$|3\.cn$/.test(host)) {
    platform = 'jd'; shortLink = host === '3.cn';
    roomId = u.searchParams.get('id') || pathname.split('/').filter(Boolean).pop() || 'jd';
  } else if (/xiaohongshu\.com$|xhslink\.com$/.test(host)) {
    platform = 'xiaohongshu'; shortLink = host.includes('xhslink.com');
    roomId = u.searchParams.get('room_id') || pathname.split('/').filter(Boolean).pop() || 'xhs';
  } else if (/meituan\.com$|dpurl\.cn$/.test(host)) {
    platform = 'douyin_group'; // 兜底映射；保留域名信息
    shortLink = host.includes('dpurl.cn');
    roomId = u.searchParams.get('liveId') || pathname.split('/').filter(Boolean).pop() || 'meituan';
  }

  if (!platform) platform = fb || 'douyin';
  const recommendedMode = platform === 'bilibili' ? 'native-ws' : (platform.startsWith('douyin') ? 'sign-wss' : 'companion');
  return {
    ok: true,
    platform,
    platformName: caps.platformName(platform) || platform,
    roomId: String(roomId || '').slice(0, 80),
    shortLink,
    cleanUrl: u.toString(),
    recommendedMode,
    caps: caps.capsOf(platform),
  };
}

async function resolveShareUrl(rawInput, fallbackPlatform, maxHops = 3) {
  const parsed = parseShareUrl(rawInput, fallbackPlatform);
  if (!parsed.ok || !parsed.shortLink || !parsed.cleanUrl) return parsed;
  let current = parsed.cleanUrl;
  for (let i = 0; i < maxHops; i++) {
    let u;
    try { u = new URL(current); } catch (e) { break; }
    if (isPrivateOrLoopbackHost(u.hostname)) break;
    try {
      const res = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: AbortSignal.timeout(4500),
        headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15' },
      });
      const loc = res.headers.get('location');
      if (!loc) break;
      current = new URL(loc, current).toString();
    } catch (e) {
      break;
    }
  }
  const finalParsed = parseShareUrl(current, parsed.platform);
  finalParsed.resolvedFrom = parsed.cleanUrl;
  return finalParsed;
}

/* ================================================================== */
/* 2. B站直播（Bilibili）二进制包编解码 & 原生 WebSocket 客户端         */
/* ================================================================== */

function encodeBiliPacket(op, body, protoVer = 1) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body || {}), 'utf8');
  const header = Buffer.allocUnsafe(16);
  header.writeUInt32BE(16 + payload.length, 0);
  header.writeUInt16BE(16, 4);
  header.writeUInt16BE(protoVer, 6);
  header.writeUInt32BE(op, 8);
  header.writeUInt32BE(1, 12);
  return Buffer.concat([header, payload]);
}

function decodeBiliPackets(buf, depth = 0) {
  const packets = [];
  if (!Buffer.isBuffer(buf) || depth > 4) return packets;
  let offset = 0;
  while (offset + 16 <= buf.length) {
    const packetLen = buf.readUInt32BE(offset);
    const headerLen = buf.readUInt16BE(offset + 4);
    const protoVer = buf.readUInt16BE(offset + 6);
    const op = buf.readUInt32BE(offset + 8);
    if (packetLen < 16 || headerLen < 16 || offset + packetLen > buf.length) break;
    const body = buf.subarray(offset + headerLen, offset + packetLen);
    offset += packetLen;

    if (op === 3 && body.length >= 4) {
      packets.push({ op, protoVer, popularity: body.readUInt32BE(0) });
      continue;
    }
    if (op === 5) {
      if (protoVer === 2) {
        try {
          const inflated = zlib.inflateSync(body);
          packets.push(...decodeBiliPackets(inflated, depth + 1));
        } catch (e) { /* ignore corrupt frame */ }
        continue;
      }
      if (protoVer === 3 && typeof zlib.brotliDecompressSync === 'function') {
        try {
          const inflated = zlib.brotliDecompressSync(body);
          packets.push(...decodeBiliPackets(inflated, depth + 1));
        } catch (e) { /* ignore corrupt frame */ }
        continue;
      }
      try {
        const json = JSON.parse(body.toString('utf8'));
        packets.push({ op, protoVer, json });
      } catch (e) { /* ignore non-json */ }
      continue;
    }
    packets.push({ op, protoVer, body });
  }
  return packets;
}

function parseBiliCmd(json) {
  if (!json || typeof json !== 'object') return null;
  const cmd = String(json.cmd || '').split(':')[0];
  if (cmd === 'DANMU_MSG' && Array.isArray(json.info)) {
    const text = String(json.info[1] || '').trim();
    const userArr = Array.isArray(json.info[2]) ? json.info[2] : [];
    const nickname = String(userArr[1] || 'B站观众');
    if (!text) return null;
    return { kind: 'reply', nickname, content: text, uid: String(userArr[0] || '') };
  }
  if (cmd === 'INTERACT_WORD' && json.data) {
    const msgType = Number(json.data.msg_type) || 1;
    return {
      kind: msgType === 2 ? 'follow' : 'welcome',
      nickname: String(json.data.uname || '观众'),
      content: msgType === 2 ? '关注了直播间' : '进入直播间',
      uid: String(json.data.uid || ''),
    };
  }
  if (cmd === 'SEND_GIFT' && json.data) {
    return {
      kind: 'gift',
      nickname: String(json.data.uname || '老板'),
      giftName: String(json.data.giftName || '礼物'),
      giftCount: Math.max(1, Number(json.data.num) || 1),
      content: `送出 ${json.data.giftName || '礼物'} x${json.data.num || 1}`,
    };
  }
  if (cmd === 'SUPER_CHAT_MESSAGE' && json.data) {
    const u = json.data.user_info || {};
    return {
      kind: 'reply',
      nickname: String(u.uname || '醒目留言观众'),
      content: String(json.data.message || ''),
      superChatYuan: Number(json.data.price) || 0,
    };
  }
  if ((cmd === 'ONLINE_RANK_COUNT' || cmd === 'WATCHED_CHANGE') && json.data) {
    return {
      kind: 'stats',
      online: Number(json.data.count || json.data.num) || 0,
    };
  }
  return null;
}

/**
 * 极简 RFC 6455 WebSocket Client（零依赖），供 B站 / 抖音 SignWSS 直连使用。
 */
function openRawWebSocket(wsUrl, { headers = {}, onOpen, onMessage, onClose, onError }) {
  const u = new URL(wsUrl);
  const isTls = u.protocol === 'wss:';
  const port = Number(u.port) || (isTls ? 443 : 80);
  const key = crypto.randomBytes(16).toString('base64');
  let closed = false;
  let upgraded = false;
  let buf = Buffer.alloc(0);

  const reqHeaders = Object.assign({
    Host: u.host,
    Upgrade: 'websocket',
    Connection: 'Upgrade',
    'Sec-WebSocket-Key': key,
    'Sec-WebSocket-Version': '13',
  }, headers);

  const sock = isTls
    ? tls.connect({ host: u.hostname, port, servername: u.hostname, timeout: 10000 })
    : net.connect({ host: u.hostname, port, timeout: 10000 });

  function writeFrame(opcode, data) {
    if (closed || sock.destroyed) return false;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data || ''), 'utf8');
    const len = payload.length;
    const hdrLen = 2 + (len >= 65536 ? 8 : (len >= 126 ? 2 : 0)) + 4;
    const out = Buffer.allocUnsafe(hdrLen + len);
    out[0] = 0x80 | (opcode & 0x0f);
    let pos = 2;
    if (len < 126) {
      out[1] = 0x80 | len;
    } else if (len < 65536) {
      out[1] = 0x80 | 126;
      out.writeUInt16BE(len, 2);
      pos = 4;
    } else {
      out[1] = 0x80 | 127;
      out.writeBigUInt64BE(BigInt(len), 2);
      pos = 10;
    }
    const mask = crypto.randomBytes(4);
    mask.copy(out, pos);
    pos += 4;
    for (let i = 0; i < len; i++) out[pos + i] = payload[i] ^ mask[i & 3];
    sock.write(out);
    return true;
  }

  sock.on('connect', () => {
    const reqPath = (u.pathname || '/') + (u.search || '');
    const rawReq = [`GET ${reqPath} HTTP/1.1`];
    for (const [k, v] of Object.entries(reqHeaders)) rawReq.push(`${k}: ${v}`);
    rawReq.push('', '');
    sock.write(rawReq.join('\r\n'));
  });

  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    if (!upgraded) {
      const idx = buf.indexOf('\r\n\r\n');
      if (idx < 0) return;
      const head = buf.subarray(0, idx).toString('utf8');
      buf = buf.subarray(idx + 4);
      if (!/^HTTP\/1\.[01]\s+101/i.test(head)) {
        const err = new Error('WS 握手失败：' + head.split('\r\n')[0]);
        if (onError) onError(err);
        sock.destroy();
        return;
      }
      upgraded = true;
      if (onOpen) onOpen();
    }
    while (buf.length >= 2) {
      const b0 = buf[0];
      const b1 = buf[1];
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (masked) offset += 4;
      if (buf.length < offset + len) return;
      let payload = buf.subarray(offset, offset + len);
      if (masked) {
        const m = buf.subarray(offset - 4, offset);
        const dec = Buffer.allocUnsafe(len);
        for (let i = 0; i < len; i++) dec[i] = payload[i] ^ m[i & 3];
        payload = dec;
      }
      buf = buf.subarray(offset + len);

      if (opcode === 0x08) {
        closed = true;
        sock.end();
        if (onClose) onClose();
        return;
      }
      if (opcode === 0x09) {
        writeFrame(0x0a, payload);
        continue;
      }
      if ((opcode === 0x01 || opcode === 0x02 || opcode === 0x00) && onMessage) {
        onMessage(payload, opcode === 0x01);
      }
    }
  });

  sock.on('error', (err) => { if (onError && !closed) onError(err); });
  sock.on('close', () => { if (!closed) { closed = true; if (onClose) onClose(); } });

  return {
    sendBinary: (b) => writeFrame(0x02, b),
    sendText: (t) => writeFrame(0x01, t),
    close: () => {
      if (closed) return;
      closed = true;
      try { writeFrame(0x08, Buffer.alloc(0)); } catch (e) {}
      try { sock.destroy(); } catch (e) {}
    },
  };
}

async function connectBilibiliRoom({ roomId, onEvents, onStatus, onError }) {
  const rid = Number(String(roomId || '').replace(/[^0-9]/g, ''));
  if (!rid) throw new Error('B站直播间号必须为纯数字');

  let realRoomId = rid;
  let token = '';
  let wssUrl = 'wss://broadcastlv.chat.bilibili.com:443/sub';

  const r1 = await fetch(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${rid}`, {
    signal: AbortSignal.timeout(5000),
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  const j1 = await r1.json().catch(() => null);
  if (j1 && j1.code === 0 && j1.data && j1.data.room_id) {
    realRoomId = Number(j1.data.room_id);
  }

  const r2 = await fetch(`https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?id=${realRoomId}&type=0`, {
    signal: AbortSignal.timeout(5000),
    headers: { 'User-Agent': 'Mozilla/5.0' },
  });
  const j2 = await r2.json().catch(() => null);
  if (j2 && j2.code === 0 && j2.data) {
    token = String(j2.data.token || '');
    const hostList = Array.isArray(j2.data.host_list) ? j2.data.host_list : [];
    if (hostList[0] && hostList[0].host) {
      wssUrl = `wss://${hostList[0].host}:${hostList[0].wss_port || 443}/sub`;
    }
  }

  let hbTimer = null;
  let stopped = false;

  const client = openRawWebSocket(wssUrl, {
    headers: { 'User-Agent': 'Mozilla/5.0', Origin: 'https://live.bilibili.com' },
    onOpen: () => {
      if (onStatus) onStatus('running', { roomId: realRoomId, wssUrl });
      const auth = encodeBiliPacket(7, {
        uid: 0, roomid: realRoomId, protover: 3, platform: 'web', type: 2, key: token,
      });
      client.sendBinary(auth);
      hbTimer = setInterval(() => {
        if (!stopped) client.sendBinary(encodeBiliPacket(2, '[object Object]'));
      }, 30000);
    },
    onMessage: (payload) => {
      const pkts = decodeBiliPackets(payload);
      const events = [];
      for (const p of pkts) {
        if (p.op === 3 && p.popularity) {
          events.push({ kind: 'stats', online: p.popularity });
        } else if (p.json) {
          const ev = parseBiliCmd(p.json);
          if (ev) events.push(ev);
        }
      }
      if (events.length && onEvents) onEvents(events);
    },
    onError: (err) => {
      if (hbTimer) clearInterval(hbTimer);
      if (!stopped && onError) onError(err);
    },
    onClose: () => {
      if (hbTimer) clearInterval(hbTimer);
      if (!stopped && onStatus) onStatus('disconnected');
    },
  });

  return {
    stop: () => {
      stopped = true;
      if (hbTimer) clearInterval(hbTimer);
      client.close();
    },
  };
}

/* ================================================================== */
/* 3. 抖音纯 JS Protobuf 二进制解析 & SignWSS 网关适配器                */
/* ================================================================== */

function readVarint(buf, offset) {
  let res = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length && pos < offset + 10) {
    const b = BigInt(buf[pos++]);
    res |= (b & 0x7fn) << shift;
    if ((b & 0x80n) === 0n) return { value: res, next: pos };
    shift += 7n;
  }
  return null;
}

function writeVarint(num) {
  let n = BigInt(num || 0);
  const bytes = [];
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Buffer.from(bytes);
}

/** 将 Protobuf 二进制消息拆解为 { fieldNumber: [values...] } */
function decodeProtoFields(buf) {
  const fields = {};
  if (!Buffer.isBuffer(buf)) return fields;
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    if (!tag) break;
    pos = tag.next;
    const fieldNo = Number(tag.value >> 3n);
    const wire = Number(tag.value & 7n);
    if (!fieldNo) break;

    let val;
    if (wire === 0) {
      const v = readVarint(buf, pos);
      if (!v) break;
      pos = v.next;
      val = Number(v.value <= BigInt(Number.MAX_SAFE_INTEGER) ? v.value : 0n);
    } else if (wire === 1) {
      if (pos + 8 > buf.length) break;
      val = buf.subarray(pos, pos + 8);
      pos += 8;
    } else if (wire === 2) {
      const len = readVarint(buf, pos);
      if (!len) break;
      const byteLen = Number(len.value);
      pos = len.next;
      if (byteLen < 0 || pos + byteLen > buf.length) break;
      val = buf.subarray(pos, pos + byteLen);
      pos += byteLen;
    } else if (wire === 5) {
      if (pos + 4 > buf.length) break;
      val = buf.readUInt32LE(pos);
      pos += 4;
    } else {
      break;
    }
    if (!fields[fieldNo]) fields[fieldNo] = [];
    fields[fieldNo].push(val);
  }
  return fields;
}

function protoStr(fields, no) {
  const arr = fields && fields[no];
  if (!arr || !arr.length) return '';
  const b = arr[0];
  return Buffer.isBuffer(b) ? b.toString('utf8') : String(b);
}

function encodeProtoFieldBytes(fieldNo, dataBuf) {
  const tag = writeVarint((BigInt(fieldNo) << 3n) | 2n);
  const len = writeVarint(dataBuf.length);
  return Buffer.concat([tag, len, dataBuf]);
}

function encodeProtoFieldVarint(fieldNo, val) {
  const tag = writeVarint((BigInt(fieldNo) << 3n) | 0n);
  return Buffer.concat([tag, writeVarint(val)]);
}

function buildDouyinAckFrame(logId, internalExt) {
  const parts = [];
  if (logId) parts.push(encodeProtoFieldVarint(2, logId));
  parts.push(encodeProtoFieldBytes(7, Buffer.from('ack', 'utf8')));
  if (internalExt) parts.push(encodeProtoFieldBytes(8, Buffer.from(String(internalExt), 'utf8')));
  return Buffer.concat(parts);
}

function extractDouyinUserNick(userBuf) {
  if (!Buffer.isBuffer(userBuf)) return '抖音观众';
  const uf = decodeProtoFields(userBuf);
  const nick = protoStr(uf, 3) || protoStr(uf, 2) || '';
  return nick.trim() || '抖音观众';
}

function parseDouyinMessage(method, msgPayload) {
  const f = decodeProtoFields(msgPayload);
  if (method === 'WebcastChatMessage') {
    const nick = extractDouyinUserNick(f[2] && f[2][0]);
    const content = protoStr(f, 3);
    if (!content) return null;
    return { kind: 'reply', nickname: nick, content };
  }
  if (method === 'WebcastMemberMessage') {
    const nick = extractDouyinUserNick(f[2] && f[2][0]);
    const online = Number((f[3] && f[3][0]) || 0);
    return { kind: 'welcome', nickname: nick, online, content: '进入直播间' };
  }
  if (method === 'WebcastLikeMessage') {
    const nick = extractDouyinUserNick(f[5] && f[5][0]) || extractDouyinUserNick(f[2] && f[2][0]);
    return { kind: 'thumb', nickname: nick, count: Number((f[2] && f[2][0]) || 1), content: '点赞了直播间' };
  }
  if (method === 'WebcastSocialMessage') {
    const nick = extractDouyinUserNick(f[2] && f[2][0]);
    return { kind: 'follow', nickname: nick, content: '关注了主播' };
  }
  if (method === 'WebcastGiftMessage') {
    const nick = extractDouyinUserNick(f[7] && f[7][0]) || extractDouyinUserNick(f[2] && f[2][0]);
    const giftCount = Math.max(1, Number((f[5] && f[5][0]) || 1));
    return { kind: 'gift', nickname: nick, giftName: '礼物', giftCount, content: `送出礼物 x${giftCount}` };
  }
  return null;
}

/**
 * 解析抖音 WSS 下行的 PushFrame -> Response -> Message[]。
 */
function decodeDouyinPushFrame(rawBuf) {
  const push = decodeProtoFields(rawBuf);
  const logId = (push[2] && push[2][0]) || 0;
  const payloadType = protoStr(push, 7);
  let payload = push[8] && push[8][0];
  if (!Buffer.isBuffer(payload)) return { logId, payloadType, needAck: false, events: [] };

  // 检查 gzip 魔数 1f 8b
  if (payload.length >= 2 && payload[0] === 0x1f && payload[1] === 0x8b) {
    try { payload = zlib.gunzipSync(payload); } catch (e) { return { logId, payloadType, needAck: false, events: [] }; }
  }
  const resp = decodeProtoFields(payload);
  const needAck = Boolean(resp[7] && resp[7][0]);
  const internalExt = protoStr(resp, 9);
  const msgs = resp[1] || [];
  const events = [];
  for (const mBuf of msgs) {
    if (!Buffer.isBuffer(mBuf)) continue;
    const mf = decodeProtoFields(mBuf);
    const method = protoStr(mf, 1);
    const body = mf[2] && mf[2][0];
    if (method && Buffer.isBuffer(body)) {
      const ev = parseDouyinMessage(method, body);
      if (ev) events.push(ev);
    }
  }
  return { logId, payloadType, needAck, internalExt, events };
}

async function connectDouyinViaSigner({ roomId, shareUrl, signApiUrl, signApiKey, onEvents, onStatus, onError }) {
  if (!signApiUrl) {
    throw new Error('未配置抖音 WSS 签名服务地址（barrageSignApiUrl）。可在网页控制台直接改用「浏览器弹幕伴侣脚本」直采');
  }
  const resp = await fetch(signApiUrl, {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      roomId: String(roomId || ''),
      liveUrl: shareUrl || `https://live.douyin.com/${roomId}`,
      apikey: signApiKey || '',
      apiKey: signApiKey || '',
    }),
  });
  const j = await resp.json().catch(() => null);
  const data = (j && j.data) ? j.data : (j || {});
  const wssUrl = data.wssUrl || data.wss || data.url;
  if (!wssUrl) {
    throw new Error((j && (j.msg || j.message)) || '签名服务未返回有效的 wssUrl');
  }

  let hbTimer = null;
  let stopped = false;
  const headers = {
    'User-Agent': data.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36',
    Origin: 'https://live.douyin.com',
  };
  if (data.cookie) headers.Cookie = data.cookie;

  const client = openRawWebSocket(wssUrl, {
    headers,
    onOpen: () => {
      if (onStatus) onStatus('running', { roomId, wssUrl: wssUrl.slice(0, 80) });
      hbTimer = setInterval(() => {
        if (!stopped) client.sendBinary(encodeProtoFieldBytes(7, Buffer.from('hb', 'utf8')));
      }, 10000);
    },
    onMessage: (payload) => {
      const decoded = decodeDouyinPushFrame(payload);
      if (decoded.needAck) {
        client.sendBinary(buildDouyinAckFrame(decoded.logId, decoded.internalExt));
      }
      if (decoded.events.length && onEvents) onEvents(decoded.events);
    },
    onError: (err) => {
      if (hbTimer) clearInterval(hbTimer);
      if (!stopped && onError) onError(err);
    },
    onClose: () => {
      if (hbTimer) clearInterval(hbTimer);
      if (!stopped && onStatus) onStatus('disconnected');
    },
  });

  return {
    stop: () => {
      stopped = true;
      if (hbTimer) clearInterval(hbTimer);
      client.close();
    },
  };
}

/* ================================================================== */
/* 4. 13 平台「浏览器弹幕伴侣」脚本（Userscript / Console 一键复制）      */
/* ================================================================== */

function renderCompanionScript({ ingestUrl, collectorToken, taskId, brandName = '智讯云播' }) {
  return `// ==UserScript==
// @name         ${brandName} · 多平台实时弹幕伴侣
// @namespace    https://zhixun.livecloud/barrage
// @version      1.0.0
// @description  支持抖音/抖店百应/快手/视频号/淘宝/拼多多/京东/小红书/B站直播间公屏弹幕实时采集入云
// @match        *://live.douyin.com/*
// @match        *://buyin.jinritemai.com/*
// @match        *://live.kuaishou.com/*
// @match        *://channels.weixin.qq.com/*
// @match        *://liveplatform.taobao.com/*
// @match        *://tbzb.taobao.com/*
// @match        *://live.pinduoduo.com/*
// @match        *://mms.pinduoduo.com/*
// @match        *://jdlive.jd.com/*
// @match        *://ark.xiaohongshu.com/*
// @match        *://live.bilibili.com/*
// @grant        GM_xmlhttpRequest
// ==/UserScript==

(function () {
  'use strict';
  const CONFIG = {
    ingestUrl: ${JSON.stringify(String(ingestUrl || ''))},
    collectorToken: ${JSON.stringify(String(collectorToken || ''))},
    taskId: ${JSON.stringify(String(taskId || ''))},
    flushMs: 800
  };

  if (window.__ZX_BARRAGE_RUNNING__) { console.log('[智讯弹幕伴侣] 已在运行中'); return; }
  window.__ZX_BARRAGE_RUNNING__ = true;

  const seen = new Set();
  const queue = [];
  let sentCount = 0;

  function detectPlatform() {
    const h = location.hostname;
    if (h.includes('douyin.com')) return 'douyin';
    if (h.includes('jinritemai.com')) return 'douyin_ecommerce';
    if (h.includes('kuaishou.com')) return 'kuaishou';
    if (h.includes('weixin.qq.com')) return 'wechat_channels';
    if (h.includes('taobao.com')) return 'taobao';
    if (h.includes('pinduoduo.com')) return 'pinduoduo';
    if (h.includes('jd.com')) return 'jd';
    if (h.includes('xiaohongshu.com')) return 'xiaohongshu';
    if (h.includes('bilibili.com')) return 'bilibili';
    return 'douyin';
  }

  function classifyText(text, nick) {
    const t = String(text || '').trim();
    if (!t || t.length > 200) return null;
    if (/来了$|进入直播间/.test(t)) return { kind: 'welcome', nickname: nick || '观众', content: t };
    if (/关注了主播|点关注/.test(t)) return { kind: 'follow', nickname: nick || '观众', content: t };
    if (/点亮了|点赞了|赞了/.test(t)) return { kind: 'thumb', nickname: nick || '观众', content: t };
    if (/送出了|打赏了/.test(t)) return { kind: 'gift', nickname: nick || '老板', giftName: '礼物', giftCount: 1, content: t };
    return { kind: 'reply', nickname: nick || '观众', content: t };
  }

  function parseDomNode(node) {
    if (!node || node.nodeType !== 1) return;
    const raw = (node.innerText || node.textContent || '').replace(/\\s+/g, ' ').trim();
    if (!raw || raw.length < 2 || raw.length > 220) return;
    if (seen.has(raw)) return;
    seen.add(raw);
    if (seen.size > 1500) seen.clear();

    let nick = '直播间观众';
    let body = raw;
    const sep = raw.match(/^([^:：]{1,20})[:：]\\s*(.+)$/);
    if (sep) { nick = sep[1].trim(); body = sep[2].trim(); }
    const ev = classifyText(body, nick);
    if (ev) queue.push(Object.assign(ev, { ts: Date.now() }));
  }

  function postBatch(batch) {
    const bodyStr = JSON.stringify({
      taskId: CONFIG.taskId,
      collectorToken: CONFIG.collectorToken,
      platform: detectPlatform(),
      events: batch
    });
    if (typeof GM_xmlhttpRequest === 'function') {
      GM_xmlhttpRequest({
        method: 'POST', url: CONFIG.ingestUrl,
        headers: { 'Content-Type': 'application/json' },
        data: bodyStr
      });
    } else {
      fetch(CONFIG.ingestUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: bodyStr, mode: 'cors'
      }).catch(function () {});
    }
    sentCount += batch.length;
    updatePill();
  }

  const pill = document.createElement('div');
  pill.style.cssText = 'position:fixed;top:14px;right:14px;z-index:999999;background:#111827;color:#e5e7eb;border:1px solid #3b82f6;border-radius:999px;padding:6px 14px;font:12px/1.4 system-ui,sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.35)';
  function updatePill() {
    pill.textContent = '${brandName}弹幕伴侣 · ' + detectPlatform() + ' · 已上报 ' + sentCount + ' 条';
  }
  if (document.body) { document.body.appendChild(pill); updatePill(); }

  const SELECTORS = [
    '.webcast-chatroom___items', '.webcast-chatroom___list',
    '[class*="chat-list"]', '[class*="comment-list"]', '[class*="barrage"]',
    '#chat-items', '[data-e2e="live-chat"]'
  ];

  const observer = new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (SELECTORS.some((sel) => n.matches && (n.matches(sel) || n.closest(sel)))) {
          parseDomNode(n);
        }
      }
    }
  });
  if (document.body) observer.observe(document.body, { childList: true, subtree: true });

  setInterval(() => {
    if (!queue.length) return;
    const batch = queue.splice(0, 30);
    postBatch(batch);
  }, CONFIG.flushMs);

  console.log('[${brandName}] 多平台弹幕伴侣已启动，目标任务：' + CONFIG.taskId);
})();
`;
}

/* ================================================================== */
/* 5. BarrageHub：采集会话管理 + 去重 + 统计                          */
/* ================================================================== */

function createBarrageHub(deps = {}) {
  const collectors = new Map(); // taskId -> session state
  const onEvent = typeof deps.onEvent === 'function' ? deps.onEvent : async () => ({});
  const log = typeof deps.log === 'function' ? deps.log : () => {};

  function createSessionRecord({ tenantId, taskId, platform, roomId, shareUrl, mode }) {
    return {
      taskId: String(taskId),
      tenantId: String(tenantId || ''),
      platform: String(platform || 'douyin'),
      platformName: caps.platformName(platform) || platform,
      roomId: String(roomId || ''),
      shareUrl: String(shareUrl || ''),
      mode: String(mode || 'companion'),
      status: mode === 'companion' ? 'listening' : 'connecting',
      startedAt: Date.now(),
      lastEventAt: 0,
      lastError: '',
      online: 0,
      stats: { total: 0, reply: 0, welcome: 0, follow: 0, thumb: 0, gift: 0, dedupDropped: 0 },
      recentEvents: [],
      seenMap: new Map(),
      stopFn: null,
    };
  }

  function normalizeEvent(raw) {
    const e = raw || {};
    const kindRaw = String(e.kind || 'reply').toLowerCase();
    const kind = ['reply', 'welcome', 'follow', 'thumb', 'gift', 'stats'].includes(kindRaw) ? kindRaw : 'reply';
    return {
      kind,
      nickname: String(e.nickname || '直播间观众').trim().slice(0, 30) || '直播间观众',
      content: String(e.content || '').trim().slice(0, 300),
      giftName: String(e.giftName || '礼物').slice(0, 30),
      giftCount: Math.max(1, Number(e.giftCount) || 1),
      online: e.online != null ? Number(e.online) || 0 : undefined,
      eventId: String(e.eventId || ''),
      ts: Number(e.ts) || Date.now(),
    };
  }

  function isDuplicate(sess, ev) {
    if (ev.kind === 'stats') return false;
    const bucket = Math.floor(ev.ts / 5000);
    const key = ev.eventId || `${ev.kind}|${ev.nickname}|${ev.content}|${bucket}`;
    const prev = sess.seenMap.get(key);
    if (prev && Date.now() - prev < 120000) return true;
    sess.seenMap.set(key, Date.now());
    if (sess.seenMap.size > 2000) {
      const oldest = sess.seenMap.keys().next().value;
      sess.seenMap.delete(oldest);
    }
    return false;
  }

  async function ingestEvents({ tenantId, taskId, platform, events }) {
    let sess = collectors.get(taskId);
    if (!sess) {
      sess = createSessionRecord({ tenantId, taskId, platform: platform || 'douyin', mode: 'companion' });
      collectors.set(taskId, sess);
    }
    if (sess.status !== 'running') sess.status = 'running';

    const list = Array.isArray(events) ? events : [];
    const results = [];
    for (const raw of list) {
      const ev = normalizeEvent(raw);
      if (ev.online && ev.online > 0) sess.online = ev.online;
      if (ev.kind === 'stats') continue;
      if (ev.kind === 'reply' && !ev.content) continue;
      if (isDuplicate(sess, ev)) {
        sess.stats.dedupDropped++;
        continue;
      }

      sess.lastEventAt = Date.now();
      sess.stats.total++;
      if (sess.stats[ev.kind] !== undefined) sess.stats[ev.kind]++;

      sess.recentEvents.unshift({
        kind: ev.kind, nickname: ev.nickname, content: ev.content,
        giftName: ev.giftName, giftCount: ev.giftCount, at: new Date().toISOString(),
      });
      if (sess.recentEvents.length > 30) sess.recentEvents.pop();

      try {
        const out = await onEvent({ tenantId: sess.tenantId || tenantId, taskId, platform: sess.platform, event: ev, session: sess });
        results.push(Object.assign({ kind: ev.kind, nickname: ev.nickname }, out || {}));
      } catch (err) {
        sess.lastError = err.message;
        log('ingest error: ' + err.message);
      }
    }
    return {
      accepted: results.length,
      dedupDropped: sess.stats.dedupDropped,
      stats: Object.assign({}, sess.stats),
      online: sess.online,
      results,
    };
  }

  async function startCollector({ tenantId, taskId, platform, roomId, shareUrl, mode = 'auto', signApiUrl = '', signApiKey = '' }) {
    stopCollector(taskId);
    let pid = caps.resolvePlatform(platform) || 'douyin';
    let resolvedRoom = String(roomId || '');
    let cleanUrl = String(shareUrl || '');
    let chosenMode = mode;

    if (shareUrl) {
      const parsed = await resolveShareUrl(shareUrl, pid);
      if (parsed.ok) {
        pid = parsed.platform || pid;
        if (parsed.roomId) resolvedRoom = parsed.roomId;
        if (parsed.cleanUrl) cleanUrl = parsed.cleanUrl;
        if (chosenMode === 'auto') chosenMode = parsed.recommendedMode;
      }
    }
    if (chosenMode === 'auto') {
      chosenMode = pid === 'bilibili' ? 'native-ws' : (pid.startsWith('douyin') && signApiUrl ? 'sign-wss' : 'companion');
    }

    const sess = createSessionRecord({ tenantId, taskId, platform: pid, roomId: resolvedRoom, shareUrl: cleanUrl, mode: chosenMode });
    collectors.set(taskId, sess);

    const onEvents = (evs) => ingestEvents({ tenantId, taskId, platform: pid, events: evs });
    const onStatus = (st) => { sess.status = st; };
    const onError = (err) => { sess.status = 'error'; sess.lastError = err.message || String(err); };

    if (chosenMode === 'native-ws' && pid === 'bilibili') {
      try {
        const handle = await connectBilibiliRoom({ roomId: resolvedRoom, onEvents, onStatus, onError });
        sess.stopFn = handle.stop;
      } catch (err) {
        sess.status = 'error';
        sess.lastError = err.message;
      }
    } else if (chosenMode === 'sign-wss') {
      try {
        const handle = await connectDouyinViaSigner({
          roomId: resolvedRoom, shareUrl: cleanUrl, signApiUrl, signApiKey,
          onEvents, onStatus, onError,
        });
        sess.stopFn = handle.stop;
      } catch (err) {
        sess.status = 'error';
        sess.lastError = err.message;
      }
    } else {
      sess.status = 'listening';
    }

    return viewOf(sess);
  }

  function stopCollector(taskId) {
    const sess = collectors.get(taskId);
    if (!sess) return { ok: true, stopped: false };
    if (typeof sess.stopFn === 'function') {
      try { sess.stopFn(); } catch (e) {}
    }
    sess.status = 'stopped';
    sess.stopFn = null;
    return { ok: true, stopped: true };
  }

  function viewOf(sess) {
    return {
      taskId: sess.taskId,
      tenantId: sess.tenantId,
      platform: sess.platform,
      platformName: sess.platformName,
      roomId: sess.roomId,
      shareUrl: sess.shareUrl,
      mode: sess.mode,
      status: sess.status,
      online: sess.online,
      startedAt: sess.startedAt,
      lastEventAt: sess.lastEventAt,
      lastError: sess.lastError,
      stats: Object.assign({}, sess.stats),
      recentEvents: sess.recentEvents.slice(0, 20),
    };
  }

  function list(tenantId) {
    const out = [];
    for (const sess of collectors.values()) {
      if (!tenantId || sess.tenantId === tenantId) out.push(viewOf(sess));
    }
    return out;
  }

  return {
    ingestEvents,
    startCollector,
    stopCollector,
    get: (taskId) => { const s = collectors.get(taskId); return s ? viewOf(s) : null; },
    list,
  };
}

module.exports = {
  COLLECTOR_CATALOG,
  catalogSummary,
  isPrivateOrLoopbackHost,
  parseShareUrl,
  resolveShareUrl,
  encodeBiliPacket,
  decodeBiliPackets,
  parseBiliCmd,
  decodeProtoFields,
  encodeProtoFieldBytes,
  encodeProtoFieldVarint,
  buildDouyinAckFrame,
  parseDouyinMessage,
  decodeDouyinPushFrame,
  connectBilibiliRoom,
  connectDouyinViaSigner,
  renderCompanionScript,
  createBarrageHub,
};
