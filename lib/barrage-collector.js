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
  const KNOWN_HOST = /(^|\.)(douyin\.com|iesdouyin\.com|jinritemai\.com|bilibili\.com|b23\.tv|kuaishou\.com|kwaixiaodian\.com|weixin\.qq\.com|video\.qq\.com|taobao\.com|tb\.cn|pinduoduo\.com|yangkeduo\.com|jd\.com|3\.cn|xiaohongshu\.com|xhslink\.com|meituan\.com|dpurl\.cn)$/;
  if (!KNOWN_HOST.test(host)) {
    return { ok: false, error: '这个链接不是支持的直播平台（抖音/B站/快手/视频号/淘宝/拼多多/京东/小红书），请粘贴直播间分享链接或口令' };
  }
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

  if (!platform) {
    return { ok: false, error: '这个链接不是支持的直播平台（抖音/B站/快手/视频号/淘宝/拼多多/京东/小红书），请粘贴直播间分享链接或口令' };
  }
  if (!String(roomId || '').trim()) {
    return { ok: false, error: '链接里没有识别到直播间房间号，请粘贴完整的直播间分享链接或口令' };
  }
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

async function connectBilibiliRoom({ roomId, cookie = '', onEvents, onStatus, onError }) {
  const rid = Number(String(roomId || '').replace(/[^0-9]/g, ''));
  if (!rid) throw new Error('B站直播间号必须为纯数字');

  const cleanCookie = String(cookie || '').trim();
  const dedeMatch = cleanCookie.match(/(?:^|;\s*)DedeUserID=([0-9]+)/);
  const uid = dedeMatch ? Number(dedeMatch[1]) || 0 : 0;

  let realRoomId = rid;
  let token = '';
  let wssUrl = 'wss://broadcastlv.chat.bilibili.com:443/sub';

  const reqHeaders = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36' };
  if (cleanCookie) reqHeaders.Cookie = cleanCookie;

  const r1 = await fetch(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${rid}`, {
    signal: AbortSignal.timeout(5000),
    headers: reqHeaders,
  });
  const j1 = await r1.json().catch(() => null);
  if (j1 && j1.code === 0 && j1.data && j1.data.room_id) {
    realRoomId = Number(j1.data.room_id);
  }

  const r2 = await fetch(`https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?id=${realRoomId}&type=0`, {
    signal: AbortSignal.timeout(5000),
    headers: reqHeaders,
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
    headers: Object.assign({ Origin: 'https://live.bilibili.com' }, reqHeaders),
    onOpen: () => {
      if (onStatus) onStatus('running', { roomId: realRoomId, wssUrl });
      const auth = encodeBiliPacket(7, {
        uid, roomid: realRoomId, protover: 3, platform: 'web', type: 2, key: token,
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
    throw new Error('未配置抖音 WSS 签名服务地址（barrageSignApiUrl）。可在网页控制台直接改用「浏览器弹幕伴侣脚本」或「Chrome 扩展包」直采');
  }
  const liveUrl = shareUrl || `https://live.douyin.com/${roomId}`;
  const isTplGet = signApiUrl.includes('{roomId}') || signApiUrl.includes('{liveUrl}');
  const targetUrl = isTplGet
    ? signApiUrl
        .replace(/\{roomId\}/g, encodeURIComponent(String(roomId || '')))
        .replace(/\{liveUrl\}/g, encodeURIComponent(liveUrl))
        .replace(/\{apiKey\}/gi, encodeURIComponent(signApiKey || ''))
    : signApiUrl;
  const resp = await fetch(targetUrl, isTplGet
    ? {
        method: 'GET',
        signal: AbortSignal.timeout(8000),
        headers: signApiKey ? { Authorization: 'Bearer ' + signApiKey, 'X-Api-Key': signApiKey } : {},
      }
    : {
        method: 'POST',
        signal: AbortSignal.timeout(8000),
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomId: String(roomId || ''),
          liveUrl,
          apikey: signApiKey || '',
          apiKey: signApiKey || '',
        }),
      });
  const j = await resp.json().catch(() => null);
  const data = (j && j.data) ? j.data : (j || {});
  const wssUrl = data.wssUrl || data.wss || data.url || data.wsUrl || data.ws_url || data.wss_url;
  if (!wssUrl) {
    throw new Error((j && (j.msg || j.message || j.error)) || '签名服务未返回有效的 wssUrl');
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
/* 4. 13 平台「浏览器弹幕伴侣」v2.0 & Chrome/Edge MV3 扩展打包生成      */
/* ================================================================== */

const COMPANION_MATCH_URLS = [
  '*://live.douyin.com/*',
  '*://buyin.jinritemai.com/*',
  '*://fxg.jinritemai.com/*',
  '*://life.douyin.com/*',
  '*://live.kuaishou.com/*',
  '*://s.kwaixiaodian.com/*',
  '*://channels.weixin.qq.com/*',
  '*://finder.video.qq.com/*',
  '*://liveplatform.taobao.com/*',
  '*://tbzb.taobao.com/*',
  '*://live.taobao.com/*',
  '*://live.pinduoduo.com/*',
  '*://mms.pinduoduo.com/*',
  '*://jdlive.jd.com/*',
  '*://live.jd.com/*',
  '*://ark.xiaohongshu.com/*',
  '*://live.bilibili.com/*',
];

function renderCompanionScript({ ingestUrl, collectorToken, taskId, brandName = '智讯云播', extensionMode = false }) {
  const safeBrand = String(brandName || '智讯云播').replace(/[`$\\]/g, '');
  const matchHeader = COMPANION_MATCH_URLS.map((u) => `// @match        ${u}`).join('\n');
  return `// ==UserScript==
// @name         ${safeBrand} · 多平台实时弹幕伴侣
// @namespace    https://zhixun.livecloud/barrage
// @version      2.0.0
// @description  支持抖音/抖店百应/快手/视频号/淘宝/拼多多/京东/小红书/B站直播间智能选区+穿透iframe+实时采集入云
${matchHeader}
// @grant        GM_xmlhttpRequest
// ==/UserScript==

(function () {
  'use strict';
  const CONFIG = {
    ingestUrl: ${JSON.stringify(String(ingestUrl || ''))},
    collectorToken: ${JSON.stringify(String(collectorToken || ''))},
    taskId: ${JSON.stringify(String(taskId || ''))},
    extensionMode: ${extensionMode ? 'true' : 'false'},
    flushMs: 800
  };

  if (window.__ZX_BARRAGE_RUNNING__) { console.log('[${safeBrand}弹幕伴侣] 已在运行中'); return; }
  window.__ZX_BARRAGE_RUNNING__ = true;

  const LOCK_KEY = '__zx_barrage_lock_' + location.hostname;
  const seen = new Set();
  const queue = [];
  let sentCount = 0;
  let paused = false;
  let picking = false;
  let lockedEl = null;
  let lastAutoContainer = null;
  let hoverBox = null;
  const observedDocs = new WeakSet();

  function hasExtensionRuntime() {
    return typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function';
  }

  if (hasExtensionRuntime() && chrome.storage && chrome.storage.local) {
    try {
      chrome.storage.local.get(['ingestUrl', 'collectorToken', 'taskId', 'paused'], function (res) {
        if (!res) return;
        if (res.ingestUrl) CONFIG.ingestUrl = res.ingestUrl;
        if (res.collectorToken) CONFIG.collectorToken = res.collectorToken;
        if (res.taskId) CONFIG.taskId = res.taskId;
        if (typeof res.paused === 'boolean') paused = res.paused;
        updatePill();
      });
      chrome.storage.onChanged && chrome.storage.onChanged.addListener(function (changes) {
        if (changes.ingestUrl && changes.ingestUrl.newValue) CONFIG.ingestUrl = changes.ingestUrl.newValue;
        if (changes.collectorToken && changes.collectorToken.newValue) CONFIG.collectorToken = changes.collectorToken.newValue;
        if (changes.taskId && changes.taskId.newValue) CONFIG.taskId = changes.taskId.newValue;
        if (changes.paused) paused = !!changes.paused.newValue;
        updatePill();
      });
    } catch (e) {}
  }

  function detectPlatform() {
    const h = location.hostname;
    if (h.includes('life.douyin.com')) return 'douyin_group';
    if (h.includes('jinritemai.com')) return 'douyin_ecommerce';
    if (h.includes('douyin.com')) return 'douyin';
    if (h.includes('kwaixiaodian.com')) return 'kuaishou_shop';
    if (h.includes('kuaishou.com')) return 'kuaishou';
    if (h.includes('weixin.qq.com') || h.includes('video.qq.com')) return 'wechat_channels';
    if (h.includes('taobao.com')) return 'taobao';
    if (h.includes('mms.pinduoduo.com')) return 'pinduoduo_merchant';
    if (h.includes('pinduoduo.com')) return 'pinduoduo';
    if (h.includes('jd.com')) return 'jd';
    if (h.includes('xiaohongshu.com')) return 'xiaohongshu';
    if (h.includes('bilibili.com')) return 'bilibili';
    return 'douyin';
  }

  function classifyText(text, nick) {
    const t = String(text || '').trim();
    if (!t || t.length > 220) return null;
    if (/^(来了|进入直播间|加入直播间)$|来了$/.test(t)) return { kind: 'welcome', nickname: nick || '观众', content: t };
    if (/关注了主播|点关注|关注了你/.test(t)) return { kind: 'follow', nickname: nick || '观众', content: t };
    if (/点亮了|点赞了|赞了/.test(t)) return { kind: 'thumb', nickname: nick || '观众', content: t };
    if (/送出了|打赏了|送给主播/.test(t)) return { kind: 'gift', nickname: nick || '老板', giftName: '礼物', giftCount: 1, content: t };
    return { kind: 'reply', nickname: nick || '观众', content: t };
  }

  const NOISE_TOKEN = /^(?:Lv\\.?\\d+|\\d{1,3}|粉丝团|房管|榜[一二三1-9]|VIP|主播|商家|置顶|管理员|新粉|铁粉|钻粉)$/i;

  function cleanText(s) {
    return String(s || '').replace(/[\\u200B-\\u200D\\uFEFF]/g, '').replace(/\\s+/g, ' ').trim();
  }

  function extractStructuredParts(node) {
    const raw = cleanText(node.innerText || node.textContent || '');
    if (!raw || raw.length < 2 || raw.length > 240) return null;

    // 1. 优先查显式昵称/正文节点
    const nickNode = node.querySelector && node.querySelector('[class*="nick"], [class*="name"], [class*="user"], [data-e2e*="name"]');
    if (nickNode) {
      const nTxt = cleanText(nickNode.innerText || nickNode.textContent || '').replace(/[:：]+$/, '');
      if (nTxt && nTxt.length <= 24 && !NOISE_TOKEN.test(nTxt)) {
        const rest = cleanText(raw.replace(nickNode.innerText || '', '')).replace(/^[:：\\s]+/, '');
        if (rest && rest.length >= 1) return { nick: nTxt, body: rest, raw };
      }
    }

    // 2. 标准 "昵称: 内容" 或 "昵称：内容"
    const sep = raw.match(/^([^:：]{1,22})[:：]\\s*(.+)$/);
    if (sep && !NOISE_TOKEN.test(sep[1].trim())) {
      return { nick: sep[1].trim(), body: sep[2].trim(), raw };
    }

    // 3. 过滤等级牌后的平铺子文本节点（如 ["Lv.5", "小王", "多少钱"]）
    const spans = node.querySelectorAll ? Array.from(node.querySelectorAll('span, a, strong, b')) : [];
    const tokens = [];
    for (const sp of spans) {
      if (sp.children && sp.children.length > 0) continue;
      const txt = cleanText(sp.textContent || '');
      if (!txt || NOISE_TOKEN.test(txt)) continue;
      if (tokens[tokens.length - 1] !== txt) tokens.push(txt);
    }
    if (tokens.length >= 2) {
      const nick = tokens[0].replace(/[:：]+$/, '').slice(0, 22);
      const body = tokens.slice(1).join(' ').trim();
      if (nick && body) return { nick, body, raw };
    }
    return { nick: '直播间观众', body: raw, raw };
  }

  function parseDomNode(node) {
    if (!node || node.nodeType !== 1) return;
    if (node.closest && node.closest('#__zx_barrage_pill__')) return;
    const parts = extractStructuredParts(node);
    if (!parts) return;
    if (seen.has(parts.raw)) return;
    seen.add(parts.raw);
    if (seen.size > 1500) seen.clear();

    const ev = classifyText(parts.body, parts.nick);
    if (ev) queue.push(Object.assign(ev, { ts: Date.now() }));
  }

  function buildSelectorPath(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id && /^[a-zA-Z_-][a-zA-Z0-9_-]*$/.test(el.id)) return '#' + el.id;
    const parts = [];
    let cur = el;
    for (let depth = 0; cur && cur.nodeType === 1 && depth < 5 && cur !== document.body; depth++) {
      let part = cur.tagName.toLowerCase();
      if (cur.classList && cur.classList.length) {
        const cls = Array.from(cur.classList).filter((c) => c && !/^(active|hover|focus)/.test(c)).slice(0, 2);
        if (cls.length) part += '.' + cls.map((c) => c.replace(/[^a-zA-Z0-9_-]/g, '\\\\$&')).join('.');
      }
      parts.unshift(part);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }

  function resolveLockedContainer(doc) {
    if (lockedEl && lockedEl.isConnected) return lockedEl;
    try {
      const saved = localStorage.getItem(LOCK_KEY);
      if (saved) {
        const found = (doc || document).querySelector(saved);
        if (found) { lockedEl = found; return found; }
      }
    } catch (e) {}
    return null;
  }

  function findChatContainerAncestor(el) {
    let cur = el;
    while (cur && cur !== document.body && cur.parentElement) {
      try {
        const cs = getComputedStyle(cur);
        const scrollable = /(auto|scroll|overlay)/.test(cs.overflowY) && cur.scrollHeight >= cur.clientHeight + 20;
        if (scrollable && cur.childElementCount >= 2 && cur.clientHeight >= 100) return cur;
      } catch (e) {}
      cur = cur.parentElement;
    }
    return el && el.parentElement ? el.parentElement : el;
  }

  function isLikelyChatNode(node) {
    if (!node || node.nodeType !== 1) return false;
    if (lockedEl && lockedEl.contains(node) && node !== lockedEl) return true;
    const lock = resolveLockedContainer(node.ownerDocument);
    if (lock && lock.contains(node) && node !== lock) return true;
    if (SELECTORS.some((sel) => node.matches && (node.matches(sel) || node.closest(sel)))) return true;

    // 智能嗅探：滚动列表容器中新插入的短消息条
    let p = node.parentElement;
    for (let i = 0; i < 3 && p && p !== node.ownerDocument.body; i++) {
      try {
        const cs = getComputedStyle(p);
        if (/(auto|scroll|overlay)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 24 && p.clientHeight >= 120 && p.clientHeight <= window.innerHeight * 0.92) {
          const txt = cleanText(node.innerText || node.textContent || '');
          if (txt.length >= 2 && txt.length <= 200 && !node.querySelector('input, textarea, video')) {
            lastAutoContainer = p;
            return true;
          }
        }
      } catch (e) {}
      p = p.parentElement;
    }
    return false;
  }

  function postBatch(batch) {
    if (!CONFIG.ingestUrl || !CONFIG.collectorToken || !CONFIG.taskId) return;
    const payload = {
      taskId: CONFIG.taskId,
      collectorToken: CONFIG.collectorToken,
      platform: detectPlatform(),
      events: batch
    };
    if (hasExtensionRuntime()) {
      chrome.runtime.sendMessage({ type: 'BARRAGE_BATCH', ingestUrl: CONFIG.ingestUrl, payload }, function () {});
    } else if (typeof GM_xmlhttpRequest === 'function') {
      GM_xmlhttpRequest({
        method: 'POST', url: CONFIG.ingestUrl,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify(payload)
      });
    } else {
      fetch(CONFIG.ingestUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), mode: 'cors'
      }).catch(function () {});
    }
    sentCount += batch.length;
    updatePill();
  }

  const pill = document.createElement('div');
  pill.id = '__zx_barrage_pill__';
  pill.style.cssText = 'position:fixed;top:14px;right:14px;z-index:2147483647;display:flex;align-items:center;gap:6px;background:rgba(15,23,42,.92);color:#e2e8f0;border:1px solid #3b82f6;border-radius:999px;padding:5px 10px 5px 12px;font:12px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.38);backdrop-filter:blur(6px)';

  const statusSpan = document.createElement('span');
  const btnPick = document.createElement('button');
  const btnPause = document.createElement('button');
  const btnReset = document.createElement('button');
  [btnPick, btnPause, btnReset].forEach(function (b) {
    b.type = 'button';
    b.style.cssText = 'cursor:pointer;border:1px solid rgba(148,163,184,.35);background:rgba(255,255,255,.08);color:#f8fafc;border-radius:999px;padding:2px 8px;font-size:11px';
  });
  btnPick.textContent = '🎯 选区';
  btnReset.textContent = '重置';

  function updatePill() {
    const modeTag = resolveLockedContainer(document) ? '已锁区' : (lastAutoContainer ? '嗅探中' : '自动');
    statusSpan.textContent = '${safeBrand} · ' + detectPlatform() + ' [' + modeTag + '] · ' + (paused ? '已暂停' : '已采 ' + sentCount + ' 条');
    btnPause.textContent = paused ? '▶ 继续' : '⏸ 暂停';
    btnPick.style.background = picking ? '#2563eb' : 'rgba(255,255,255,.08)';
  }

  function enablePicker() {
    picking = !picking;
    updatePill();
    document.body.style.cursor = picking ? 'crosshair' : '';
    if (!picking && hoverBox) { hoverBox.style.outline = ''; hoverBox = null; }
  }

  btnPick.onclick = enablePicker;
  btnPause.onclick = function () { paused = !paused; updatePill(); };
  btnReset.onclick = function () {
    lockedEl = null;
    try { localStorage.removeItem(LOCK_KEY); } catch (e) {}
    updatePill();
  };

  pill.appendChild(statusSpan);
  pill.appendChild(btnPick);
  pill.appendChild(btnPause);
  pill.appendChild(btnReset);
  if (document.body) { document.body.appendChild(pill); updatePill(); }

  document.addEventListener('mouseover', function (e) {
    if (!picking) return;
    if (e.target && e.target.closest && e.target.closest('#__zx_barrage_pill__')) return;
    if (hoverBox) hoverBox.style.outline = '';
    const box = findChatContainerAncestor(e.target);
    if (box) { box.style.outline = '2px dashed #3b82f6'; hoverBox = box; }
  }, true);

  document.addEventListener('click', function (e) {
    if (!picking) return;
    if (e.target && e.target.closest && e.target.closest('#__zx_barrage_pill__')) return;
    e.preventDefault();
    e.stopPropagation();
    if (hoverBox) { hoverBox.style.outline = ''; hoverBox = null; }
    const container = findChatContainerAncestor(e.target);
    if (container) {
      lockedEl = container;
      const sel = buildSelectorPath(container);
      try { if (sel) localStorage.setItem(LOCK_KEY, sel); } catch (err) {}
      container.style.outline = '2px solid #10b981';
      setTimeout(function () { if (container) container.style.outline = ''; }, 900);
    }
    picking = false;
    document.body.style.cursor = '';
    updatePill();
  }, true);

  const SELECTORS = [
    '.webcast-chatroom___items', '.webcast-chatroom___list', '.webcast-chatroom___item',
    '.chat-history-list', '[class*="chat-list"]', '[class*="comment-list"]',
    '[class*="barrage"]', '[class*="danmu"]', '[class*="chat-item"]',
    '[role="log"]', '#chat-items', '[data-e2e="live-chat"]'
  ];

  function attachObserver(doc) {
    if (!doc || !doc.body || observedDocs.has(doc)) return;
    observedDocs.add(doc);
    const observer = new MutationObserver((muts) => {
      if (paused) return;
      for (const m of muts) {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1) continue;
          if (isLikelyChatNode(n)) parseDomNode(n);
        }
      }
    });
    observer.observe(doc.body, { childList: true, subtree: true });
  }

  attachObserver(document);
  // 穿透同源 iframe（部分商家中控台将聊天流放在子框架中）
  setInterval(() => {
    try {
      const frames = document.querySelectorAll('iframe');
      for (const fr of frames) {
        try { if (fr.contentDocument && fr.contentDocument.body) attachObserver(fr.contentDocument); } catch (e) {}
      }
    } catch (e) {}
  }, 3000);

  setInterval(() => {
    if (paused || !queue.length) return;
    const batch = queue.splice(0, 30);
    postBatch(batch);
  }, CONFIG.flushMs);

  console.log('[${safeBrand}] 多平台弹幕伴侣 v2.0 已启动，目标任务：' + CONFIG.taskId);
})();
`;
}

/* ---------------- 零依赖 PKZIP (STORE) 压缩 + Chrome MV3 扩展生成 ---------------- */

const CRC32_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  const dosDate = (((Math.max(1980, now.getFullYear()) - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

  for (const entry of entries) {
    const nameBuf = Buffer.from(String(entry.name), 'utf8');
    const dataBuf = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(String(entry.data || ''), 'utf8');
    const crc = crc32(dataBuf);

    const localHdr = Buffer.allocUnsafe(30);
    localHdr.writeUInt32LE(0x04034b50, 0);
    localHdr.writeUInt16LE(20, 4);
    localHdr.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHdr.writeUInt16LE(0, 8);      // compression method = 0 (STORE)
    localHdr.writeUInt16LE(dosTime, 10);
    localHdr.writeUInt16LE(dosDate, 12);
    localHdr.writeUInt32LE(crc, 14);
    localHdr.writeUInt32LE(dataBuf.length, 18);
    localHdr.writeUInt32LE(dataBuf.length, 22);
    localHdr.writeUInt16LE(nameBuf.length, 26);
    localHdr.writeUInt16LE(0, 28);
    localParts.push(localHdr, nameBuf, dataBuf);

    const centralHdr = Buffer.allocUnsafe(46);
    centralHdr.writeUInt32LE(0x02014b50, 0);
    centralHdr.writeUInt16LE(20, 4);
    centralHdr.writeUInt16LE(20, 6);
    centralHdr.writeUInt16LE(0x0800, 8);
    centralHdr.writeUInt16LE(0, 10);
    centralHdr.writeUInt16LE(dosTime, 12);
    centralHdr.writeUInt16LE(dosDate, 14);
    centralHdr.writeUInt32LE(crc, 16);
    centralHdr.writeUInt32LE(dataBuf.length, 20);
    centralHdr.writeUInt32LE(dataBuf.length, 24);
    centralHdr.writeUInt16LE(nameBuf.length, 28);
    centralHdr.writeUInt16LE(0, 30);
    centralHdr.writeUInt16LE(0, 32);
    centralHdr.writeUInt16LE(0, 34);
    centralHdr.writeUInt16LE(0, 36);
    centralHdr.writeUInt32LE(0, 38);
    centralHdr.writeUInt32LE(offset, 42);
    centralParts.push(centralHdr, nameBuf);

    offset += localHdr.length + nameBuf.length + dataBuf.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.allocUnsafe(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function renderChromeExtensionFiles({ ingestUrl, collectorToken, taskId, brandName = '智讯云播' }) {
  const safeBrand = String(brandName || '智讯云播').replace(/["\\]/g, '');
  let hostPerm = 'https://*/*';
  try {
    const u = new URL(ingestUrl);
    hostPerm = `${u.protocol}//${u.host}/*`;
  } catch (e) {}

  const manifest = {
    manifest_version: 3,
    name: `${safeBrand} · 弹幕伴侣扩展（电脑浏览器）`,
    version: '2.0.0',
    description: '在电脑浏览器直播间网页采集弹幕并回传（快手等平台的电脑伴侣模式；是否采到以已采条数为准）',
    permissions: ['storage'],
    host_permissions: Array.from(new Set([...COMPANION_MATCH_URLS, hostPerm, 'http://*/*'])),
    background: { service_worker: 'background.js' },
    action: { default_popup: 'popup.html', default_title: `${safeBrand}弹幕采集` },
    content_scripts: [{
      matches: COMPANION_MATCH_URLS,
      js: ['content.js'],
      run_at: 'document_idle',
      all_frames: true,
    }],
  };

  const backgroundJs = `'use strict';
const DEFAULT_CFG = {
  ingestUrl: ${JSON.stringify(String(ingestUrl || ''))},
  collectorToken: ${JSON.stringify(String(collectorToken || ''))},
  taskId: ${JSON.stringify(String(taskId || ''))},
  sentTotal: 0,
  lastError: '',
  lastAt: ''
};

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(['taskId'], (cur) => {
    if (!cur || !cur.taskId) chrome.storage.local.set(DEFAULT_CFG);
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.type !== 'BARRAGE_BATCH') return;
  const targetUrl = msg.ingestUrl || DEFAULT_CFG.ingestUrl;
  fetch(targetUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(msg.payload || {})
  })
    .then((r) => r.json().catch(() => ({ ok: r.ok })).then((data) => ({ ok: r.ok, status: r.status, data })))
    .then((res) => {
      const count = (msg.payload && Array.isArray(msg.payload.events)) ? msg.payload.events.length : 0;
      chrome.storage.local.get(['sentTotal'], (cur) => {
        chrome.storage.local.set({
          sentTotal: Number((cur && cur.sentTotal) || 0) + (res.ok ? count : 0),
          lastError: res.ok ? '' : ('HTTP ' + res.status),
          lastAt: new Date().toLocaleTimeString()
        });
      });
      sendResponse(res);
    })
    .catch((err) => {
      chrome.storage.local.set({ lastError: err.message || '网络异常' });
      sendResponse({ ok: false, error: err.message });
    });
  return true;
});
`;

  const contentJs = renderCompanionScript({ ingestUrl, collectorToken, taskId, brandName, extensionMode: true });

  const popupHtml = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><style>
body{width:310px;margin:0;padding:14px;font:13px/1.5 system-ui,-apple-system,sans-serif;background:#0f172a;color:#e2e8f0}
h3{margin:0 0 8px;font-size:15px}
.kv{display:flex;justify-content:space-between;font-size:12px;padding:4px 0;border-bottom:1px solid rgba(148,163,184,.16)}
label{display:block;font-size:11px;color:#94a3b8;margin:8px 0 3px}
input{width:100%;box-sizing:border-box;padding:6px 8px;border-radius:6px;border:1px solid #334155;background:#1e293b;color:#f8fafc;font-size:12px}
.row{display:flex;gap:8px;margin-top:10px}
button{flex:1;padding:7px;border:none;border-radius:6px;background:#3b82f6;color:#fff;font-weight:600;cursor:pointer}
button.alt{background:#334155}
.tip{font-size:11px;color:#94a3b8;margin-top:8px}
</style></head><body>
<h3>${safeBrand} · 弹幕扩展</h3>
<div class="kv"><span>已回传云端</span><b id="sent">0 条</b></div>
<div class="kv"><span>最近状态</span><b id="err">就绪</b></div>
<label>任务 ID (taskId)</label><input id="taskId">
<label>采集令牌 (collectorToken)</label><input id="tok">
<div class="row"><button id="save">保存配置</button><button class="alt" id="toggle">暂停/继续</button></div>
<div class="tip" id="msg">打开任意直播间网页即可自动采集；若未识别可点右上角悬浮胶囊「🎯 选区」。</div>
<script src="popup.js"></script></body></html>`;

  const popupJs = `document.addEventListener('DOMContentLoaded', () => {
  const $ = (s) => document.querySelector(s);
  chrome.storage.local.get(['taskId', 'collectorToken', 'sentTotal', 'lastError', 'lastAt', 'paused'], (d) => {
    $('#taskId').value = (d && d.taskId) || ${JSON.stringify(String(taskId || ''))};
    $('#tok').value = (d && d.collectorToken) || ${JSON.stringify(String(collectorToken || ''))};
    $('#sent').textContent = ((d && d.sentTotal) || 0) + ' 条';
    $('#err').textContent = (d && d.lastError) ? d.lastError : ((d && d.paused) ? '已暂停' : ((d && d.lastAt) ? ('正常 ' + d.lastAt) : '监听中'));
  });
  $('#save').onclick = () => {
    chrome.storage.local.set({ taskId: $('#taskId').value.trim(), collectorToken: $('#tok').value.trim() }, () => {
      $('#msg').textContent = '配置已更新，无需重启立即生效。';
    });
  };
  $('#toggle').onclick = () => {
    chrome.storage.local.get(['paused'], (d) => {
      const next = !(d && d.paused);
      chrome.storage.local.set({ paused: next }, () => {
        $('#err').textContent = next ? '已暂停' : '监听中';
      });
    });
  };
});
`;

  const readmeTxt = `${safeBrand} · 弹幕伴侣扩展（电脑浏览器）安装说明
==================================================
1. 解压本压缩包到任意文件夹（例如 D:\\zhixun-barrage-ext）；
2. 打开 Chrome 或 Edge 浏览器，地址栏输入 chrome://extensions （Edge 输入 edge://extensions）；
3. 打开右上角「开发者模式」开关 -> 点击「加载已解压的扩展程序」 -> 选择刚刚解压的文件夹；
4. 用浏览器打开直播间或商家中控台网页后开始采集；是否采到以智讯云播页面显示的已采条数为准，未采到不算接通。快手请用此电脑伴侣模式。
   * 如遇平台页面改版未自动抓取，点击网页右上角悬浮胶囊「🎯 选区」点一下聊天消息区即可永久锁定该平台容器。
`;

  return [
    { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
    { name: 'background.js', data: backgroundJs },
    { name: 'content.js', data: contentJs },
    { name: 'popup.html', data: popupHtml },
    { name: 'popup.js', data: popupJs },
    { name: 'README.txt', data: readmeTxt },
  ];
}

function buildChromeExtensionZip(opts) {
  return buildZipArchive(renderChromeExtensionFiles(opts));
}

/* ================================================================== */
/* 5. BarrageHub：采集会话管理 + 去重 + 统计                          */
/* ================================================================== */

function createBarrageHub(deps = {}) {
  const collectors = new Map(); // taskId -> session state
  const onEvent = typeof deps.onEvent === 'function' ? deps.onEvent : async () => ({});
  const log = typeof deps.log === 'function' ? deps.log : () => {};
  const biliConnect = typeof deps.connectBilibili === 'function' ? deps.connectBilibili : connectBilibiliRoom;
  const douyinConnect = typeof deps.connectDouyin === 'function' ? deps.connectDouyin : connectDouyinViaSigner;
  const baseRetryMs = Math.max(20, Number(deps.baseRetryMs) || 2000);
  const maxReconnects = Math.max(0, deps.maxReconnects != null ? Number(deps.maxReconnects) : 12);

  function createSessionRecord({ tenantId, taskId, platform, roomId, shareUrl, mode }) {
    return {
      taskId: String(taskId),
      tenantId: String(tenantId || ''),
      platform: String(platform || 'douyin'),
      platformName: caps.platformName(platform) || platform,
      roomId: String(roomId || ''),
      shareUrl: String(shareUrl || ''),
      mode: String(mode || 'companion'),
      // companion 模式在伴侣/扩展真正回传事件前只是「待连接」，不能冒充已监听
      status: mode === 'companion' ? 'waiting' : 'connecting',
      startedAt: Date.now(),
      lastEventAt: 0,
      lastError: '',
      notice: '',
      online: 0,
      reconnectCount: 0,
      nextRetryAt: 0,
      manualStop: false,
      reconnectTimer: null,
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
      nickname: String(e.nickname || e.user || '直播间观众').trim().slice(0, 30) || '直播间观众',
      content: String(e.content || e.text || '').trim().slice(0, 300),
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

  async function startCollector({ tenantId, taskId, platform, roomId, shareUrl, mode = 'auto', signApiUrl = '', signApiKey = '', biliCookie = '' }) {
    const VALID_MODES = ['auto', 'native-ws', 'sign-wss', 'companion'];
    const reqMode = String(mode || 'auto').trim().toLowerCase();
    const badInput = (msg) => { const e = new Error(msg); e.statusCode = 400; e.code = 'BARRAGE_BAD_INPUT'; return e; };
    if (!VALID_MODES.includes(reqMode)) throw badInput('采集模式无效，请选「自动匹配」后重试');
    if (!String(shareUrl || '').trim() && !String(roomId || '').trim()) {
      throw badInput('请先粘贴直播间链接或分享口令，空链接不能启动弹幕采集');
    }
    stopCollector(taskId);
    let pid = caps.resolvePlatform(platform) || 'douyin';
    let resolvedRoom = String(roomId || '');
    let cleanUrl = String(shareUrl || '');
    let chosenMode = reqMode;
    let notice = '';

    if (shareUrl) {
      const parsed = await resolveShareUrl(shareUrl, pid);
      if (!parsed.ok) throw badInput(parsed.error || '未识别到有效直播间链接或房间号');
      pid = parsed.platform || pid;
      if (parsed.roomId) resolvedRoom = parsed.roomId;
      if (parsed.cleanUrl) cleanUrl = parsed.cleanUrl;
      if (chosenMode === 'auto') chosenMode = parsed.recommendedMode;
    }
    if (!String(resolvedRoom || '').trim()) {
      throw badInput('没有识别到直播间房间号，请粘贴完整的直播间分享链接或口令');
    }
    // 模式与平台对不上必须当场报错，不能默默等一个永远连不上的通道
    const pname = caps.platformName(pid) || pid;
    if (reqMode === 'native-ws' && pid !== 'bilibili') {
      throw badInput(`选的是「B站贴链接采集」，但链接是${pname}，采不到弹幕。请改选「自动匹配」${pid.startsWith('douyin') ? '或「抖音填链接采集」' : '或「电脑伴侣脚本」'}后重试`);
    }
    if (reqMode === 'sign-wss' && !pid.startsWith('douyin')) {
      throw badInput(`选的是「抖音填链接采集」，但链接是${pname}，采不到弹幕。请改选「自动匹配」${pid === 'bilibili' ? '或「B站贴链接采集」' : '或「电脑伴侣脚本」'}后重试`);
    }
    if (reqMode === 'companion' && pid === 'bilibili') {
      notice = 'B站选了电脑伴侣模式：需在电脑浏览器装伴侣/扩展才会采到；只贴链接想直接采，请改选「自动匹配」。';
    }
    if (chosenMode === 'auto' || (reqMode === 'auto' && chosenMode === 'sign-wss' && !signApiUrl)) {
      chosenMode = pid === 'bilibili' ? 'native-ws' : (pid.startsWith('douyin') && signApiUrl ? 'sign-wss' : 'companion');
      if (pid.startsWith('douyin') && !signApiUrl) {
        // 抖音自动模式无服务端签名配置时不静默降级：明说现在等的是哪条通道
        notice = '抖音自动模式：服务端未配置签名服务，已切换为等待 APP 壳内直连/电脑伴侣回传。手机上请在 APP 内开始采集，电脑上请装伴侣/扩展；已采条数大于 0 才算接通。';
      }
    }

    const sess = createSessionRecord({ tenantId, taskId, platform: pid, roomId: resolvedRoom, shareUrl: cleanUrl, mode: chosenMode });
    sess.notice = notice;
    collectors.set(taskId, sess);

    const onEvents = (evs) => ingestEvents({ tenantId, taskId, platform: pid, events: evs });

    function scheduleReconnect(reason) {
      if (sess.manualStop) return;
      if (sess.reconnectCount >= maxReconnects) {
        sess.status = 'error';
        sess.nextRetryAt = 0;
        sess.lastError = (reason ? reason + ' · ' : '') + `已达到最大重连次数 (${maxReconnects})`;
        return;
      }
      if (sess.reconnectTimer) { clearTimeout(sess.reconnectTimer); sess.reconnectTimer = null; }
      const delayMs = Math.min(30000, baseRetryMs * Math.pow(2, Math.min(4, sess.reconnectCount)));
      sess.reconnectCount += 1;
      sess.status = 'reconnecting';
      sess.nextRetryAt = Date.now() + delayMs;
      if (reason) sess.lastError = reason;
      sess.reconnectTimer = setTimeout(() => {
        sess.reconnectTimer = null;
        if (!sess.manualStop) launchWs();
      }, delayMs);
    }

    async function launchWs() {
      if (sess.manualStop) return;
      let reconnectScheduled = false;
      const onStatus = (st) => {
        if (sess.manualStop) return;
        if (st === 'running') {
          sess.status = 'running';
          sess.reconnectCount = 0;
          sess.nextRetryAt = 0;
          sess.lastError = '';
        } else if (st === 'disconnected') {
          if (!reconnectScheduled) { reconnectScheduled = true; scheduleReconnect('连接已断开'); }
        } else {
          sess.status = st;
        }
      };
      const onError = (err) => {
        if (sess.manualStop) return;
        const msg = (err && err.message) ? err.message : String(err || '链路异常');
        if (!reconnectScheduled) { reconnectScheduled = true; scheduleReconnect(msg); }
      };

      if (chosenMode === 'native-ws' && pid === 'bilibili') {
        try {
          const handle = await biliConnect({ roomId: resolvedRoom, cookie: biliCookie, onEvents, onStatus, onError });
          sess.stopFn = handle && handle.stop ? handle.stop : null;
        } catch (err) {
          if (/必须为纯数字/.test(err.message || '')) {
            sess.status = 'error';
            sess.lastError = err.message;
          } else if (!reconnectScheduled) {
            reconnectScheduled = true;
            scheduleReconnect(err.message);
          }
        }
      } else if (chosenMode === 'sign-wss') {
        try {
          const handle = await douyinConnect({
            roomId: resolvedRoom, shareUrl: cleanUrl, signApiUrl, signApiKey,
            onEvents, onStatus, onError,
          });
          sess.stopFn = handle && handle.stop ? handle.stop : null;
        } catch (err) {
          if (!signApiUrl || /未配置抖音 WSS/.test(err.message || '')) {
            sess.status = 'error';
            sess.lastError = err.message;
          } else if (!reconnectScheduled) {
            reconnectScheduled = true;
            scheduleReconnect(err.message);
          }
        }
      }
    }

    if (chosenMode === 'native-ws' && pid === 'bilibili') {
      await launchWs();
    } else if (chosenMode === 'sign-wss') {
      await launchWs();
    } else {
      // companion：等伴侣脚本/扩展回传第一批事件后 ingestEvents 会切到 running；
      // 在此之前状态是「待连接」，不冒充已监听
      sess.status = 'waiting';
    }

    return viewOf(sess);
  }

  function stopCollector(taskId) {
    const sess = collectors.get(taskId);
    if (!sess) return { ok: true, stopped: false };
    sess.manualStop = true;
    sess.nextRetryAt = 0;
    if (sess.reconnectTimer) {
      clearTimeout(sess.reconnectTimer);
      sess.reconnectTimer = null;
    }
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
      // 只有真正收到事件（running）才算已连接；waiting/connecting 均未连通
      connected: sess.status === 'running',
      online: sess.online,
      startedAt: sess.startedAt,
      lastEventAt: sess.lastEventAt,
      lastError: sess.lastError,
      notice: sess.notice || '',
      reconnectCount: sess.reconnectCount || 0,
      nextRetryAt: sess.nextRetryAt || 0,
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
  COMPANION_MATCH_URLS,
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
  buildZipArchive,
  renderChromeExtensionFiles,
  buildChromeExtensionZip,
  createBarrageHub,
};
