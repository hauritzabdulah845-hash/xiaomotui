/**
 * 智讯云播 · HTTPS 反向代理（零第三方依赖）
 * ------------------------------------------------------------
 * 作用：在公网侧终止 TLS，把请求转发给只监听本机/内网的后端服务。
 *
 *   Internet ──443/TLS──> [本模块] ──HTTP──> 127.0.0.1:8789 (server.js)
 *             80 ────────> 301 跳 HTTPS（/.well-known/acme-challenge/ 放行）
 *
 * 为什么不用 Nginx 也行：
 *   项目本身零第三方依赖，这个反代也只用 Node 内置 http/https/tls，
 *   一台装了 Node 的机器就能上线，不必额外装 Nginx。
 *   生产环境仍推荐 Nginx（见 deploy/nginx/omnigrowth.conf），两者可替换。
 *
 * 安全要点：
 *   1. 只加 X-Forwarded-* 头，后端需显式 TRUST_PROXY=1 才采信，避免伪造 IP。
 *   2. 可选 PROXY_SECRET：反代注入 X-Proxy-Secret，后端校验，防止绕过
 *      HTTPS 直连 8789 端口。
 *   3. HSTS / nosniff / SAMEORIGIN / Referrer-Policy 默认下发。
 *   4. 证书文件变更后自动重载（默认每 10 分钟检查 mtime），续期不用重启。
 */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VERSION = '1.0.0';
const ACME_PREFIX = '/.well-known/acme-challenge/';

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'SAMEORIGIN',
  'referrer-policy': 'strict-origin-when-cross-origin',
  // ⚠️ microphone 必须放行同源 (self)：音色复刻录音、真人插话避让都要 getUserMedia。
  // 写成 microphone=() 会在策略层直接拒绝（NotAllowedError: Permission denied），
  // 系统权限和壳的 onPermissionRequest 都救不了（2026-12-06 线上实测踩坑）。
  'permissions-policy': 'geolocation=(), microphone=(self), camera=()'
};

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade'
]);

/* ------------------------------------------------------------------ */
/* 配置                                                                */
/* ------------------------------------------------------------------ */

function resolveConfig(over = {}) {
  const env = process.env;
  const num = (v, d) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? n : d;
  };
  const cfg = {
    root: ROOT,
    cert: env.HTTPS_CERT || path.join(ROOT, 'deploy', 'cert', 'fullchain.pem'),
    key: env.HTTPS_KEY || path.join(ROOT, 'deploy', 'cert', 'privkey.pem'),
    httpsPort: num(env.HTTPS_PORT, 443),
    httpPort: num(env.HTTP_PORT, 80),
    bind: env.PROXY_BIND || '0.0.0.0',
    upstream: env.UPSTREAM || 'http://127.0.0.1:8789',
    acmeDir: env.ACME_DIR || path.join(ROOT, 'deploy', 'acme'),
    accessLog: env.PROXY_ACCESS_LOG || '',
    logAll: env.PROXY_LOG_ALL === '1',
    maxBody: num(env.PROXY_MAX_BODY, 8 * 1024 * 1024),
    timeout: num(env.PROXY_TIMEOUT, 60000),
    secret: env.PROXY_SECRET || '',
    hstsMaxAge: num(env.HSTS_MAX_AGE, 31536000),
    redirect: env.HTTPS_REDIRECT !== '0',
    certReloadMs: num(env.PROXY_CERT_RELOAD_MS, 10 * 60 * 1000),
    insecureUpstream: env.UPSTREAM_INSECURE === '1'
  };
  Object.assign(cfg, over);
  const u = new URL(cfg.upstream);
  cfg.upstreamUrl = u;
  cfg.upstreamModule = u.protocol === 'https:' ? https : http;
  cfg.upstreamHost = u.host;
  return cfg;
}

/* ------------------------------------------------------------------ */
/* 日志                                                                */
/* ------------------------------------------------------------------ */

