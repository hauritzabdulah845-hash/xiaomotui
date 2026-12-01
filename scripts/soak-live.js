#!/usr/bin/env node
/**
 * 直播长跑压测（签单用「8 小时不断音」证据）
 * ─────────────────────────────────────────────────────────────
 * 用法：
 *
 *   # 快速验证（2 分钟，加速 20 倍，只证明链路能扛）
 *   node scripts/soak-live.js --hours 0.03 --speed 20
 *
 *   # 真实时长压测（默认 8 小时，建议挂 nohup 放着一夜）
 *   node scripts/soak-live.js --hours 8
 *
 *   # 带干扰：每 3 分钟主动断连一次，看能不能自动续播
 *   node scripts/soak-live.js --hours 8 --chaos-kill 3 --bullets-per-min 6
 *
 * 它做的事：
 *   1. 用真实 HTTP 接口登录 → 建播控任务 → 开播（和人工点一遍完全同一条路径）
 *   2. 起一个**仿真播放器**，走真实 /ws/live 协议：ready → 收 play → 等 estMs（÷倍率）→ 回 played
 *   3. 按设定频率注入弹幕（进场/关注/点赞/提问），触发服务端插播与段末对齐
 *   4. 全程采样（下发/播完/断音/重复/丢帧/重连/心跳往返），结束后交叉核对服务端自报数字
 *   5. 出 Markdown 报告 + JSON 原始事件，可直接贴给客户 / 存档
 *
 * 设计要点：
 *   - **不改被测服务**：全程只走对外接口，压在正式链路上，结论才有意义
 *   - **仿真播放器按 estMs 走**，所以「断音」是真的按服务端下发的预计时长在等，不是拍脑袋
 *   - 断连测试用 --chaos-kill 主动 close（模拟地铁/锁屏），验证前端重连后能否续播不重播
 *   - 退出码：0 通过（A/B） / 1 待修（C/D） / 2 参数或连接失败
 *
 * 注意：--speed 只加速压测端，服务端仍按真实时间推进；倍率高到一定程度
 *       服务端的 6 秒预推水位会被压测端「瞬间播完」冲垮，出现假断音。
 *       所以 >5 倍速只用于冒烟，正式出报告请用 1 倍速。
 */
'use strict';

const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');

const metricsLib = require('../lib/soak-metrics');
const P = require('../lib/live-protocol');

const ROOT = path.resolve(__dirname, '..');

