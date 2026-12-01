/**
 * 零依赖 WebSocket 服务端（RFC 6455 子集）
 * ─────────────────────────────────────────────────────────────
 * 只用 Node 内置 http / crypto，不引第三方包。
 * 支持：握手校验、text/binary 帧、分片重组、客户端掩码、ping/pong、
 *       close、心跳超时剔除、单条消息大小上限。
 *
 * 帧编解码（encodeFrame / decodeFrames）是纯函数，单独导出供回归测试；
 * attachWS() 才碰 socket。
 */
const crypto = require('crypto');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP = { CONT: 0x0, TEXT: 0x1, BIN: 0x2, CLOSE: 0x8, PING: 0x9, PONG: 0xA };
const MAX_MESSAGE = 2 * 1024 * 1024;   // 单条消息上限 2MB，防内存打爆
const MAX_PENDING = 8 * 1024 * 1024;   // 缓冲区硬上限

/** 握手：Sec-WebSocket-Accept = base64(sha1(key + GUID)) */
function acceptKey(key) {
  return crypto.createHash('sha1').update(String(key || '') + GUID, 'binary').digest('base64');
}

/**
 * 编一帧。
 * @param {number} opcode 0x1 text / 0x2 bin / 0x8 close / 0x9 ping / 0xA pong
 * @param {Buffer|string} payload
 * @param {object} [opts] { fin:boolean, mask:boolean, maskKey:Buffer }
 */
function encodeFrame(opcode, payload, opts) {
  const o = opts || {};
  const data = Buffer.isBuffer(payload) ? payload
    : Buffer.from(String(payload == null ? '' : payload), 'utf8');
  const len = data.length;
  const mask = !!o.mask;
  const extLen = len < 126 ? 0 : (len < 65536 ? 2 : 8);
  const head = Buffer.alloc(2 + extLen + (mask ? 4 : 0));
  head[0] = (o.fin === false ? 0 : 0x80) | (opcode & 0x0f);
  head[1] = (mask ? 0x80 : 0) | (extLen === 0 ? len : (extLen === 2 ? 126 : 127));
  if (extLen === 2) head.writeUInt16BE(len, 2);
  else if (extLen === 8) head.writeBigUInt64BE(BigInt(len), 2);

  if (!mask) return Buffer.concat([head, data]);

  const key = (o.maskKey && o.maskKey.length === 4) ? o.maskKey : crypto.randomBytes(4);
  key.copy(head, 2 + extLen);
  const body = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) body[i] = data[i] ^ key[i % 4];
  return Buffer.concat([head, body]);
}

/**
 * 从累积缓冲里解出尽可能多的完整帧。
 * @returns {{frames:Array, rest:Buffer, error:string|null}}
 *   error 非空表示协议违规（超长 / 非法 opcode），调用方应直接关闭连接。
 */
function decodeFrames(buf, maxMessage) {
  const cap = Number(maxMessage) || MAX_MESSAGE;
  const frames = [];
  let off = 0;
  const src = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || '');
  while (off + 2 <= src.length) {
    const b0 = src[off], b1 = src[off + 1];
    const fin = !!(b0 & 0x80);
    const rsv = b0 & 0x70;
    const opcode = b0 & 0x0f;
    const masked = !!(b1 & 0x80);
    let len = b1 & 0x7f;
    let p = off + 2;

    if (rsv) return { frames, rest: Buffer.alloc(0), error: 'RSV 位必须为 0' };
    if (len === 126) {
      if (p + 2 > src.length) break;
      len = src.readUInt16BE(p); p += 2;
    } else if (len === 127) {
      if (p + 8 > src.length) break;
      const big = src.readBigUInt64BE(p); p += 8;
      if (big > BigInt(cap)) return { frames, rest: Buffer.alloc(0), error: 'payload 超过上限' };
      len = Number(big);
    }
    if (len > cap) return { frames, rest: Buffer.alloc(0), error: 'payload 超过上限' };

    const maskLen = masked ? 4 : 0;
    if (p + maskLen + len > src.length) break;   // 没收全，留到下一批

    let payload;
    if (masked) {
      const key = src.slice(p, p + 4);
      payload = Buffer.allocUnsafe(len);
      for (let i = 0; i < len; i++) payload[i] = src[p + 4 + i] ^ key[i % 4];
    } else {
      payload = Buffer.from(src.slice(p, p + len));
    }
    frames.push({ fin, opcode, payload, masked, len });
    off = p + maskLen + len;
  }
  return { frames, rest: src.slice(off), error: null };
}