function makeLogger(cfg) {
  let stream = null;
  if (cfg.accessLog) {
    try {
      fs.mkdirSync(path.dirname(cfg.accessLog), { recursive: true });
      stream = fs.createWriteStream(cfg.accessLog, { flags: 'a' });
    } catch (e) {
      console.error('[proxy] 访问日志无法写入，改为仅输出到控制台：' + e.message);
    }
  }
  return function log(entry) {
    if (!cfg.logAll && entry.status < 400) return;
    const line = JSON.stringify(entry);
    if (stream) stream.write(line + '\n');
    else console.log('[proxy] ' + line);
  };
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */

const clientIp = (req) => String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');

function sanitizeHeaders(headers) {
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    const key = k.toLowerCase();
    if (HOP_BY_HOP.has(key)) continue;
    if (key.startsWith('x-forwarded-') || key === 'x-real-ip' || key === 'x-proxy-secret') continue;
    out[key] = v;
  }
  return out;
}

function sendSimple(res, status, title, detail) {
  const body = '<!doctype html><meta charset="utf-8"><title>' + status + ' ' + title + '</title>' +
    '<style>body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#f5f7fb;color:#182337;' +
    'display:grid;place-items:center;height:100vh;margin:0}.b{background:#fff;border:1px solid #e4e9f3;' +
    'border-radius:16px;padding:32px 40px;box-shadow:0 12px 34px rgba(30,50,100,.1);text-align:center}' +
    'h1{font-size:20px;margin:0 0 8px}p{color:#66748d;font-size:13px;margin:0}</style>' +
    '<div class="b"><h1>' + status + ' ' + title + '</h1><p>' + String(detail || '').replace(/[<>&]/g, '') + '</p></div>';
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

/* ------------------------------------------------------------------ */
/* 证书                                                                */
/* ------------------------------------------------------------------ */

function loadCert(cfg) {
  if (!fs.existsSync(cfg.cert)) throw new Error('证书文件不存在：' + cfg.cert);
  if (!fs.existsSync(cfg.key)) throw new Error('私钥文件不存在：' + cfg.key);
  return { cert: fs.readFileSync(cfg.cert), key: fs.readFileSync(cfg.key) };
}

function certInfo(cfg) {
  try {
    const pem = fs.readFileSync(cfg.cert, 'utf8');
    const x = new (require('crypto').X509Certificate)(pem);
    return { subject: x.subject, validTo: x.validTo, validFrom: x.validFrom, fingerprint: x.fingerprint256 };
  } catch (e) {
    return { error: e.message };
  }
}

/* ------------------------------------------------------------------ */
/* ACME HTTP-01（证书续期用，走 80 端口明文）                            */
/* ------------------------------------------------------------------ */

function serveAcme(cfg, req, res) {
  const name = decodeURIComponent(req.url.slice(ACME_PREFIX.length)).replace(/\?.*$/, '');
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(name) || name.includes('..')) {
    res.writeHead(400, { 'Content-Type': 'text/plain' });
    return res.end('bad token');
  }
  const fp = path.join(cfg.acmeDir, name);
  if (!fp.startsWith(cfg.acmeDir)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    return res.end('forbidden');
  }
  fs.readFile(fp, (err, buf) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('not found');
    }
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
    res.end(buf);
  });
}

/* ------------------------------------------------------------------ */
/* 转发                                                                */
/* ------------------------------------------------------------------ */

function buildUpstreamOptions(cfg, req, isUpgrade) {
  const headers = sanitizeHeaders(req.headers);
  headers['host'] = cfg.upstreamHost;

  const prior = String(req.headers['x-forwarded-for'] || '').trim();
  const ip = clientIp(req);
  headers['x-forwarded-for'] = prior ? prior + ', ' + ip : ip;
  headers['x-forwarded-proto'] = 'https';
  headers['x-forwarded-host'] = req.headers.host || '';
  headers['x-forwarded-port'] = String(cfg.httpsPort);
  headers['x-real-ip'] = ip;
  if (cfg.secret) headers['x-proxy-secret'] = cfg.secret;

  if (isUpgrade) {
    headers['connection'] = 'Upgrade';
    headers['upgrade'] = req.headers.upgrade || '';
  }

  return {
    protocol: cfg.upstreamUrl.protocol,
    hostname: cfg.upstreamUrl.hostname,
    port: cfg.upstreamUrl.port || (cfg.upstreamUrl.protocol === 'https:' ? 443 : 80),
    method: req.method,
    path: req.url,
    headers,
    agent: cfg.upstreamAgent,
    rejectUnauthorized: !cfg.insecureUpstream
  };
}

