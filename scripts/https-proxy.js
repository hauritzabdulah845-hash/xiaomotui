#!/usr/bin/env node
/**
 * HTTPS 反向代理启动入口
 *   node scripts/https-proxy.js
 *   HTTPS_PORT=8443 HTTP_PORT=8080 node scripts/https-proxy.js
 *
 * 一键启动后端 + 反代请用：node scripts/start-all.js
 */
'use strict';

const fs = require('fs');
const net = require('net');
const path = require('path');
const { createProxy } = require('../lib/https-proxy');

const ROOT = path.resolve(__dirname, '..');

function checkUpstream(host, port) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); resolve(ok); };
    s.setTimeout(1200, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

(async () => {
  let proxy;
  try {
    proxy = createProxy();
  } catch (e) {
    console.error('\n[proxy] 启动失败：' + e.message);
    if (/证书|私钥/.test(e.message)) {
      console.error('\n先生成一张证书（内网/测试足够）：');
      console.error('  node scripts/gen-dev-cert.js --domains localhost,127.0.0.1');
      console.error('\n或用云厂商 / Let\'s Encrypt 签发的证书，放到：');
      console.error('  deploy/cert/fullchain.pem    （含中间证书的完整链）');
      console.error('  deploy/cert/privkey.pem      （私钥）');
      console.error('也可用环境变量指定：HTTPS_CERT=... HTTPS_KEY=...\n');
    }
    process.exit(1);
  }

  const cfg = proxy.config;
  const cert = proxy.certInfo();

  const up = cfg.upstreamUrl;
  const reachable = await checkUpstream(up.hostname, Number(up.port || 80));

  try {
    await proxy.start();
  } catch (e) {
    console.error('\n[proxy] ' + e.message + '\n');
    process.exit(1);
  }

  const sec = cfg.secret ? '已启用（X-Proxy-Secret）' : '未启用（建议 start-all.js 自动生成）';
  console.log('');
  console.log('══════════════════════════════════════════════════════');
  console.log(' 全域智营 · HTTPS 反向代理 v' + require('../lib/https-proxy').VERSION);
  console.log('══════════════════════════════════════════════════════');
  console.log(' HTTPS 监听  : ' + cfg.bind + ':' + cfg.httpsPort);
  console.log(' HTTP  监听  : ' + (cfg.httpPort > 0 ? cfg.bind + ':' + cfg.httpPort + (cfg.redirect ? '（301 → HTTPS）' : '') : '已关闭'));
  console.log(' 转发上游    : ' + cfg.upstream + (reachable ? '  ✓ 已就绪' : '  ✗ 未响应，请先启动 server.js'));
  console.log(' 证书        : ' + (cert.subject || cert.error));
  console.log(' 到期时间    : ' + (cert.validTo || '-'));
  console.log(' 代理密钥    : ' + sec);
  console.log(' HSTS        : ' + (cfg.hstsMaxAge > 0 ? 'max-age=' + cfg.hstsMaxAge : '关闭'));
  console.log(' 访问日志    : ' + (cfg.accessLog || '仅控制台（仅记录 4xx/5xx，全量设 PROXY_LOG_ALL=1）'));
  console.log(' 健康检查    : https://127.0.0.1:' + cfg.httpsPort + '/__proxy/health');
  console.log('──────────────────────────────────────────────────────');
  if (!reachable) console.log(' 提示：后端未启动时页面会返回 502，这是正常现象。');
  if (cfg.httpsPort < 1024) console.log(' 提示：绑定 ' + cfg.httpsPort + ' 端口在 Windows 上通常需要管理员权限。');
  console.log(' 停止：Ctrl+C');
  console.log('');

  const shutdown = async (sig) => {
    console.log('\n[proxy] 收到 ' + sig + '，正在关闭…');
    try { await proxy.close(); } catch (e) { /* ignore */ }
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('uncaughtException', (e) => {
    console.error('[proxy] 未捕获异常：' + (e && e.stack || e));
  });
})();
