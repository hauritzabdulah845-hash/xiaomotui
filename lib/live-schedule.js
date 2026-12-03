'use strict';

/**
 * 直播高阶编排辅助（纯函数，无 IO）
 * 1. 多品排队切品上下文解析（resolveActiveProduct / nextProductInQueue）
 * 2. 早/中/晚分时段话术策略匹配（pickTimeSlot）
 * 3. 定时自动开/关播窗口判定（evaluateAutoSchedule）
 * 4. 往期直播场次复盘指标聚合（buildSessionReview）
 */

function parseHM(str) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(str || '').trim());
  if (!m) return -1;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return -1;
  return h * 60 + mi;
}

function minutesOfDay(nowMs) {
  const d = new Date(Number(nowMs) || Date.now());
  return d.getHours() * 60 + d.getMinutes();
}

function inHMWindow(curMin, startMin, endMin) {
  if (startMin < 0 || endMin < 0) return false;
  if (startMin === endMin) return true;
  if (startMin < endMin) return curMin >= startMin && curMin < endMin;
  // 跨午夜（例如 22:00 ~ 02:00）
  return curMin >= startMin || curMin < endMin;
}

/**
 * 解析当前直播正在讲解的商品上下文：
 * 优先级：当前段落绑定的 productId > 手动置顶 activeProductId > 多品排期映射 > 任务默认 productId > 第一个在售商品
 */
function resolveActiveProduct({ task, item, segIndex, products }) {
  const list = (Array.isArray(products) ? products : []).filter((x) => x && x.status !== '下架');
  if (!list.length) return null;
  const byId = (id) => (id ? list.find((x) => x.id === id) || null : null);

  if (item && item.productId) {
    const p = byId(item.productId);
    if (p) return p;
  }
  const t = task || {};
  if (t.activeProductId) {
    const p = byId(t.activeProductId);
    if (p) return p;
  }
  const queue = Array.isArray(t.productQueue) ? t.productQueue.filter((q) => q && q.productId) : [];
  if (queue.length && Number.isFinite(Number(segIndex))) {
    const idx = Math.max(0, Math.floor(Number(segIndex)));
    const mapped = queue.find((q) =>
      Number.isFinite(Number(q.startSeg)) && Number.isFinite(Number(q.endSeg))
      && idx >= Number(q.startSeg) && idx <= Number(q.endSeg)
    );
    if (mapped) {
      const p = byId(mapped.productId);
      if (p) return p;
    }
    const avg = queue[idx % queue.length];
    if (avg) {
      const p = byId(avg.productId);
      if (p) return p;
    }
  }
  if (t.productId) {
    const p = byId(t.productId);
    if (p) return p;
  }
  return list.find((x) => x.status === '在售') || list[0] || null;
}

/**
 * 在任务的多品队列（或租户在售商品表）中切换到下一款商品
 */
function nextProductInQueue(task, products, targetProductId) {
  const list = (Array.isArray(products) ? products : []).filter((x) => x && x.status !== '下架');
  if (!list.length) return { product: null, index: -1 };
  const t = task || {};
  const queueIds = (Array.isArray(t.productQueue) ? t.productQueue : [])
    .map((x) => (typeof x === 'string' ? x : x && x.productId))
    .filter((id) => list.some((p) => p.id === id));
  const poolIds = queueIds.length ? queueIds : list.map((p) => p.id);

  if (targetProductId && list.some((p) => p.id === targetProductId)) {
    const p = list.find((x) => x.id === targetProductId);
    const idx = poolIds.indexOf(targetProductId);
    return { product: p, index: idx >= 0 ? idx : 0, poolSize: poolIds.length };
  }

  const curId = t.activeProductId || t.productId || '';
  const curIdx = poolIds.indexOf(curId);
  const nextIdx = (curIdx + 1) % poolIds.length;
  const p = list.find((x) => x.id === poolIds[nextIdx]) || list[0];
  return { product: p, index: nextIdx, poolSize: poolIds.length };
}

/**
 * 早/中/晚分时段话术策略匹配
 * timeSlots: [{ id, name, startHM, endHM, scriptId, stream, productId, enabled }]
 */
function pickTimeSlot(timeSlots, nowMs) {
  const slots = Array.isArray(timeSlots) ? timeSlots : [];
  if (!slots.length) return null;
  const curMin = minutesOfDay(nowMs);
  for (const s of slots) {
    if (!s || s.enabled === false || s.enabled === '停用') continue;
    const st = parseHM(s.startHM || s.start);
    const ed = parseHM(s.endHM || s.end);
    if (inHMWindow(curMin, st, ed)) return s;
  }
  return null;
}

/**
 * 定时自动开/关播窗口判定（每日循环窗口或单次预约时间戳）
 * schedule: { enabled, dailyStart, dailyStop, onceStartAt, onceStopAt, lastAutoStartDay, lastAutoStopDay }
 */
