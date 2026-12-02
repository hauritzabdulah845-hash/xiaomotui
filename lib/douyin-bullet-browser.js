'use strict';
/**
 * 抖音直播弹幕采集（浏览器内核：真实 Chrome 打开直播间页，CDP 旁观弹幕 WSS 帧）
 * ─────────────────────────────────────────────────────────────
 * 原理：页面自己完成签名/Cookie/指纹，我们只通过 CDP 监听 Network.webSocketFrameReceived，
 * 不改写页面逻辑。抖音改签名算法时页面自动跟随，这是目前最稳的一条路（DyHub 同款）。
 * 代价：需要一台能跑 Chrome/Chromium 的机器（服务器装 chromium 即可），每个直播间一个浏览器进程。
 *
 * ⚠️ 风险同轻量内核：私有协议采集，账号有风控/封禁风险；只读不发，默认关闭，任务手动开启。
 *
 * Chrome 路径解析顺序：opts.chromePath > 环境变量 CHROME_PATH > 常见安装路径自动探测。
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');
const bullet = require('./douyin-bullet');

function findChrome(explicit) {
  const candidates = [];
  if (explicit) candidates.push(explicit);
  if (process.env.CHROME_PATH) candidates.push(process.env.CHROME_PATH);
  candidates.push(
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome',
  );
  // Playwright 缓存（开发/联调环境常见）
  try {
    const base = path.join(os.homedir(), '.cache', 'ms-playwright');
    for (const d of fs.readdirSync(base)) {
      if (d.startsWith('chromium-')) candidates.push(path.join(base, d, 'chrome-linux64', 'chrome'));
    }
  } catch (e) { /* 没有就跳过 */ }
  for (const c of candidates) { try { if (c && fs.existsSync(c)) return c; } catch (e) {} }
  return '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 启动浏览器内核采集器。
 * @param {object} opts { webRid, chromePath, onEvent(ev), onStatus(s), reconnect }
 * @returns {{ stop():void, stats:object }}
 */
function startBrowserCollector(opts) {
  const o = opts || {};
  const onEvent = typeof o.onEvent === 'function' ? o.onEvent : () => {};
  const onStatus = typeof o.onStatus === 'function' ? o.onStatus : () => {};
  const stats = { frames: 0, events: 0, reconnects: 0, lastError: '', connectedAt: 0, kernel: 'browser' };
  let stopped = false;
  let proc = null;
  let ws = null;
  let retryTimer = null;
  const port = 9300 + Math.floor(Math.random() * 500);

  async function connect() {
    if (stopped) return;
    const chrome = findChrome(o.chromePath);
    if (!chrome) {
      stats.lastError = '未找到 Chrome/Chromium（请安装或在设置里填 chromePath）';
      onStatus({ state: 'error', error: stats.lastError });
      return;
    }
    try {
      onStatus({ state: 'connecting', kernel: 'browser' });
      proc = spawn(chrome, [
        '--headless=new', '--no-sandbox', '--disable-gpu', '--mute-audio',
        '--remote-debugging-port=' + port, '--remote-debugging-address=127.0.0.1',
        '--window-size=1280,800', 'about:blank',
      ], { stdio: 'ignore' });
      proc.on('exit', () => {
        if (!stopped && o.reconnect !== false) {
          stats.reconnects++;
          retryTimer = setTimeout(connect, Math.min(30000, 3000 * stats.reconnects));
        }
      });

      let targets = null;
      for (let i = 0; i < 40 && !stopped; i++) {
        try {
          const r = await fetch('http://127.0.0.1:' + port + '/json/list');
          targets = await r.json();
          if (targets && targets.find((t) => t.type === 'page')) break;
        } catch (e) { /* 等浏览器起来 */ }
        await sleep(500);
      }
      const page = targets && targets.find((t) => t.type === 'page');
      if (!page) throw new Error('Chrome 调试端口无响应');

      ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
      let id = 0;
      const pending = new Map();
      const send = (method, params) => new Promise((res) => {
        const i = ++id; pending.set(i, res);
        ws.send(JSON.stringify({ id: i, method, params: params || {} }));
      });
      ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
        if (m.method === 'Network.webSocketFrameReceived') {
          const resp = m.params && m.params.response;
          if (!resp || resp.opcode !== 2 || !resp.payloadData) return;
          stats.frames++;
          try {
            const buf = Buffer.from(resp.payloadData, 'base64');
            const { events } = bullet.decodeFrame(buf);
            for (const e of events) { stats.events++; onEvent(e); }
          } catch (e) { stats.lastError = 'decode: ' + e.message; }
        } else if (m.method === 'Network.webSocketCreated') {
          const url = m.params && m.params.url || '';
          if (url.includes('webcast/im/push')) {
            stats.connectedAt = Date.now();
            onStatus({ state: 'live', kernel: 'browser' });
          }
        }
      };
      ws.onclose = () => {
        if (!stopped && o.reconnect !== false) {
          try { if (proc) proc.kill(); } catch (e) {}
        }
      };

      await send('Page.enable');
      await send('Network.enable');
      await send('Runtime.enable');
      await send('Page.navigate', { url: 'https://live.douyin.com/' + o.webRid });
      // 无头模式需要一次点击手势触发播放器初始化，弹幕 wss 才会建立
      await sleep(4000);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 640, y: 400, button: 'left', clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 640, y: 400, button: 'left', clickCount: 1 });
    } catch (e) {
      stats.lastError = e.message;
      onStatus({ state: 'error', error: e.message });
      try { if (proc) proc.kill(); } catch (err) {}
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
      try { if (ws) ws.close(); } catch (e) {}
      try { if (proc) proc.kill(); } catch (e) {}
    },
  };
}

module.exports = { startBrowserCollector, findChrome };
