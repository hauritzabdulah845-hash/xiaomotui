/**
 * 长跑压测：指标聚合与报告渲染（纯函数，无 IO）
 * ─────────────────────────────────────────────────────────────
 * 为什么要把「聚合」和「跑」分开：
 *   跑 8 小时只能跑一次，而阈值怎么定、报告长什么样是要反复调的。
 *   把事件流 → 指标 → 结论 → Markdown 这四步做成纯函数，
 *   就能用伪造的事件流（几十毫秒）验完所有判定分支，不用每次等一小时。
 *
 * 事件由 scripts/soak-live.js 采集，形状：
 *   { t, kind, ... }
 *   start/open/hello/play/played/progress/bullet/frame/error/close/reconnect/rtt/gap
 *
 * 核心指标只有一个是为客户准备的：**断音次数**。
 *   其余都是排查用的。团购客户听不懂「低水位预推」，但听得懂「8 小时没断过」。
 */
'use strict';

/** 判定阈值默认值（可在脚本里用 --max-gap 之类覆盖） */
const THRESHOLDS = {
  /** 播完到收到下一条 play 帧之间超过这个毫秒数，就算「断音」 */
  maxGapMs: 2000,
  /** 同一帧播两遍、或 seq 回退，都是 0 容忍 */
  dupPlays: 0,
  /** 服务端下发 error 帧 / 播放器上报 error 帧 */
  serverErrors: 0,
  /** 下发条数 - 播完条数，差多少就是丢了多少帧 */
  lostFrames: 0,
  /**
   * 单次重连耗时上限（服务端宽限期 60s）。
   *
   * ⚠ 这里原来是 15000，而客户端的退避封顶**正好也是 15000**
   * （live-protocol.backoffMs 第 5 次即封顶）。结果是：只要断连次数 ≥ 6，
   * 就必然出现一次「15003ms > 15000ms」——阈值踩在自己的设计值上，
   * 每一轮长跑都必然误判为不达标，而产品其实完全正常。
   *
   * 长跑报告是要拿去签单的证据，不能因为阈值设计不当就自证「不合格」。
   * 现在留 50% 余量：退避封顶 15s，实际偶发调度抖动几毫秒，
   * 20s 以内都算正常；超过 20s 说明退避或重连逻辑真的有问题。
   */
  maxReconnectMs: 20000,
  /** 心跳往返上限 */
  rttMaxMs: 3000,
};

/** 把若干事件按时间排序（驱动侧采集有多路，顺序不保证） */
function sortEvents(events) {
  return (events || []).slice().sort((a, b) => (a.t || 0) - (b.t || 0));
}

/**
 * 主聚合。
 * @param {Array} events 采集到的原始事件
 * @param {object} [opts]
 * @param {object} [opts.thresholds] 覆盖默认阈值
 * @param {number} [opts.timeScale] 播放器加速倍率（>1 表示上报比真实快），仅记录进报告
 * @returns {object} metrics
 */
