/**
**
 * 直播播控指令流协议（服务端 ↔ 播放器）
 * ─────────────────────────────────────────────────────────────
 * 架构对照（帮卖语音 1.7.7 的 webLiveSocketMessageMethods.js）：
 *
 *     播放器（App / 网页 / 桌面端）  ←— WebSocket 指令 — 服务端播控大脑
 *                    └——— 上报播放进度 / 弹幕 / 错误 ———┘
 *
 * 为什么要把「播什么」放在服务端：
 *   1. 客户端可以极薄（一个 audio 标签就够），换端成本为零；
 *   2. 多开 = 多开任务，不是一个账号只能播一场；
 *   3. 话术改写、TTS、算力扣减都在服务端，客户端拿不到也改不了。
 *
 * 本文件只定义协议与算法，不含 IO。
 */

const PROTO = 1;

/** 服务端 → 播放器 */
const S2C = {
  /** 连接建立后的第一条：告知任务、模式、心跳间隔 */
  HELLO: 'hello',
  /** 播这一条（音频地址或纯文本） */
  PLAY: 'play',
  /** 插队播（插话/报时/互动语），不打断当前则排队 */
  ADD_AUDIO: 'addAudio',
  /** 即将有弹幕回复，请按 chaju/xutime 决定是否等 */
  DENG_DANMU: 'dengdanmu',
  /** 请求播放器现在就切下一条 */
  NEXT: 'nextaudio',
  /** 暂停 / 继续 / 关播 */
  PAUSE: 'pause',
  RESUME: 'resume',
  CLOSE: 'closet',
  /** 房间统计（在线/累计/评论/回复） */
  ROOM_STATS: 'sendbulletp',
  /** 算力/时长余额变化 */
  BALANCE: 'upsuanli',
  /** 让播放器主动来拉下一段 */
  PULL: 'sendAudio',
  /** 服务端状态自检回执 */
  STATUS: 'whatstatus',
  /** 触发播放器端音效垫音（ding/countdown/applause/rush/bell） */
  SOUNDFX: 'soundfx',
  /** 半自动弹幕回复待确认入列通知 */
  PENDING_REPLY: 'pendingReply',
  PONG: 'pong',
  /** 协议错误（客户端应重连或停播） */
  ERROR: 'error',
};

/** 播放器 → 服务端 */
const C2S = {
  /** 带上 token 与任务 id */
  HELLO: 'ready',
  /** 一条播完了：{ seq, itemId, playedMs, reason: 'ended'|'error'|'skipped' } */
  PLAYED: 'played',
  /** 播到一半的进度：{ seq, positionMs, durationMs } */
  PROGRESS: 'progress',
  /** 加载/解码失败：{ itemId, url, code } → 服务端决定是否换签名 */
  ERROR: 'error',
  /** 抓到的弹幕：{ nickname, content, kind } */
  BULLET: 'bullet',
  /** 播放器侧日志（排查用） */
  LOG: 'log',
  /** 主动要下一条 */
  PULL: 'pull',
  PING: 'ping',
};

/** 心跳与超时 */
const TIMING = {
  /** 服务端每 20 秒 ping 一次 */
  HEARTBEAT_MS: 20000,
  /** 5 秒内没收到 pong 视为半死连接 */
  PONG_TIMEOUT_MS: 5000,
  /** 播放器 30 秒没上报任何东西，服务端主动问一次 */
  IDLE_PROBE_MS: 30000,
  /** 单条音频最长播多久（防卡死） */
  MAX_ITEM_MS: 30 * 60 * 1000,
};

/** 断线重连退避：1s → 2s → 4s … 封顶 15s（对照蓝波 1s→15s） */
function backoffMs(attempt) {
  const n = Math.max(0, Number(attempt) || 0);
  return Math.min(15000, 1000 * Math.pow(2, n));
}

/**
 * 「等待对齐」核心算法。
 *
 * 场景：当前这条还剩 remainingMs 就播完了，而下一条弹幕回复的音频
 * 还需要 genMs 才生成好。要不要在段末停下来等？
 *
 * 规则（与同行一致，但把参数讲明白）：
 *   1. 如果「剩余时长 + 缓冲余量」都不够生成 → 别等，直接跳过这次回复；
 *   2. 否则等到当前条播完，最多等 maxWaitMs（超过就放弃，继续播下一段）。
 *
 * 不做这件事的后果：要么回复迟到十几秒（观众早走了），
 * 要么硬插导致音频断裂——这是「AI 直播听不听得出戏」的分水岭。
 *
 * @param {object} p
 * @param {number} p.remainingMs 当前音频剩余时长
 * @param {number} p.genMs       生成这条回复预计需要的时间
 * @param {number} [p.slackMs]   缓冲余量（默认 1500ms）
 * @param {number} [p.maxWaitMs] 最多等多久（默认 8000ms）
 * @returns {{wait:boolean, waitMs:number, reason:string}}
 */