function handleRequest(cfg, log, req, res) {
  const started = Date.now();
  const ip = clientIp(req);

  let finished = false;
  const done = (status, bytes) => {
    if (finished) return;
    finished = true;
    log({
      ts: new Date().toISOString(),
      ip, method: req.method, path: req.url, status,
      ms: Date.now() - started, bytes: bytes || 0,
      ua: String(req.headers['user-agent'] || '').slice(0, 120)
    });
  };

  // 请求体大小限制
  let received = 0;
  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > cfg.maxBody) {
      sendSimple(res, 413, 'Payload Too Large', '请求体超过 ' + Math.round(cfg.maxBody / 1024 / 1024) + ' MB 限制');
      req.destroy();
      done(413, 0);
    }
  });

  let preq;
  try {
    preq = cfg.upstreamModule.request(buildUpstreamOptions(cfg, req, false));
  } catch (e) {
    sendSimple(res, 502, 'Bad Gateway', '无法连接后端服务');
    return done(502, 0);
  }

  let timedOut = false;
  preq.setTimeout(cfg.timeout, () => {
    timedOut = true;
    preq.destroy(new Error('upstream timeout'));
  });

  preq.on('response', (pres) => {
    const headers = {};
    for (const [k, v] of Object.entries(pres.headers)) {
      const key = k.toLowerCase();
      if (key === 'connection' || key === 'keep-alive' || key === 'transfer-encoding') continue;
      headers[key] = v;
    }
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) {
      if (!headers[k]) headers[k] = v;
    }
    if (cfg.hstsMaxAge > 0 && !headers['strict-transport-security']) {
      headers['strict-transport-security'] = 'max-age=' + cfg.hstsMaxAge + '; includeSubDomains';
    }
    res.writeHead(pres.statusCode || 502, headers);
    let bytes = 0;
    pres.on('data', (c) => { bytes += c.length; });
    pres.on('end', () => done(pres.statusCode || 502, bytes));
    pres.on('error', () => done(pres.statusCode || 502, bytes));
    pres.pipe(res);
  });

  preq.on('error', (e) => {
    if (res.headersSent) {
      res.destroy();
      return done(timedOut ? 504 : 502, 0);
    }
    if (timedOut) sendSimple(res, 504, 'Gateway Timeout', '后端响应超时（' + cfg.timeout + 'ms）');
    else sendSimple(res, 502, 'Bad Gateway', '后端服务未启动？' + (e.code ? ' [' + e.code + ']' : ''));
    done(timedOut ? 504 : 502, 0);
  });

  res.on('close', () => { if (!res.writableFinished) preq.destroy(); });
  req.pipe(preq);
}