function summarize(events, opts) {
  const o = opts || {};
  const th = Object.assign({}, THRESHOLDS, o.thresholds || {});
  const ev = sortEvents(events);

  const first = ev.length ? ev[0].t : 0;
  const last = ev.length ? ev[ev.length - 1].t : 0;

  const plays = [];
  const playeds = [];
  let bullets = 0;
  let errors = 0;
  let closes = 0;
  let reconnects = 0;
  const rtts = [];
  const reconnectWait = [];
  const incidentLog = [];

  let pendingPing = null;
  let lastCloseAt = 0;

  for (const e of ev) {
    switch (e.kind) {
      case 'play':
        plays.push(e);
        break;
      case 'played':
        playeds.push(e);
        break;
      case 'bullet':
        bullets++;
        break;
      case 'error':
        errors++;
        incidentLog.push({ t: e.t, kind: 'error', text: e.text || e.code || 'error' });
        break;
      case 'close':
        closes++;
        lastCloseAt = e.t;
        break;
      case 'reconnect':
        reconnects++;
        if (lastCloseAt && e.t >= lastCloseAt) reconnectWait.push({ t: lastCloseAt, ms: e.t - lastCloseAt });
        break;
      case 'rtt':
        if (Number.isFinite(Number(e.ms))) rtts.push(Number(e.ms));
        break;
      case 'gap':
        incidentLog.push({ t: e.t, kind: 'gap', text: '断音 ' + Math.round(e.ms) + 'ms（' + (e.reason || '') + '）' });
        break;
      default:
        break;
    }
    if (e.kind === 'ping') pendingPing = e.t;
    if (e.kind === 'pong' && pendingPing) { pendingPing = null; }
  }

  /* ---- 断音：这条播完时，下一条的帧到了没有 ----
   *
   * 播放器是**队列制**（public/player.html 的 enqueue）：只要帧提前到了，
   * 播完立刻接上，间隔是 0。所以正确的算法不是「下一帧到达时间 - 播完时间」，
   * 而是「下一帧到达时间 与 播完时间 的差，小于 0 就记 0」——
   * 否则会把「早就缓冲好、无缝合缝」误判成「断音 N 秒」。
   */
  const playArrival = new Map();
  for (const p of plays) {
    const s0 = Number(p.seq) || 0;
    if (s0 && (!playArrival.has(s0) || p.t < playArrival.get(s0))) playArrival.set(s0, p.t);
  }
  const playedFinish = new Map();
  for (const pl of playeds) {
    const s0 = Number(pl.seq) || 0;
    if (s0) playedFinish.set(s0, pl.t);
  }
  const allSeqs = [...playArrival.keys()].sort((a, b) => a - b);

  const gaps = [];
  for (const s0 of [...playedFinish.keys()].sort((a, b) => a - b)) {
    const nextSeq = allSeqs.find((x) => x > s0);
    if (nextSeq == null) continue; // 最后一条播完就收工，不算断音
    const finishT = playedFinish.get(s0);
    const ms = Math.max(0, playArrival.get(nextSeq) - finishT);
    gaps.push({ t: finishT, seq: s0, nextSeq, ms });
    if (ms > th.maxGapMs) {
      incidentLog.push({ t: finishT, kind: 'gap', text: '播完 #' + s0 + ' 后 ' + Math.round(ms) + 'ms 才拿到 #' + nextSeq });
    }
  }

  /* ---- 重复播放 / 序号回退 ---- */
  let dupPlays = 0;
  const seenSeq = new Set();
  for (const pl of playeds) {
    const s = Number(pl.seq) || 0;
    if (seenSeq.has(s)) { dupPlays++; incidentLog.push({ t: pl.t, kind: 'dup', text: '重复播放 #' + s }); }
    seenSeq.add(s);
  }

  /**
   * 重播检测（原先叫「序号回退」，名字不准）：只统计「**已经播完**的条目又被下发」。
   *   - 断线重连时服务端会故意重发当前条（同 seq，播放器据此去重续播）→ 设计行为，不算；
   *   - 在飞的条目被插播顶掉再回来 → 不算；
   * 必须按时间顺序扫一遍，不能拿「最终播完集合」去比对早期到达的帧，
   * 否则第 10 秒收到的 #3 会因为它在第 13 秒才播完而被误判成重播。
   */
  let seqBreaks = 0;
  let dupArrivals = 0;
  /**
   * 「已播完又被下发」要再分一层：**播放器会不会真的再播一遍**。
   *
   * public/player.html 收到 PLAY 时有三条去重（第 293-295 行）：
   *   `seq <= lastPlayedSeq` / `current.seq === seq` / 已在 queue 里 → 直接忽略。
   * 所以服务端把一条已播完的帧重发过来时，播放器会丢掉它，用户听不到重复。
   *
   * 那什么情况才算真重播？**重发之后播放器又上报了一次 played**。
   * 只有这时用户才真的又听了一遍。
   *
   * 这个区分很关键：30 分钟长跑最终报的「重播 1 次」是服务端重发了一帧，
   * 播放器按设计去重了，没有对应第二次 played —— 属于「链路抖动 + 客户端兜住」，
   * 不是「客户听到同一句话说两遍」。把两者混在一起报，会让人去修一个不存在的问题。
   */
  let replayAudible = 0;
  let replayDeduped = 0;
  {
    const done = new Set();
    const arrived = new Set();
    const replayedAt = []; // { seq, t } 待确认是否被真的播出
    for (const e of ev) {
      const sq = Number(e.seq) || 0;
      if (!sq) continue;
      if (e.kind === 'played') {
        done.add(sq);
        // 之前重发过这一条，现在又来了一次 played → 用户真的又听了一遍
        const k = replayedAt.findIndex((r) => r.seq === sq);
        if (k >= 0) {
          replayAudible++;
          incidentLog.push({ t: e.t, kind: 'replay', text: '#' + sq + ' 重发后又被播了一次（用户真听到了重复）' });
          replayedAt.splice(k, 1);
        }
        continue;
      }
      if (e.kind !== 'play') continue;
      if (done.has(sq)) {
        seqBreaks++;
        replayedAt.push({ seq: sq, t: e.t });
        incidentLog.push({ t: e.t, kind: 'seq', text: '已播完的 #' + sq + ' 又被下发' });
      } else if (arrived.has(sq)) {
        dupArrivals++; // 重连重发同一帧，正常
      }
      arrived.add(sq);
    }
    replayDeduped = replayedAt.length;
  }

  /* ---- 服务端是否长期不推（长时间静默） ---- */
  let longestSilenceMs = 0;
  for (let i = 1; i < plays.length; i++) {
    const d = plays[i].t - plays[i - 1].t;
    if (d > longestSilenceMs) longestSilenceMs = d;
  }

  /* ---- 内容多样性：证明不是同一句循环 ---- */
  const texts = plays.map((p) => String(p.text || '').trim()).filter(Boolean);
  const distinctTexts = new Set(texts).size;

  const maxGapMs = gaps.reduce((m, g) => Math.max(m, g.ms), 0);
  const gapCount = gaps.filter((g) => g.ms > th.maxGapMs).length;
  const avgGapMs = gaps.length ? Math.round(gaps.reduce((s, g) => s + g.ms, 0) / gaps.length) : 0;
  const sortedGaps = gaps.map((g) => g.ms).sort((a, b) => a - b);
  const p95GapMs = sortedGaps.length ? sortedGaps[Math.min(sortedGaps.length - 1, Math.floor(sortedGaps.length * 0.95))] : 0;

  /**
   * 丢帧：下发了但没播完，且后面还有别的条目播完了 = 真丢了。
   * 结尾还挂在播放器里没播的那一条不算（压测到点收工，属于正常截断）；
   * 否则每次压测都会凭空多出 1~2 个「丢帧」，结论永远 C 级。
   */
  const maxPlayedSeq = playeds.reduce((m, x) => Math.max(m, Number(x.seq) || 0), 0);
  const playedSeqSet = new Set(playeds.map((x) => Number(x.seq) || 0));
  const lostList = plays
    .filter((p) => {
      const s0 = Number(p.seq) || 0;
      return s0 > 0 && s0 <= maxPlayedSeq && !playedSeqSet.has(s0);
    })
    .map((p) => Number(p.seq) || 0);
  const lostFrames = lostList.length;
  for (const s0 of lostList) incidentLog.push({ t: last, kind: 'lost', text: '下发 #' + s0 + ' 未播完就被跳过' });
  const maxReconnectMs = reconnectWait.reduce((m, r) => Math.max(m, r.ms), 0);
  const rttMaxMs = rtts.reduce((m, r) => Math.max(m, r), 0);
  const rttAvgMs = rtts.length ? Math.round(rtts.reduce((s, r) => s + r, 0) / rtts.length) : 0;

  const windowMs = last - first;
  const hours = windowMs / 3600000;

  return {
    windowMs,
    startedAt: first ? new Date(first).toISOString() : '',
    endedAt: last ? new Date(last).toISOString() : '',
    playCount: plays.length,
    playUniqueCount: new Set(plays.map((x) => Number(x.seq) || 0).filter(Boolean)).size,
    playedCount: playeds.length,
    bulletCount: bullets,
    errorCount: errors,
    closeCount: closes,
    reconnectCount: reconnects,
    gapCount,
    maxGapMs: Math.round(maxGapMs),
    avgGapMs,
    p95GapMs: Math.round(p95GapMs),
    lostFrames,
    lostSeqs: lostList.slice(0, 50),
    dupArrivals,
    dupPlays,
    seqBreaks,
    replayAudible,
    replayDeduped,
    longestSilenceMs: Math.round(longestSilenceMs),
    distinctTexts,
    distinctRatio: texts.length ? Math.round((distinctTexts / texts.length) * 100) / 100 : 0,
    maxReconnectMs: Math.round(maxReconnectMs),
    rttMaxMs: Math.round(rttMaxMs),
    rttAvgMs,
    rttSamples: rtts.length,
    /** 折算成「每小时播多少条」，方便和真人语速对照 */
    playsPerHour: hours > 0 ? Math.round(plays.length / hours) : 0,
    timeScale: Number(o.timeScale) || 1,
    thresholds: th,
    incidents: incidentLog.sort((a, b) => a.t - b.t),
  };
}