function evaluateAutoSchedule(task, nowMs) {
  const t = task || {};
  const sch = t.schedule || {};
  if (!sch.enabled) return { action: 'none', reason: '' };
  const now = Number(nowMs) || Date.now();
  const d = new Date(now);
  const dayKey = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const curMin = minutesOfDay(now);

  // 1) 单次预约启停
  if (sch.onceStartAt) {
    const ms = Date.parse(sch.onceStartAt);
    if (Number.isFinite(ms) && now >= ms && now - ms < 10 * 60 * 1000 && t.status !== '直播中' && sch.lastOnceStartAt !== sch.onceStartAt) {
      return { action: 'start', reason: '单次定时开播（' + sch.onceStartAt + '）', marker: { lastOnceStartAt: sch.onceStartAt } };
    }
  }
  if (sch.onceStopAt) {
    const ms = Date.parse(sch.onceStopAt);
    if (Number.isFinite(ms) && now >= ms && now - ms < 10 * 60 * 1000 && (t.status === '直播中' || t.status === '已暂停') && sch.lastOnceStopAt !== sch.onceStopAt) {
      return { action: 'stop', reason: '单次定时关播（' + sch.onceStopAt + '）', marker: { lastOnceStopAt: sch.onceStopAt } };
    }
  }

  // 2) 每日固定时段自动开/关播
  const stMin = parseHM(sch.dailyStart);
  const edMin = parseHM(sch.dailyStop);
  if (stMin >= 0 && edMin >= 0) {
    const inside = inHMWindow(curMin, stMin, edMin);
    if (inside && t.status !== '直播中' && sch.lastAutoStartDay !== dayKey) {
      return { action: 'start', reason: '每日定时开播（' + sch.dailyStart + '）', marker: { lastAutoStartDay: dayKey } };
    }
    if (!inside && (t.status === '直播中' || t.status === '已暂停') && sch.lastAutoStopDay !== dayKey) {
      return { action: 'stop', reason: '每日定时关播（' + sch.dailyStop + '）', marker: { lastAutoStopDay: dayKey } };
    }
  }
  return { action: 'none', reason: '' };
}

/**
 * 往期场次复盘报告聚合
 */
function buildSessionReview({ session, task, playLogs, chats, unmatchedBullets, products }) {
  const s = session || {};
  const startMs = Date.parse(s.startedAt || '') || 0;
  const endMs = Date.parse(s.endedAt || '') || Date.now();
  const inWindow = (iso) => {
    const ms = Date.parse(iso || '');
    if (!ms || !startMs) return true;
    return ms >= startMs - 60000 && ms <= endMs + 60000;
  };

  const logs = (Array.isArray(playLogs) ? playLogs : []).filter((l) => (!s.taskId || l.taskId === s.taskId) && inWindow(l.createdAt));
  const typeCount = {};
  const segCount = {};
  for (const l of logs) {
    const tp = l.type || '话术';
    typeCount[tp] = (typeCount[tp] || 0) + 1;
    const nm = l.name || tp;
    segCount[nm] = (segCount[nm] || 0) + 1;
  }

  const roomChats = (Array.isArray(chats) ? chats : []).filter((c) => inWindow(c.createdAt));
  const incoming = roomChats.filter((c) => c.direction === '收到');
  const autoReplied = roomChats.filter((c) => c.direction === '自动回复');
  const blocked = incoming.filter((c) => c.filtered && c.filtered.pass === false);

  // 高互动话术段落归因：每条进站弹幕匹配最近播出的段落名
  const sortedLogs = logs.slice().sort((a, b) => Date.parse(a.createdAt || 0) - Date.parse(b.createdAt || 0));
  const segHot = {};
  for (const c of incoming) {
    const cms = Date.parse(c.createdAt || '');
    let segName = '通用时段';
    for (const l of sortedLogs) {
      if (Date.parse(l.createdAt || 0) <= cms) segName = l.name || l.type || '话术';
    }
    segHot[segName] = (segHot[segName] || 0) + 1;
  }
  const hotSegments = Object.keys(segHot)
    .map((name) => ({ name, bullets: segHot[name], plays: segCount[name] || 0 }))
    .sort((a, b) => b.bullets - a.bullets)
    .slice(0, 6);

  const topSegments = Object.keys(segCount)
    .map((name) => ({ name, count: segCount[name] }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);

  const missedTop = (Array.isArray(unmatchedBullets) ? unmatchedBullets : [])
    .slice()
    .sort((a, b) => (Number(b.hits) || 1) - (Number(a.hits) || 1))
    .slice(0, 8);

  const prodList = Array.isArray(products) ? products : [];
  const qIds = [];
  if (task) {
    if (task.productId) qIds.push(task.productId);
    if (task.activeProductId) qIds.push(task.activeProductId);
    if (Array.isArray(task.productQueue)) {
      for (const q of task.productQueue) {
        const pid = typeof q === 'string' ? q : (q && q.productId);
        if (pid) qIds.push(pid);
      }
    }
  }
  const uniqProdIds = [...new Set(qIds)];
  const productsMentioned = uniqProdIds.map((pid) => prodList.find((x) => x.id === pid)).filter(Boolean);
  const durationMinutes = Number(s.minutes) || Math.max(1, Math.round((endMs - startMs) / 60000));

  return {
    session: s,
    taskExists: !!task,
    taskName: (task && task.name) || s.task || '历史直播场次',
    platform: s.platform || (task && task.platform) || '抖音',
    durationMinutes,
    playCount: logs.length,
    typeCount,
    hotSegments,
    topSegments,
    barrageSummary: {
      incoming: incoming.length,
      autoReplied: autoReplied.length,
      blocked: blocked.length,
      replyRate: incoming.length ? Math.round((autoReplied.length / incoming.length) * 100) : 0,
    },
    metrics: {
      durationMinutes,
      totalPlays: logs.length,
      chatsCount: incoming.length,
      repliedCount: autoReplied.length,
      unmatchedCount: missedTop.length,
    },
    recentLogs: logs.slice(0, 25),
    missedTop,
    topUnmatched: missedTop,
    productsMentioned,
  };
}

module.exports = {
  parseHM,
  minutesOfDay,
  inHMWindow,
  resolveActiveProduct,
  nextProductInQueue,
  pickTimeSlot,
  evaluateAutoSchedule,
  buildSessionReview,
};
