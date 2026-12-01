#!/usr/bin/env node
/**
 * 一键启动：后端 + HTTPS 反向代理
 *   node scripts/start-all.js
 *   HTTPS_PORT=8443 HTTP_PORT=8080 node scripts/start-all.js
 *
 * 做的事：
 *   1. 读取/生成 data/.proxy-secret（反代与后端共享，防止绕过 HTTPS 直连 8787）
 *   2. 检查证书，没有就生成一张本机自签证书（生产请自行替换为正式证书）
 *   3. 以 HOST=127.0.0.1 启动 server.js（只允许本机反代访问）
 *   4. 健康检查通过后，启动 lib/https-proxy.js 对外提供 HTTPS
 *   5. 任一进程退出则一起退出；Ctrl+C 优雅关闭
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT || 8787);
const HTTPS_PORT = Number(process.env.HTTPS_PORT || 443);
const HTTP_PORT = Number(process.env.HTTP_PORT || 80);
const SECRET_FILE = path.join(ROOT, 'data', '.proxy-secret');
const CERT = process.env.HTTPS_CERT || path.join(ROOT, 'deploy', 'cert', 'fullchain.pem');
const KEY = process.env.HTTPS_KEY || path.join(ROOT, 'deploy', 'cert', 'privkey.pem');

const children = new Set();
let stopping = false;

function ensureSecret() {
  if (process.env.PROXY_SECRET) return process.env.PROXY_SECRET;
  try {
    const s = fs.readFileSync(SECRET_FILE, 'utf8').trim();
    if (s.length >= 16) return s;
  } catch (e) { /* 不存在则生成 */ }
  const s = crypto.randomBytes(24).toString('hex');
  fs.mkdirSync(path.dirname(SECRET_FILE), { recursive: true });
  fs.writeFileSync(SECRET_FILE, s + '\n', { mode: 0o600 });
  return s;
}

function ensureCert() {
  if (fs.existsSync(CERT) && fs.existsSync(KEY)) return true;
  console.log('[all] 未找到证书，正在生成自签证书（仅适合内网/本机测试）…');
  const r = require('child_process').spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'gen-dev-cert.js')], {
    stdio: 'inherit', cwd: ROOT
  });
  return r.status === 0 && fs.existsSync(CERT) && fs.existsSync(KEY);
}

function pipeLines(stream, prefix, isErr) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).replace(/\r$/, '');
      buf = buf.slice(i + 1);
      if (!line.trim()) continue;
      (isErr ? console.error : console.log)(prefix + line);
    }
  });
  stream.on('end', () => {
    if (buf.trim()) (isErr ? console.error : console.log)(prefix + buf.trim());
  });
}

function startChild(name, file, extraEnv) {
  const child = spawn(process.execPath, [file], {
    cwd: ROOT,
    env: Object.assign({}, process.env, extraEnv),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true
  });
  children.add(child);
  const prefix = name === 'web' ? '[web] ' : '[tls] ';
  pipeLines(child.stdout, prefix, false);
  pipeLines(child.stderr, prefix, true);
  child.on('exit', (code, signal) => {
    children.delete(child);
    if (stopping) return;
    console.error('\n[all] ' + name + ' 进程退出（code=' + code + (signal ? ', signal=' + signal : '') + '），一并停止其余进程。');
    shutdown(code || 1);
  });
  return child;
}

function shutdown(code) {
  if (stopping) return;
  stopping = true;
  for (const c of children) {
    try { c.kill(); } catch (e) { /* ignore */ }
  }
  setTimeout(() => process.exit(code == null ? 0 : code), 400);
}

function waitHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tick = () => {
      if (Date.now() > deadline) return resolve(false);
      const req = http.get({ host: '127.0.0.1', port: PORT, path: '/api/health', timeout: 1500 }, (res) => {
        res.resume();
        if (res.statusCode === 200) resolve(true);
        else setTimeout(tick, 300);
      });
      req.on('timeout', () => { req.destroy(); setTimeout(tick, 300); });
      req.on('error', () => setTimeout(tick, 300));
    };
    tick();
  });
}

(async () => {
  const secret = ensureSecret();
  if (!ensureCert()) {
    console.error('[all] 证书不可用，已中止。可手动执行：node scripts/gen-dev-cert.js');
    process.exit(1);
  }

  console.log('');
  console.log('══════════════════════════════════════════════════════');
  console.log(' 智讯云播 · 一键启动（后端 + HTTPS 反代）');
  console.log('══════════════════════════════════════════════════════');
  console.log(' 后端端口 : 127.0.0.1:' + PORT + '（仅本机，外部只能经 HTTPS 进入）');
  console.log(' 上网入口 : https://127.0.0.1:' + HTTPS_PORT + '  ← 浏览器请开这个，别开 :' + PORT);
  console.log(' 公网入口 : https://<本机IP或域名>:' + HTTPS_PORT);
  console.log(' 代理密钥 : data/.proxy-secret（后端已强制校验）');
  console.log('──────────────────────────────────────────────────────');

  startChild('web', path.join(ROOT, 'server.js'), {
    HOST: '127.0.0.1',
    PORT: String(PORT),
    HTTPS_PORT: String(HTTPS_PORT),
    PROXY_SECRET: secret,
    TRUST_PROXY: '1',
    NODE_NO_WARNINGS: '1'
  });

  const ok = await waitHealth(25000);
  if (!ok) console.error('[all] ⚠ 后端 25 秒内未就绪（可能端口被占用），仍尝试启动反代…');

  startChild('tls', path.join(ROOT, 'scripts', 'https-proxy.js'), {
    PROXY_SECRET: secret,
    HTTPS_PORT: String(HTTPS_PORT),
    HTTP_PORT: String(HTTP_PORT),
    UPSTREAM: 'http://127.0.0.1:' + PORT,
    NODE_NO_WARNINGS: '1'
  });

  console.log('\n[all] 已启动。按 Ctrl+C 停止全部。\n');
})();

process.on('SIGINT', () => {
  console.log('\n[all] 正在停止…');
  shutdown(0);
});
process.on('SIGTERM', () => shutdown(0));
process.on('uncaughtException', (e) => {
  console.error('[all] 异常：' + (e && e.stack || e));
  shutdown(1);
});