/**
 * 判定。返回等级 A/B/C/D 与逐项结论，报告里直接贴这张表。
 *   A 完美：全部达标
 *   B 可用：只有非关键项不达标（耗时类）
 *   C 待修：出现断音 / 重复播放 / 丢帧
 *   D 不可用：服务端报错、断连不恢复、或指标大面积崩
 */
function judge(metrics) {
  const m = metrics || {};
  const th = Object.assign({}, THRESHOLDS, m.thresholds || {});
  const rows = [];

  const add = (key, label, value, limit, cmp, critical) => {
    const ok = cmp === 'lte' ? value <= limit : value >= limit;
    rows.push({ key, label, value, limit, cmp, ok, critical: !!critical });
  };

  add('gapCount', '断音次数（> ' + th.maxGapMs + 'ms）', m.gapCount || 0, 0, 'lte', true);
  add('dupPlays', '重复播放次数', m.dupPlays || 0, th.dupPlays, 'lte', true);
  add('lostFrames', '丢失帧数（下发未播完）', m.lostFrames || 0, th.lostFrames, 'lte', true);
  add('errorCount', '错误帧次数', m.errorCount || 0, th.serverErrors, 'lte', true);
  // 「重播」要分两层看：
  //   replayAudible —— 重发后播放器又播了一遍，用户真的听到了重复 → 硬阈值 0
  //   replayDeduped —— 重发后播放器按 seq 去重丢弃，用户没听到 → 只做观察，不判失败
  // 混成一档会让人去修一个用户根本感知不到的问题（真发生过）。
  add('replayAudible', '重播次数（用户真听到）', m.replayAudible || 0, 0, 'lte', true);
  add('replayDeduped', '重发已播完帧（播放器已去重）', m.replayDeduped || 0, 999999, 'lte', false);
  add('maxReconnectMs', '最长重连耗时（ms）', m.maxReconnectMs || 0, th.maxReconnectMs, 'lte', false);
  add('rttMaxMs', '心跳往返峰值（ms）', m.rttMaxMs || 0, th.rttMaxMs, 'lte', false);

  const failed = rows.filter((r) => !r.ok);
  const criticalFailed = failed.filter((r) => r.critical);
  const hasTraffic = (m.playCount || 0) > 0 && (m.playedCount || 0) > 0;

  let grade;
  if (!hasTraffic) grade = 'D';
  else if (criticalFailed.length === 0 && failed.length === 0) grade = 'A';
  else if (criticalFailed.length === 0) grade = 'B';
  else if (criticalFailed.length <= 2) grade = 'C';
  else grade = 'D';

  const GRADE_TEXT = {
    A: '通过：全程无断音、无重复、无丢帧',
    B: '通过：播控稳定，仅重连/心跳耗时略高',
    C: '待修：出现断音 / 重复播放 / 丢帧，需定位',
    D: '不可用：服务端报错或未产生有效播报',
  };

  return {
    grade,
    gradeText: GRADE_TEXT[grade],
    pass: grade === 'A' || grade === 'B',
    rows,
    issues: failed.map((r) => r.label + '（实际 ' + r.value + '，阈值 ' + r.limit + '）'),
  };
}