const C = process.stdout.isTTY
  ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', b: '\x1b[2m', B: '\x1b[1m', x: '\x1b[0m' }
  : { g: '', r: '', y: '', b: '', B: '', x: '' };

/* ------------------------------------------------------------------ */
/* 参数                                                                */
/* ------------------------------------------------------------------ */

function num(v, d) { const n = Number(v); return Number.isFinite(n) ? n : d; }

function parseArgs(argv) {
  const a = {
    base: process.env.SOAK_BASE || 'http://127.0.0.1:8787',
    user: process.env.SOAK_USER || 'demo',
    pass: process.env.SOAK_PASS || '123456',
    task: process.env.SOAK_TASK || '',
    hours: 8,
    speed: 1,
    bulletsPerMin: 4,
    chaosKillMin: 0,
    keepTask: false,
    out: '',
    json: '',
    quiet: false,
    maxGap: 2000,
    rttMax: 3000,
    // 不写死数字，直接引用指标库里的阈值 —— 免得两处各写一份、改了一处漏另一处
    // （真发生过：库里改成 20000，CLI 默认还是 15000，报告照样判不合格）
    reconnectMax: metricsLib.THRESHOLDS.maxReconnectMs,
    maxBulletsTotal: 0,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    const next = () => argv[++i];
    if (v === '--base') a.base = next();
    else if (v === '--user') a.user = next();
    else if (v === '--pass') a.pass = next();
    else if (v === '--task') a.task = next();
    else if (v === '--hours') a.hours = num(next(), 8);
    else if (v === '--minutes') a.hours = num(next(), 60) / 60;
    else if (v === '--seconds') a.hours = num(next(), 60) / 3600;
    else if (v === '--speed') a.speed = Math.max(0.1, num(next(), 1));
    else if (v === '--bullets-per-min') a.bulletsPerMin = Math.max(0, num(next(), 4));
    else if (v === '--bullets-total') a.maxBulletsTotal = Math.max(0, num(next(), 0));
    else if (v === '--chaos-kill') a.chaosKillMin = Math.max(0, num(next(), 0));
    else if (v === '--max-gap') a.maxGap = Math.max(0, num(next(), 2000));
    else if (v === '--rtt-max') a.rttMax = Math.max(0, num(next(), 3000));
    else if (v === '--reconnect-max') a.reconnectMax = Math.max(0, num(next(), metricsLib.THRESHOLDS.maxReconnectMs));
    else if (v === '--keep-task') a.keepTask = true;
    else if (v === '--out') a.out = next();
    else if (v === '--json') a.json = next();
    else if (v === '--quiet') a.quiet = true;
    else if (v === '--help' || v === '-h') a.help = true;
  }
  if (a.base.endsWith('/')) a.base = a.base.slice(0, -1);
  return a;
}

function printHelp() {
  console.log(`
${C.B}直播长跑压测${C.x}

  node scripts/soak-live.js [选项]

  --base <url>           被测服务（默认 http://127.0.0.1:8787）
  --user / --pass        登录账号（默认 demo / 123456）
  --task <id>            复用已有播控任务（不传则自动建一条临时任务）
  --hours <h>            压测时长，默认 8
  --minutes <m>          用分钟指定时长（写 2 就是压测 2 分钟）
  --seconds <s>          用秒指定时长（冒烟用）
  --speed <n>            播放器加速倍率，默认 1；>5 只适合冒烟
  --bullets-per-min <n>  每分钟注入多少条弹幕，默认 4；0 = 不注入
  --bullets-total <n>    弹幕总数上限，默认不限
  --chaos-kill <min>     每 N 分钟主动断连一次（测自动重连续播）
  --max-gap <ms>         断音判定阈值，默认 2000
  --rtt-max <ms>         心跳往返阈值，默认 3000
  --reconnect-max <ms>   重连耗时阈值，默认见 lib/soak-metrics.js（当前 20000）
  --keep-task            结束后不删临时任务（排障用）
  --out <file.md>        报告路径（默认 reports/soak-<时间>.md）
  --json <file.json>     原始事件路径（默认与报告同名 .json）
  --quiet                只打结果，不打进度

  退出码：0 通过 / 1 待修 / 2 参数或连接失败
`);
}

/* ------------------------------------------------------------------ */
/* HTTP 小工具（零依赖，不引任何库）                                    */
/* ------------------------------------------------------------------ */

function request(base, method, p, body, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(base + p);
    const mod = u.protocol === 'https:' ? https : http;
    const payload = body == null ? null : JSON.stringify(body);
    const opt = {
      method,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        payload ? { 'Content-Length': Buffer.byteLength(payload) } : {},
        headers || {}
      ),
    };
    if (u.protocol === 'https:') opt.rejectUnauthorized = false; // 自签证书场景
    const req = mod.request(opt, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { buf += d; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = buf ? JSON.parse(buf) : null; } catch (e) { parsed = { raw: buf }; }
        resolve({ status: res.statusCode, body: parsed });
      });
    });
    req.setTimeout(30000, () => req.destroy(new Error('HTTP 超时')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function mkApi(base) {
  let token = '';
  const call = (method, p, body) => request(base, method, p, body, token ? { Authorization: 'Bearer ' + token } : {});
  return {
    setToken(t) { token = t; },
    get token() { return token; },
    login: (username, password) => call('POST', '/api/login', { username, password }),
    action: (name, body) => call('POST', '/api/action/' + name, body || {}),
    get: (p) => call('GET', p),
    del: (p) => call('DELETE', p),
  };
}

/** 从统一响应体里取 data，非 200 就抛出带原因的错 */
function unwrap(r, what) {
  const code = r.status;
  const c = r.body && r.body.code;
  if (code !== 200 || (c && c !== 200)) {
    const msg = (r.body && r.body.msg) || ('HTTP ' + code);
    const e = new Error(what + '失败：' + msg);
    e.httpStatus = code;
    throw e;
  }
  return r.body ? r.body.data : null;
}

/* ------------------------------------------------------------------ */
/* WebSocket 客户端（Node 22+ 内置，零依赖）                            */
/* ------------------------------------------------------------------ */

/**
 * 包一层，把「协议层 ping/pong（控制帧）」和「业务层 ping/pong（JSON）」都算进心跳往返。
 * 浏览器里这两层是分开的，压测端必须都测到，否则测不出半死连接。
 */
function connectWS(url, hooks) {
  const h = hooks || {};
  return new Promise((resolve, reject) => {
    let ws;
    try {
      ws = new WebSocket(url);
    } catch (e) { reject(e); return; }
    let opened = false;
    const t0 = Date.now();
    let bizPingAt = 0;

    ws.addEventListener('open', () => { opened = true; resolve(ws); });
    ws.addEventListener('error', (e) => { if (!opened) reject(new Error('WS 连接失败：' + (e && e.message || 'unknown'))); });
    ws.addEventListener('message', (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : String(ev.data);
      let o = null;
      try { o = JSON.parse(raw); } catch (e) { return; }
      // 业务层 pong
      if (o && o.type === P.S2C.PONG && bizPingAt) {
        h.onRtt && h.onRtt(Date.now() - bizPingAt, 'biz');
        bizPingAt = 0;
      }
      h.onFrame && h.onFrame(o);
    });
    ws.addEventListener('close', (ev) => { h.onClose && h.onClose(ev, Date.now() - t0); });

    /**
     * 心跳往返只测**业务层** ping → pong。
     * 为什么不测协议层（控制帧 ping）：浏览器/Node 内置 WebSocket 会自动回 pong，
     * 这一步不经过业务代码，测出来的永远是 0~1ms，报给客户没有意义。
     * 真正能反映「链路半死」的是业务层往返：它要过服务端 handle() 才会回。
     */

    ws.__sendBizPing = () => {
      if (ws.readyState !== 1) return;
      bizPingAt = Date.now();
      ws.send(JSON.stringify({ type: P.C2S.PING }));
    };
  });
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

const BULLET_KINDS = ['welcome', 'follow', 'thumb', 'reply'];
const BULLET_QUESTIONS = ['多少钱', '有货吗', '怎么发货', '能便宜点吗', '适合什么人用', '支持退换吗'];
const NICKS = ['小雨', '阿强', 'Kevin', '老李', '橙子', '阿May', '大鹏', '圆圆'];

function ts() { return new Date().toISOString().slice(11, 19); }
function log(args, s) { if (!args.quiet) console.log(C.b + '[' + ts() + ']' + C.x + ' ' + s); }

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { printHelp(); return 0; }

  if (!['http:', 'https:'].includes(new URL(args.base).protocol)) {
    console.error('--base 必须是 http(s):// 地址');
    return 2;
  }
  const totalMs = Math.max(5, args.hours * 3600000);
  const api = mkApi(args.base);

  /* -------- 1. 连通性 -------- */
  let health;
  try {
    health = unwrap(await api.get('/api/health'), '探活');
  } catch (e) {
    console.error(C.r + '连不上被测服务：' + e.message + C.x);
    console.error('  先启动服务：node server.js    或用 --base 指向别处');
    return 2;
  }
  log(args, '被测服务在线：v' + ((health && health.version) || '?') + '  ' + args.base);

  /* -------- 2. 登录 -------- */
  let login;
  try {
    login = unwrap(await api.login(args.user, args.pass), '登录');
  } catch (e) {
    console.error(C.r + e.message + C.x);
    return 2;
  }
  api.setToken(login.token);
  log(args, '登录成功：' + args.user + '（租户 ' + ((login.tenant && login.tenant.name) || '?') + '）');

  /* -------- 3. 准备任务 -------- */
  let taskId = args.task;
  let taskName = '';
  let createdTask = false;
  if (!taskId) {
    const draft = [
      '开场：欢迎来到直播间，今天给大家讲三个重点，先点个关注不迷路。',
      '卖点一：省时间，原来要两个人盯的活，现在一个人就能盯三场。',
      '卖点二：省人力，话术、报时、互动回复全部自动，不用一直说话。',
      '卖点三：不断音，网络抖动会自动续播，不会突然没声音。',
      '促单：今天下单有优惠，想要的朋友直接点左下角小黄车。',
      '收尾：感谢大家陪伴，关注我，明天同一时间继续。',
    ].join('');
    try {
      const saved = unwrap(await api.action('saveLiveTask', { name: '压测临时任务 ' + ts(), streamText: draft }), '建任务');
      taskId = saved.item.id;
      taskName = saved.item.name;
      createdTask = true;
      log(args, '已建临时播控任务：' + taskName + '（' + saved.segments + ' 段 / ' + saved.totalSec + ' 秒一轮）');
    } catch (e) {
      console.error(C.r + e.message + C.x);
      return 2;
    }
  } else {
    const boot = unwrap(await api.get('/api/bootstrap'), '读数据');
    const t = (boot.liveTasks || []).find((x) => x.id === taskId);
    if (!t) { console.error(C.r + '任务不存在：' + taskId + C.x); return 2; }
    taskName = t.name;
    log(args, '复用任务：' + taskName);
  }

  /* -------- 4. 开播 -------- */
  try {
    const st = unwrap(await api.action('startLiveTask', { id: taskId }), '开播');
    log(args, '开播成功：' + (st.msg || ''));
  } catch (e) {
    console.error(C.r + e.message + C.x);
    if (createdTask && !args.keepTask) await api.del('/api/liveTasks/' + taskId).catch(() => {});
    return 2;
  }

  /* -------- 5. 跑仿真播放器 -------- */
  const events = [];
  // 注意：kind 最后赋值 —— extra 里也常有 kind（播报类型/弹幕类型），先写会被覆盖成 'bullet'
  const push = (kind, extra) => { events.push(Object.assign({ t: Date.now() }, extra || {}, { kind })); };

  const deadline = Date.now() + totalMs;
  const wsUrl = args.base.replace(/^http/, 'ws') + P.describe().wsPath;

  let stopped = false;
  let ws = null;
  let finished = 0;          // 主动收尾时置位，避免 onClose 触发重连
  let currentSeq = 0;
  const pendingQueue = [];   // 已收到、还没轮到的帧（和 player.html 一样是队列制）
  let playing = null;        // 正在「播」的那一条
  let playedTimer = null;
  let bulletTimer = null;
  let bulletCount = 0;
  let pingTimer = null;
  let kills = 0;
  let reconnects = 0;
  let readyFrames = 0;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** 切掉当前连接（模拟锁屏/地铁），下一轮循环会自动重连 */
  async function chaosKill() {
    if (stopped || !ws) return;
    kills++;
    push('chaos', { kills });
    log(args, C.y + '主动断连 #' + kills + '（模拟锁屏/断网）' + C.x);
    // 注意：1006 是保留码，close() 里用会抛 InvalidAccessError（被 catch 吞掉，等于没断）
    // 用应用自定义码 4000，服务端会当成正常关闭并按「全部播放器离线」进入重连宽限期
    try { ws.close(4000, 'chaos'); } catch (e) { log(args, '断连失败：' + e.message); }
    await sleep(200);
  }

  function playBullet() {
    if (stopped || !ws || ws.readyState !== 1) return;
    const kind = BULLET_KINDS[Math.floor(Math.random() * BULLET_KINDS.length)];
    const nick = NICKS[Math.floor(Math.random() * NICKS.length)];
    const o = {
      type: P.C2S.BULLET, kind, nickname: nick,
      content: kind === 'reply' ? BULLET_QUESTIONS[Math.floor(Math.random() * BULLET_QUESTIONS.length)] : '',
      genMs: kind === 'reply' ? 2500 : 0,
      time: new Date().toTimeString().slice(0, 5),
    };
    try { ws.send(JSON.stringify(o)); bulletCount++; push('bullet', { kind, nick }); } catch (e) { /* ignore */ }
  }

  /**
   * 队列泵：仿照 public/player.html 的 enqueue + startNext。
   * 一条播完立刻发 played，服务端随即推下一条；只要帧提前到，间隔就是 0。
   * 压测端不复现「边播边缓冲」的抖动，只复现队列语义 —— 这正是判定断音的口径。
   */
  function finishedDur(item) {
    return Math.max(120, Math.round((Number(item.estMs) || 3000) / args.speed));
  }

  function armPlay(item, dur) {
    const seq = Number(item.seq) || 0;
    playing = item;
    if (seq > currentSeq) currentSeq = seq;
    playedTimer = setTimeout(() => {
      playing = null;
      playedTimer = null;
      if (stopped) return;
      push('played', { seq, playedMs: dur });
      finished++;
      try {
        if (ws && ws.readyState === 1) {
          ws.send(JSON.stringify({ type: P.C2S.PLAYED, seq, itemId: item.itemId || '', playedMs: dur, reason: 'ended' }));
        }
      } catch (e) { /* ignore */ }
      if (!args.quiet && finished % 20 === 0) {
        log(args, '已播 ' + finished + ' 条 / 下发 ' + events.filter((x) => x.kind === 'play').length + ' 条');
      }
      if (Date.now() >= deadline) { stopAll(); return; }
      pump();
    }, dur);
  }

  function pump() {
    if (stopped || playing) return;
    const next = pendingQueue.shift();
    if (!next) return;
    armPlay(next, finishedDur(next));
  }

  /** 单轮连接：连上 → ready → 播到断开或到点 */
  async function runConnection() {
    const t0 = Date.now();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };

      connectWS(wsUrl, {
        onRtt: (ms, layer) => push('rtt', { ms, layer }),
        onFrame: (o) => {
          if (!o || !o.type) return;
          if (o.type === P.S2C.ERROR) {
            push('error', { code: o.code, text: o.msg });
            if (!args.quiet) console.log(C.r + '  服务端错误帧：' + (o.code || '') + ' ' + (o.msg || '') + C.x);
            return;
          }
          if (o.type === P.S2C.HELLO) {
            readyFrames++;
            push('hello', { taskId: o.taskId, status: o.status, resumed: !!o.resumed });
            if (o.resumed) push('resume', {});
            return;
          }
          if (o.type === P.S2C.PLAY) {
            const seq = Number(o.seq) || 0;
            push('play', { seq, text: String(o.text || '').slice(0, 120), itemKind: o.kind, textOnly: !!o.textOnly, url: !!o.url });
            if (!seq) return;
            // 去重口径和 player.html 完全一致：已播过 / 同名重发 / 已在队列，都忽略
            if (seq <= currentSeq) return;
            if (pendingQueue.some((x) => x.seq === seq)) return;
            pendingQueue.push(o);
            pump();
            return;
          }
          if (o.type === P.S2C.PAUSE || o.type === P.S2C.RESUME || o.type === P.S2C.CLOSE) {
            push('frame', { type: o.type });
            if (o.type === P.S2C.CLOSE) { stopAll(); }
            return;
          }
          if (o.type === P.S2C.ROOM_STATS) { push('stats', { online: o.online, played: o.played }); return; }
        },
        onClose: (ev) => {
          push('close', { code: ev && ev.code, reason: (ev && ev.reason) || '' });
          /**
           * 关键：断连时**不要**清掉播放计时器。
           * 真实播放器在断网时，已经缓冲好的音频照样播完（锁屏也一样），
           * 播完才上报 played —— 服务端据此推进。这里要是 clearTimeout，
           * 这一条就永远停在「下发未播完」，重连后还占着 playing 不放，
           * 队列泵直接卡死（实测表现：45 秒只播了 2 条）。
           */
          finish();
        },
      }).then((sock) => {
        ws = sock;
        /**
         * 重连语义和真实播放器保持一致：**正在播的那条继续播，队列不清空**。
         *   - 不清空队列：断线期间已收到的帧仍然有效，重连后接着播；
         *   - 不重置 playing：断连不影响「这一条播了多久」，回来接着播完再上报；
         *   - 服务端会重发 current（同 seq），靠下面的 seq 去重挡掉，不会重播。
         * 之前在这里清空队列 + 重置 playing，结果断连一次就凭空多一个「丢帧」和一次「序号回退」，
         * 把「自动续播正常」误判成故障 —— 这正是压测脚本最容易骗自己的地方。
         */
        if (reconnects > 0) push('reconnect', { attempt: reconnects });
        else push('open', {});
        try {
          sock.send(JSON.stringify({
            type: P.C2S.HELLO, token: api.token, taskId,
            proto: 1, ua: 'soak-live/1.0 (node)',
          }));
          // 握手后如果手上没在播、队列也空，泵一下（断线期间没帧可播时靠它接上）
          setTimeout(() => { if (!stopped) pump(); }, 600);
        } catch (e) { push('error', { text: 'ready 发送失败：' + e.message }); }
        // 业务层心跳（和播放器一致，20 秒一次），用来测半死连接
        pingTimer = setInterval(() => { try { sock.__sendBizPing(); } catch (e) { /* ignore */ } }, P.TIMING.HEARTBEAT_MS);
        if (pingTimer.unref) pingTimer.unref();
      }).catch((e) => {
        push('error', { text: 'WS 连接异常：' + e.message });
        finish();
      });

      // 兜底：连接期间到点就收
      const iv = setInterval(() => {
        if (stopped || Date.now() >= deadline) { clearInterval(iv); finish(); }
      }, 500);
      if (iv.unref) iv.unref();
      setTimeout(() => { clearInterval(iv); }, totalMs + 5000).unref?.();
    });
  }

  function stopAll() {
    if (stopped) return;
    stopped = true;
    if (playedTimer) { clearTimeout(playedTimer); playedTimer = null; }
    if (bulletTimer) { clearInterval(bulletTimer); bulletTimer = null; }
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (ws) {
      try { if (ws.__pingTimer) clearInterval(ws.__pingTimer); } catch (e) { /* ignore */ }
      try { ws.close(1000, 'soak done'); } catch (e) { /* ignore */ }
    }
  }

  // 弹幕注入
  if (args.bulletsPerMin > 0) {
    const period = Math.max(200, Math.round(60000 / args.bulletsPerMin));
    bulletTimer = setInterval(() => {
      if (args.maxBulletsTotal && bulletCount >= args.maxBulletsTotal) { clearInterval(bulletTimer); bulletTimer = null; return; }
      playBullet();
    }, period);
  }

  // 主动断连
  let chaosTimer = null;
  if (args.chaosKillMin > 0) {
    chaosTimer = setInterval(chaosKill, Math.max(5000, args.chaosKillMin * 60000));
  }

  const progress = setInterval(() => {
    if (args.quiet || stopped) return;
    const totalSec = Math.max(0, Math.ceil((deadline - Date.now()) / 1000));
    const mm = Math.floor(totalSec / 60), ss = totalSec % 60;
    const plays = events.filter((x) => x.kind === 'play').length;
    log(args, '进行中：剩余 ' + mm + 'm' + String(ss).padStart(2, '0') + 's ｜ 下发 ' + plays + ' 条 ｜ 播完 ' + finished + ' 条 ｜ 弹幕 ' + bulletCount + ' 条' +
      (kills ? ' ｜ 断连 ' + kills + ' 次' : ''));
  }, 60000);
  if (progress.unref) progress.unref();

  log(args, C.B + '压测开始：' + (totalMs / 60000).toFixed(1) + ' 分钟' + (args.speed !== 1 ? '（播放器 ' + args.speed + '× 加速）' : '') +
    '，弹幕 ' + args.bulletsPerMin + ' 条/分钟' + (args.chaosKillMin ? '，每 ' + args.chaosKillMin + ' 分钟主动断连' : '') + C.x);

  // 主循环：连上 → 播 → 断了就重连（退避与服务端一致）
  let attempt = 0;
  while (!stopped && Date.now() < deadline) {
    if (typeof WebSocket !== 'function') {
      console.error(C.r + '当前 Node 不支持内置 WebSocket（需要 Node 22+）' + C.x);
      stopAll();
      return 2;
    }
    await runConnection();
    if (stopped || Date.now() >= deadline) break;
    attempt++;
    reconnects++;
    const wait = P.backoffMs(attempt - 1);
    log(args, C.y + '连接断开，' + wait + 'ms 后重连（第 ' + attempt + ' 次）' + C.x);
    await sleep(Math.min(wait, Math.max(0, deadline - Date.now())));
  }

  stopAll();
  if (chaosTimer) clearInterval(chaosTimer);
  clearInterval(progress);
  push('end', { plays: finished });

  /* -------- 6. 收尾：读服务端自报数字 → 关播 → 删临时任务 -------- */
  let serverStats = null;
  try {
    const ss = unwrap(await api.get('/api/live/sessions'), '读会话');
    const ses = (ss.sessions || []).find((x) => x.taskId === taskId);
    if (ses) serverStats = Object.assign({}, ses.stats);
    else serverStats = ss.stats || null;
  } catch (e) { /* 会话可能已回收，不算失败 */ }

  let stopMsg = '';
  try {
    const st = unwrap(await api.action('stopLiveTask', { id: taskId }), '关播');
    stopMsg = st.msg || '';
  } catch (e) { stopMsg = '关播失败：' + e.message; }

  if (createdTask && !args.keepTask) {
    try { await api.del('/api/liveTasks/' + taskId); } catch (e) { /* ignore */ }
  }

  /* -------- 7. 出报告 -------- */
  const metrics = metricsLib.summarize(events, {
    timeScale: args.speed,
    thresholds: {
      maxGapMs: args.maxGap,
      rttMaxMs: args.rttMax,
      maxReconnectMs: args.reconnectMax,
    },
  });
  const verdict = metricsLib.judge(metrics);
  const cross = metricsLib.crossCheck(metrics, serverStats);

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = path.join(ROOT, 'reports');
  if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
  const mdPath = args.out ? path.resolve(args.out) : path.join(outDir, 'soak-' + stamp + '.md');
  const jsonPath = args.json ? path.resolve(args.json) : mdPath.replace(/\.md$/, '.json');

  const meta = {
    base: args.base, version: (health && health.version) || '',
    tenant: (login.tenant && login.tenant.name) || '', user: args.user,
    taskName, taskId, mode: '半自由（按话术逐句播）',
    bulletsPerMin: args.bulletsPerMin, chaosKillMin: args.chaosKillMin,
    command: 'node scripts/soak-live.js --base ' + args.base + ' --hours ' + args.hours +
      ' --speed ' + args.speed + ' --bullets-per-min ' + args.bulletsPerMin +
      (args.chaosKillMin ? ' --chaos-kill ' + args.chaosKillMin : ''),
  };
  const md = metricsLib.renderMarkdown({ meta, metrics, verdict, cross });

  fs.writeFileSync(mdPath, md, 'utf8');
  fs.writeFileSync(jsonPath, JSON.stringify({
    meta, metrics, verdict, cross, serverStats, stopMsg,
    serverNow: new Date().toISOString(),
    events,
  }, null, 2), 'utf8');

  /* -------- 8. 控制台结论 -------- */
  const g = verdict.grade;
  const color = verdict.pass ? C.g : C.r;
  console.log('');
  console.log(C.B + '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━' + C.x);
  console.log(C.B + '  压测结论：' + color + g + ' 级' + C.x + ' — ' + verdict.gradeText);
  console.log(C.B + '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━' + C.x);
  console.log('  时长          ' + metricsLib.fmtMs(metrics.windowMs) + (metrics.timeScale !== 1 ? '（加速 ' + metrics.timeScale + '×）' : ''));
  console.log('  下发 / 播完   ' + metrics.playUniqueCount + ' / ' + metrics.playedCount + (metrics.playCount !== metrics.playUniqueCount ? '（含重连重发 ' + (metrics.playCount - metrics.playUniqueCount) + ' 帧）' : ''));
  console.log('  断音          ' + metrics.gapCount + ' 次（最长 ' + metricsLib.fmtMs(metrics.maxGapMs) + '，P95 ' + metricsLib.fmtMs(metrics.p95GapMs) + '）');
  console.log('  重复播放      ' + metrics.dupPlays + ' 次');
  console.log('  重播（播完又下发） ' + (metrics.seqBreaks || 0) + ' 次' +
    ((metrics.replayAudible || metrics.replayDeduped)
      ? '（用户真听到 ' + (metrics.replayAudible || 0) + ' 次 / 播放器去重 ' + (metrics.replayDeduped || 0) + ' 次）'
      : ''));
  console.log('  丢帧          ' + metrics.lostFrames + ' 次');
  console.log('  错误帧        ' + metrics.errorCount + ' 次');
  console.log('  断连 / 恢复   ' + metrics.reconnectCount + ' 次' + (metrics.reconnectCount ? '（最长 ' + metricsLib.fmtMs(metrics.maxReconnectMs) + '）' : ''));
  console.log('  心跳往返      ' + metricsLib.fmtMs(metrics.rttAvgMs) + ' / 峰值 ' + metricsLib.fmtMs(metrics.rttMaxMs));
  console.log('  内容去重      ' + Math.round(metrics.distinctRatio * 100) + '%');
  if (serverStats) console.log('  服务端核对    下发 ' + (serverStats.pushed || 0) + ' / 播完 ' + (serverStats.played || 0) + (cross.mismatch ? '  ⚠ 有偏差' : '  ✅ 一致'));
  if (verdict.issues.length) {
    console.log('');
    console.log(C.y + '  未达标项：' + C.x);
    verdict.issues.forEach((x) => console.log('   · ' + x));
  }
  console.log('');
  console.log('  报告：' + mdPath);
  console.log('  原始：' + jsonPath);
  console.log('');

  return verdict.pass ? 0 : 1;
}

main().then((code) => { process.exitCode = code; })
  .catch((e) => { console.error(C.r + '压测异常终止：' + (e && e.stack || e) + C.x); process.exitCode = 2; });