function shouldWait(p) {
  // 先把入参归一成对象：p 为 null 时，`p && p.slackMs` 会短路成 null，
  // 而 `Number(null) === 0` 又能通过 isFinite 检查，真分支再去读 p.slackMs 就直接抛异常。
  const q = (p && typeof p === 'object') ? p : {};
  const numOr = (v, d) => { const n = Number(v); return Number.isFinite(n) && v != null && v !== '' ? n : d; };
  const remainingMs = Math.max(0, numOr(q.remainingMs, 0));
  const genMs = Math.max(0, numOr(q.genMs, 0));
  const slackMs = Math.max(0, numOr(q.slackMs, 1500));
  const maxWaitMs = Math.max(0, numOr(q.maxWaitMs, 8000));

  if (genMs <= remainingMs) {
    return { wait: false, waitMs: 0, reason: '生成比剩余时长快，不用等' };
  }
  if (remainingMs + slackMs < genMs && genMs - remainingMs > maxWaitMs) {
    return { wait: false, waitMs: 0, reason: '差 ' + Math.round((genMs - remainingMs) / 1000) + 's 超出上限，本次回复跳过' };
  }
  const waitMs = Math.min(maxWaitMs, Math.max(0, genMs - remainingMs));
  return {
    wait: true,
    waitMs,
    reason: '段末等待 ' + Math.round(waitMs / 100) / 10 + 's 让回复接上',
  };
}

/** 组一条指令 */
function frame(type, payload, seq) {
  const f = { proto: PROTO, type, ts: Date.now() };
  if (seq != null) f.seq = seq;
  if (payload && typeof payload === 'object') Object.assign(f, payload);
  return f;
}

const ALL_TYPES = new Set([...Object.values(S2C), ...Object.values(C2S)]);

/**
 * 校验一帧（防脏数据打崩播控）。
 * @param {*} raw 对象或 JSON 字符串
 * @param {'c2s'|'s2c'|'any'} [dir='any']
 *   - 'c2s'：只认播放器上报（服务端用）
 *   - 's2c'：只认服务端下发（播放器用）
 *   - 'any'：双向都认（默认，便于联动测试与调试工具）
 */
function parse(raw, dir) {
  let o = raw;
  if (typeof raw === 'string') {
    try { o = JSON.parse(raw); } catch (e) { return { ok: false, reason: '不是合法 JSON' }; }
  }
  if (!o || typeof o !== 'object') return { ok: false, reason: '空帧' };
  const allowed = dir === 'c2s' ? new Set(Object.values(C2S))
    : dir === 's2c' ? new Set(Object.values(S2C))
      : ALL_TYPES;
  const type = String(o.type || '');
  if (!allowed.has(type)) return { ok: false, reason: '未知指令：' + type };
  return { ok: true, type, data: o };
}

/**
 * 服务端每轮的「该不该主动推一条」判断。
 * @param {object} p
 * @param {number} p.now
 * @param {number} p.lastPushAt
 * @param {number} p.queueSize   播放器侧还排着几条
 * @param {number} p.lowWater    低于这个数就去拿新的（默认 1）
 * @param {number} p.leadMs      服务端愿意提前多少毫秒准备下一条（默认 6000）
 * @returns {{push:boolean, reason:string}}
 */
function shouldPush(p) {
  const now = Number(p.now) || 0;
  const last = Number(p.lastPushAt) || 0;
  const q = Number(p.queueSize) || 0;
  const low = Number.isFinite(Number(p.lowWater)) ? Number(p.lowWater) : 1;
  const lead = Number.isFinite(Number(p.leadMs)) ? Number(p.leadMs) : 6000;
  if (q > low) return { push: false, reason: '播放器还有 ' + q + ' 条缓冲' };
  // 低水位意味着只剩当前段（或一条待播）。立刻预合成/预加载下一条，
  // 否则短句会在播完后才启动 TTS，造成用户可感知的长静音。
  if (q > 0) return { push: true, reason: '低水位，立即预合成下一条' };
  // 空队列仍保留防抖，避免断线或异常回调造成重复拉取。
  if (last && now - last < lead) return { push: false, reason: '距上次下发不足 ' + lead + 'ms' };
  return { push: true, reason: '播放器已空，立即下发' };
}

/** 给前端的协议说明（/api/live/protocol 返回） */
function describe() {
  return {
    proto: PROTO,
    wsPath: '/ws/live',
    auth: '连接后第一帧发 {type:"ready", token, taskId}',
    serverToClient: S2C,
    clientToServer: C2S,
    timing: TIMING,
    notes: [
      'played 必须带 seq，服务端据此防止重复推进',
      'error 帧会触发 URL 换签名（5 分钟内 10 次后强制换）',
      '断线按 backoffMs(attempt) 重连，attempt 每次 +1，成功归零',
    ],
  };
}

module.exports = {
  PROTO, S2C, C2S, TIMING,
  backoffMs, shouldWait, shouldPush, frame, parse, describe,
};