function handleUpgrade(cfg, req, socket, head) {
  const preq = cfg.upstreamModule.request(buildUpstreamOptions(cfg, req, true));
  preq.on('upgrade', (pres, psocket, phead) => {
    const lines = ['HTTP/1.1 101 Switching Protocols'];
    for (let i = 0; i < pres.rawHeaders.length; i += 2) {
      lines.push(pres.rawHeaders[i] + ': ' + pres.rawHeaders[i + 1]);
    }
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    if (phead && phead.length) socket.unshift(phead);
    psocket.pipe(socket);
    socket.pipe(psocket);
    const kill = () => { psocket.destroy(); socket.destroy(); };
    socket.on('error', kill); psocket.on('error', kill);
    socket.on('close', kill); psocket.on('close', kill);
  });
  preq.on('response', (pres) => {
    // 后端拒绝升级：原样回传
    const lines = ['HTTP/1.1 ' + pres.statusCode + ' ' + (pres.statusMessage || '')];
    for (let i = 0; i < pres.rawHeaders.length; i += 2) {
      lines.push(pres.rawHeaders[i] + ': ' + pres.rawHeaders[i + 1]);
    }
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    pres.pipe(socket);
  });
  preq.on('error', () => socket.destroy());
  preq.setTimeout(cfg.timeout, () => preq.destroy(new Error('upgrade timeout')));
  if (head && head.length) preq.write(head);
  preq.end();
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

function createProxy(over = {}) {
  const cfg = resolveConfig(over);
  const log = makeLogger(cfg);
  const servers = [];
  let reloadTimer = null;
  let lastMtime = 0;

  const tlsOpts = loadCert(cfg);
  lastMtime = Math.max(fs.statSync(cfg.cert).mtimeMs, fs.statSync(cfg.key).mtimeMs);

  const httpsServer = https.createServer({
    key: tlsOpts.key,
    cert: tlsOpts.cert,
    minVersion: 'TLSv1.2',
    // 老客户端兼容交给 OpenSSL 默认套件，不主动降级
    honorCipherOrder: false
  }, (req, res) => {
    const p = req.url.split('?')[0];
    if (p === '/__proxy/health') {
      const body = JSON.stringify({
        ok: true, proxy: VERSION, upstream: cfg.upstream,
        cert: certInfo(cfg), ts: new Date().toISOString()
      });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(body);
    }
    if (p.startsWith(ACME_PREFIX)) return serveAcme(cfg, req, res);
    return handleRequest(cfg, log, req, res);
  });
  httpsServer.on('upgrade', (req, socket, head) => handleUpgrade(cfg, req, socket, head));
  httpsServer.on('tlsClientError', (e) => {
    // 扫描器/证书不匹配很常见，别刷屏，只在调试时看
    if (process.env.PROXY_DEBUG_TLS === '1') console.warn('[proxy] TLS 握手失败：' + e.message);
  });

  const httpServer = http.createServer((req, res) => {
    const p = req.url.split('?')[0];
    if (p.startsWith(ACME_PREFIX)) return serveAcme(cfg, req, res);
    if (p === '/__proxy/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ ok: true, proxy: VERSION, https: cfg.httpsPort }));
    }
    if (!cfg.redirect) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('请使用 HTTPS 访问');
    }
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    const port = cfg.httpsPort === 443 ? '' : ':' + cfg.httpsPort;
    res.writeHead(301, { Location: 'https://' + host + port + req.url, 'Cache-Control': 'no-store' });
    res.end();
  });

  // 证书变更自动重载
  if (cfg.certReloadMs > 0) {
    reloadTimer = setInterval(() => {
      try {
        const m = Math.max(fs.statSync(cfg.cert).mtimeMs, fs.statSync(cfg.key).mtimeMs);
        if (m === lastMtime) return;
        const next = loadCert(cfg);
        httpsServer.setSecureContext(next);
        lastMtime = m;
        console.log('[proxy] 证书已更新并热重载：' + cfg.cert);
      } catch (e) {
        console.warn('[proxy] 证书重载失败，继续使用旧证书：' + e.message);
      }
    }, cfg.certReloadMs);
    reloadTimer.unref && reloadTimer.unref();
  }

  function listen(server, port, name) {
    return new Promise((resolve, reject) => {
      const onError = (e) => {
        if (e.code === 'EADDRINUSE') {
          return reject(new Error(name + ' 端口 ' + port + ' 已被占用。' +
            (port < 1024 ? 'Windows 上 80/443 常被 IIS / 系统服务占用，可改用 HTTPS_PORT=8443 HTTP_PORT=8080 测试。' : '')));
        }
        if (e.code === 'EACCES') {
          return reject(new Error(name + ' 端口 ' + port + ' 权限不足：绑定 1024 以下端口需要管理员/root。'));
        }
        reject(e);
      };
      server.once('error', onError);
      server.listen(port, cfg.bind, () => {
        server.removeListener('error', onError);
        server.on('error', (e) => console.error('[proxy] ' + name + ' 运行错误：' + e.message));
        resolve();
      });
    });
  }

  return {
    config: cfg,
    certInfo: () => certInfo(cfg),
    async start() {
      await listen(httpsServer, cfg.httpsPort, 'HTTPS');
      servers.push(httpsServer);
      if (cfg.httpPort > 0) {
        try {
          await listen(httpServer, cfg.httpPort, 'HTTP');
          servers.push(httpServer);
        } catch (e) {
          // 80 被占用不应阻断 HTTPS 服务
          console.warn('[proxy] ⚠ ' + e.message + '（HTTPS 仍可正常使用，HTTP→HTTPS 跳转不可用）');
        }
      }
      return this;
    },
    async close() {
      if (reloadTimer) clearInterval(reloadTimer);
      await Promise.all(servers.map(s => new Promise(r => s.close(r))));
    },
    servers
  };
}

module.exports = { createProxy, resolveConfig, certInfo, loadCert, VERSION, SECURITY_HEADERS };