/** 一条连接。业务层只管用 send / on / close，不碰字节。 */
class WSConn {
  constructor(req, socket, head, opts) {
    const o = opts || {};
    this.req = req;
    this.socket = socket;
    this.id = crypto.randomBytes(6).toString('hex');
    this.url = String(req.url || '');
    this.remoteAddress = req.socket && req.socket.remoteAddress;
    this.headers = req.headers || {};
    this.closed = false;
    this.ready = false;                 // 是否已完成业务层 hello
    this.meta = {};                     // 业务层挂的租户/任务信息
    this._buf = Buffer.alloc(0);
    this._frags = [];
    this._fragOpcode = 0;
    this._awaitPong = false;
    this._handlers = { message: [], close: [], error: [] };
    this._maxMessage = o.maxMessage || MAX_MESSAGE;
    this._log = o.log || (() => {});

    socket.setNoDelay && socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._fire('close'));
    socket.on('error', (e) => { this._fire('error', e); this._log('ws error: ' + e.message); });
    if (head && head.length) this._onData(head);

    // 心跳：每轮先检查上一轮 pong，再发新 ping；两次没回应就断开
    this._hbMs = o.heartbeatMs == null ? 20000 : Number(o.heartbeatMs);
    if (this._hbMs > 0) {
      this._hb = setInterval(() => {
        if (this.closed) return;
        if (this._awaitPong) { this.close(1001, '心跳超时'); return; }
        this._awaitPong = true;
        this._raw(OP.PING, Buffer.alloc(0));
      }, this._hbMs);
      if (this._hb.unref) this._hb.unref();
    }
  }

  on(ev, fn) { if (this._handlers[ev]) this._handlers[ev].push(fn); return this; }
  _fire(ev, arg) { for (const fn of this._handlers[ev] || []) { try { fn(arg, this); } catch (e) { this._log('handler ' + ev + ': ' + e.message); } } }

  _raw(opcode, payload, fin) {
    if (this.closed || !this.socket.writable) return false;
    try { this.socket.write(encodeFrame(opcode, payload, { fin })); return true; }
    catch (e) { this._log('write: ' + e.message); this.terminate(); return false; }
  }

  /** 发业务 JSON 帧 */
  send(obj) {
    const s = typeof obj === 'string' ? obj : JSON.stringify(obj);
    return this._raw(OP.TEXT, Buffer.from(s, 'utf8'));
  }

  /** 原始字符串（测试用） */
  sendText(s) { return this._raw(OP.TEXT, Buffer.from(s, 'utf8')); }

  close(code, reason) {
    if (this.closed) return;
    const c = Number(code) || 1000;
    const body = Buffer.alloc(2 + Buffer.byteLength(String(reason || '')));
    body.writeUInt16BE(c, 0);
    body.write(String(reason || ''), 2, 'utf8');
    this._raw(OP.CLOSE, body);
    this.closed = true;
    this._clear();
    try { this.socket.end(); } catch (e) { /* ignore */ }
    this._fire('close');
  }

  terminate() {
    if (this.closed) return;
    this.closed = true;
    this._clear();
    try { this.socket.destroy(); } catch (e) { /* ignore */ }
    this._fire('close');
  }

  _clear() { if (this._hb) { clearInterval(this._hb); this._hb = null; } }

  _onData(chunk) {
    if (this.closed) return;
    this._buf = Buffer.concat([this._buf, chunk]);
    if (this._buf.length > MAX_PENDING) { this.close(1009, '缓冲区超限'); return; }
    const r = decodeFrames(this._buf, this._maxMessage);
    this._buf = r.rest;
    if (r.error) { this.close(1002, r.error); return; }
    for (const f of r.frames) {
      if (this.closed) return;
      this._handleFrame(f);
    }
  }

  _handleFrame(f) {
    switch (f.opcode) {
      case OP.PING:
        this._raw(OP.PONG, f.payload.slice(0, 125));
        return;
      case OP.PONG:
        this._awaitPong = false;
        return;
      case OP.CLOSE: {
        let code = 1000, reason = '';
        if (f.payload.length >= 2) {
          code = f.payload.readUInt16BE(0);
          reason = f.payload.slice(2).toString('utf8').slice(0, 120);
        }
        if (!this.closed) {
          this.closed = true; this._clear();
          this._raw(OP.CLOSE, f.payload.slice(0, 125));
          try { this.socket.end(); } catch (e) { /* ignore */ }
          this._fire('close');
        }
        this._log('closed by peer: ' + code + ' ' + reason);
        return;
      }
      case OP.TEXT:
      case OP.BIN:
      case OP.CONT: {
        // 客户端发来的帧必须带掩码
        if (!f.masked) { this.close(1002, '客户端帧必须掩码'); return; }
        if (f.opcode === OP.CONT) {
          if (!this._fragOpcode) { this.close(1002, '非法的 continuation'); return; }
          this._frags.push(f.payload);
        } else {
          if (this._fragOpcode) { this.close(1002, '分片未结束又开新消息'); return; }
          this._fragOpcode = f.opcode;
          this._frags = [f.payload];
        }
        const total = this._frags.reduce((n, b) => n + b.length, 0);
        if (total > this._maxMessage) { this.close(1009, '消息超过上限'); return; }
        if (!f.fin) return;                       // 还有后续分片
        const msg = Buffer.concat(this._frags);
        const opcode = this._fragOpcode;
        this._frags = []; this._fragOpcode = 0;
        if (opcode === OP.TEXT) this._fire('message', msg.toString('utf8'));
        else this._fire('message', msg);          // binary 原样交给业务层
        return;
      }
      default:
        this.close(1002, '未知 opcode ' + f.opcode);
    }
  }
}

