'use strict';
/**
 * 直播播控定时器
 * ─────────────────────────────────────────────────────────────
 * 每 N 秒遍历所有正常租户，对「直播中」的任务跑一次 eng.tick()：
 *   · 跨段 → 记一条「话术」播报
 *   · 到点 → 记一条「报时」
 *   · 冷场 → 记一条「插话」
 *
 * 为什么用 forEachTenant 而不是在请求里做：
 *   租户上下文是 AsyncLocalStorage，定时器不在请求链里，
 *   必须由 store.forEachTenant 显式进入租户再写库，否则 DB 代理拿不到租户。
 *
 * 约束：单进程。多实例部署时同一任务会被多次推进，需要换成
 *       「按任务加锁 / 只让 leader 实例跑」的方案（README 已记录）。
 */

function startLiveTicker({ store, DB, eng, saveDB, intervalMs = 5000, onError, skipTask } = {}) {
  let ticking = false;
  const timer = setInterval(() => {
    if (ticking) return; // 上一轮还没跑完就跳过，避免堆积
    ticking = true;
    try {
      store.forEachTenant(() => {
        const tasks = (DB.liveTasks || []).filter((t) => t && t.status === eng.STATUS.LIVE);
        if (!tasks.length) return 0;
        const t0 = Date.now();
        let changed = false;
        for (const task of tasks) {
          // 有播放器连着 WS hub 时，播报由 hub 推进并落流水；ticker 再跑会双写同一流水表
          if (skipTask && skipTask(task)) continue;
          let r;
          try {
            r = eng.tick(task, t0, { online: Number(task.online) || 0 });
          } catch (e) {
            if (onError) onError(e, task);
            continue;
          }
          if (!r.events.length) continue;
          Object.assign(task, r.task);
          const v = eng.voicePlan(task, t0);
          if (!Array.isArray(DB.livePlayLogs)) DB.livePlayLogs = [];
          for (const ev of r.events) {
            DB.livePlayLogs.unshift({
              id: require('crypto').randomBytes(8).toString('hex'),
              taskId: task.id,
              task: task.name,
              type: ev.type,
              name: ev.name || '',
              text: String(ev.text || '').slice(0, 2000),
              chars: Number(ev.chars) || String(ev.text || '').replace(/\s+/g, '').length,
              voice: v.voiceId || '',
              createdAt: new Date(t0).toISOString(),
            });
          }
          if (DB.livePlayLogs.length > 2000) DB.livePlayLogs.length = 2000;
          changed = true;
        }
        if (changed) saveDB();
        return tasks.length;
      });
    } catch (e) {
      if (onError) onError(e, null);
    } finally {
      ticking = false;
    }
  }, Math.max(2000, Number(intervalMs) || 5000));
  if (timer.unref) timer.unref();
  return timer;
}

module.exports = { startLiveTicker };