/** 与服务端自报数字交叉核对 —— 两边对不上说明有帧在链路上丢了 */
function crossCheck(metrics, serverStats) {
  const s = serverStats || {};
  const out = { available: false, rows: [], mismatch: false };
  if (s.pushed == null && s.played == null) return out;
  out.available = true;

  const pairs = [
    ['下发条数', Number(s.pushed) || 0, (metrics && (metrics.playUniqueCount || metrics.playCount)) || 0],
    ['播完条数', Number(s.played) || 0, (metrics && metrics.playedCount) || 0],
    ['错误次数', Number(s.errors) || 0, (metrics && metrics.errorCount) || 0],
  ];
  for (const [label, srv, cli] of pairs) {
    const diff = srv - cli;
    out.rows.push({ label, server: srv, client: cli, diff });
    if (Math.abs(diff) > 1) out.mismatch = true;
  }

  /**
   * 「播完条数」偏差要给出成因，而不是甩一个 ⚠ 让人自己猜。
   */
  const dup = Number(metrics && metrics.dupPlays) || 0;
  const playedRow = out.rows.find((r) => r.label === '播完条数');
  if (playedRow && playedRow.diff < 0) {
    /*
     * 实测成因（30 分钟长跑，两条都在断连窗口里）：
     *   10:23:45 断连 → 播放器仍在本地播完手头那条 → 上报落在**已经断开的连接**上
     *   → 服务端没收到 → 服务端 played 少记。播放器自己记着播完了，于是差 -2。
     *
     * 这类上报丢失是「客户端在断网时也算播完」的必然后果，天花板就是断连次数。
     * 所以判据不是「差 0」，而是「偏差不超过断连次数」；超过就说明还有别的问题。
     */
    const reconnects = Number(metrics && metrics.reconnectCount) || 0;
    const withinWindow = Math.abs(playedRow.diff) <= Math.max(reconnects, 1);
    out.hintExplained = withinWindow;
    out.hint = withinWindow
      ? '播完条数偏差 ' + playedRow.diff + '，断连 ' + reconnects + ' 次 —— ' +
        '断连窗口里播放器会在本地播完并上报，但那条连接已经断了，服务端收不到。' +
        '偏差不超过断连次数属于预期（客户端口径 vs 服务端口径），不是丢帧。'
      : '播完条数偏差 ' + playedRow.diff + '，超过断连次数 ' + reconnects + ' —— ' +
        '除了断连窗口，还有上报在正常连接上丢失，需要单独排查。';
    if (dup > 0 && dup === -playedRow.diff) {
      out.hint += '（另注：偏差恰好等于重复播放 ' + dup + ' 次，可能是同一原因的两面。）';
    }
  }
  return out;
}