/**
 * 挂到 http.Server 的 upgrade 事件。
 * @param {http.Server} server
 * @param {object} opts
 *   path            只接受这个路径（默认 /ws/live）
 *   secret          可选：要求 x-proxy-secret 匹配（与 HTTP 入口一致）
 *   onConnection    (conn, req) => void
 *   heartbeatMs     0 关闭心跳
 *   log             (s) => void
 *   reject          (req) => string|null  额外拒绝原因
 */
function attachWS(server, opts) {
  const o = opts || {};
  const path = o.path || '/ws/live';
  const rejectUpgrade = (socket, status, text) => {
    try {
      socket.write('HTTP/1.1 ' + status + ' ' + text + '\r\n' +
        'Connection: close\r\nContent-Type: text/plain; charset=utf-8\r\n' +
        'Content-Length: ' + Buffer.byteLength(text) + '\r\n\r\n' + text);
      socket.destroy();
    } catch (e) { /* ignore */ }
  };

  server.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url || '/', 'http://localhost');
    if (u.pathname !== path) return rejectUpgrade(socket, 404, 'Not Found');
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') return rejectUpgrade(socket, 400, 'Bad Request');
    if (String(req.headers['sec-websocket-version'] || '') !== '13') return rejectUpgrade(socket, 426, 'Upgrade Required');
    const key = String(req.headers['sec-websocket-key'] || '');
    if (!/^[A-Za-z0-9+/]{22}==$/.test(key)) return rejectUpgrade(socket, 400, 'Bad Request');
    if (o.secret && req.headers['x-proxy-secret'] !== o.secret) return rejectUpgrade(socket, 403, 'Forbidden');
    if (o.reject) { const why = o.reject(req, u); if (why) return rejectUpgrade(socket, 403, why); }

    const accept = acceptKey(key);
    let hdr = 'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n';
    const proto = String(req.headers['sec-websocket-protocol'] || '').split(',')[0].trim();
    if (proto && o.protocol && proto === o.protocol) hdr += 'Sec-WebSocket-Protocol: ' + o.protocol + '\r\n';
    hdr += '\r\n';
    try { socket.write(hdr); } catch (e) { socket.destroy(); return; }

    const conn = new WSConn(req, socket, head, o);
    if (o.onConnection) { try { o.onConnection(conn, req, u); } catch (e) { o.log && o.log('onConnection: ' + e.message); conn.terminate(); } }
  });

  return server;
}

module.exports = {
  GUID, OP, MAX_MESSAGE,
  acceptKey, encodeFrame, decodeFrames, WSConn, attachWS,
};