function fmtMs(ms) {
  const n = Math.max(0, Math.round(Number(ms) || 0));
  if (n < 1000) return n + 'ms';
  const s = n / 1000;
  if (s < 60) return (Math.round(s * 10) / 10) + 's';
  // 先归到「分钟」再拆小时：跑了 7h59m59s 应该显示 8h，
  // 否则客户看到「7h59m」会以为没跑满 8 小时。
  const totalSec = Math.round(s);
  const m = Math.floor(totalSec / 60);
  const rs = totalSec % 60;
  if (m < 60) return m + 'm' + (rs ? rs + 's' : '');
  return Math.floor(m / 60) + 'h' + (m % 60 ? (m % 60) + 'm' : '');
}

/** 时长专用：跑了 7h59m59s 要显示 8h，别让客户以为没跑满 */
function fmtDuration(ms) {
  const n = Math.max(0, Math.round(Number(ms) || 0));
  const totalMin = Math.round(n / 60000);
  if (totalMin < 1) return fmtMs(n);
  if (totalMin < 60) return totalMin + 'm';
  return Math.floor(totalMin / 60) + 'h' + (totalMin % 60 ? (totalMin % 60) + 'm' : '');
}

/**
 * 渲染成一份能直接贴给客户的 Markdown。
 * @param {object} p { meta, metrics, verdict, cross }
 */
function renderMarkdown(p) {
  const meta = p.meta || {};
  const m = p.metrics || {};
  const v = p.verdict || judge(m);
  const c = p.cross || {};
  const L = [];

  L.push('# 直播长跑压测报告');
  L.push('');
  L.push('> 由 `scripts/soak-live.js` 自动生成。结论只由实测数据推导，未做人工修饰。');
  L.push('');
  L.push('## 一、结论');
  L.push('');
  L.push('| 等级 | 判定 |');
  L.push('|---|---|');
  L.push('| **' + v.grade + '** | ' + v.gradeText + ' |');
  L.push('');
  const hrs = fmtDuration(m.windowMs || 0);
  // 下发数用「去重后」的条数，重连重发不重复计数（否则客户会以为系统多推了内容）
  const unique = m.playUniqueCount || m.playCount || 0;
  const resend = Math.max(0, (m.playCount || 0) - unique);
  const lines = [
    '连续播报 **' + hrs + '**，下发 **' + unique + '** 条' + (resend ? '（另重连重发 ' + resend + ' 帧，播放器已去重）' : '') +
      '、播完 **' + (m.playedCount || 0) + '** 条；',
    '断音 **' + (m.gapCount || 0) + '** 次（最长 ' + fmtMs(m.maxGapMs) + '），',
    '重复播放 **' + (m.dupPlays || 0) + '** 次，丢帧 **' + (m.lostFrames || 0) + '** 次，',
    '重播（播完又下发）**' + (m.seqBreaks || 0) + '** 次：用户真听到 **' + (m.replayAudible || 0) +
      '** 次，播放器按 seq 去重拦下 **' + (m.replayDeduped || 0) + '** 次。',
    '中途断连 **' + (m.reconnectCount || 0) + '** 次' + (m.reconnectCount ? '，最长 ' + fmtMs(m.maxReconnectMs) + ' 内自动恢复' : '') + '。',
  ];
  L.push(lines.join(''));
  L.push('');

  L.push('## 二、压测环境');
  L.push('');
  L.push('| 项 | 值 |');
  L.push('|---|---|');
  const env = [
    ['被测服务', meta.base || ''],
    ['服务版本', meta.version || ''],
    ['租户 / 账号', (meta.tenant || '') + ' / ' + (meta.user || '')],
    ['播控任务', (meta.taskName || '') + (meta.taskId ? '（`' + meta.taskId + '`）' : '')],
    ['播报模式', meta.mode || ''],
    ['压测时长', hrs],
    ['播放器时间倍率', (m.timeScale || 1) + '×' + ((m.timeScale || 1) !== 1 ? '（加速模式：只测协议吞吐，不等于真实时长语速）' : '')],
    ['弹幕注入', (meta.bulletsPerMin != null ? meta.bulletsPerMin : 0) + ' 条/分钟'],
    ['主动断连', meta.chaosKillMin ? ('每 ' + meta.chaosKillMin + ' 分钟一次') : '未注入'],
    ['开始时间', m.startedAt || ''],
    ['结束时间', m.endedAt || ''],
  ];
  for (const [k, val] of env) L.push('| ' + k + ' | ' + (val || '-') + ' |');
  L.push('');

  L.push('## 三、关键指标');
  L.push('');
  L.push('| 指标 | 实测 | 阈值 | 结论 |');
  L.push('|---|---|---|---|');
  for (const r of v.rows) {
    L.push('| ' + r.label + ' | ' + r.value + ' | ' + (r.cmp === 'lte' ? '≤ ' : '≥ ') + r.limit + ' | ' + (r.ok ? '✅' : '❌') + ' |');
  }
  L.push('');
  L.push('补充数据：');
  L.push('');
  L.push('| 指标 | 值 |');
  L.push('|---|---|');
  const extra = [
    ['平均断音间隔', fmtMs(m.avgGapMs)],
    ['断音 P95', fmtMs(m.p95GapMs)],
    ['两次下发的最长静默', fmtMs(m.longestSilenceMs)],
    ['播报条数/小时', String(m.playsPerHour || 0)],
    ['内容去重率', Math.round((m.distinctRatio || 0) * 100) + '%（' + (m.distinctTexts || 0) + ' 条不同内容）'],
    ['心跳往返 平均 / 峰值', fmtMs(m.rttAvgMs) + ' / ' + fmtMs(m.rttMaxMs) + '（' + (m.rttSamples || 0) + ' 次采样）'],
    ['注入弹幕', String(m.bulletCount || 0) + ' 条'],
    ['重连重发帧（正常去重）', String(m.dupArrivals || 0) + ' 次'],
  ];
  for (const [k, val] of extra) L.push('| ' + k + ' | ' + val + ' |');
  L.push('');

  L.push('## 四、服务端交叉核对');
  L.push('');
  if (c.available) {
    L.push('| 指标 | 服务端自报 | 播放器实测 | 差值 |');
    L.push('|---|---|---|---|');
    for (const r of c.rows) {
      L.push('| ' + r.label + ' | ' + r.server + ' | ' + r.client + ' | ' + (r.diff === 0 ? '0 ✅' : r.diff + (Math.abs(r.diff) > 1 ? ' ⚠' : '')) + ' |');
    }
    L.push('');
    if (c.hint) {
      L.push((c.hintExplained ? 'ℹ ' : '⚠ ') + c.hint);
    } else {
      L.push(c.mismatch ? '⚠ 服务端与播放器统计存在偏差（>1 条），说明有帧未送达播放器，需查链路。' : '两边一致，说明下发链路没有丢帧。');
    }
  } else {
    L.push('未取到服务端统计（任务已结束后会话被回收）。');
  }
  L.push('');

  L.push('## 五、异常时间线');
  L.push('');
  if (!m.incidents || !m.incidents.length) {
    L.push('全程无异常事件。');
  } else {
    L.push('共 ' + m.incidents.length + ' 条，按下表展示（最多 40 条）：');
    L.push('');
    L.push('| 时间 | 类型 | 说明 |');
    L.push('|---|---|---|');
    for (const it of m.incidents.slice(0, 40)) {
      const hhmmss = new Date(it.t).toISOString().slice(11, 19);
      L.push('| ' + hhmmss + ' | ' + it.kind + ' | ' + String(it.text || '').replace(/\|/g, '/') + ' |');
    }
    if (m.incidents.length > 40) L.push('| … | | 其余 ' + (m.incidents.length - 40) + ' 条见 JSON |');
  }
  L.push('');

  L.push('## 六、复现方式');
  L.push('');
  L.push('```bash');
  L.push((meta.command || 'node scripts/soak-live.js --hours 8').trim());
  L.push('```');
  L.push('');
  L.push('判定阈值可用 `--max-gap 2000` 等参数调整；同目录 JSON 里有逐帧原始事件，可直接画时序图。');
  L.push('');

  return L.join('\n');
}

module.exports = { THRESHOLDS, summarize, judge, crossCheck, renderMarkdown, sortEvents, fmtMs, fmtDuration };
