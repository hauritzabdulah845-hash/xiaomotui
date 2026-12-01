'use strict';
/**
 * 智讯云播 · 音色复刻状态轮询器
 *
 * 背景：阿里 DashScope 的 create_voice 是异步的 —— 返回 voice_id 时状态还是
 * PENDING，要 1–3 分钟才变 OK。之前只能靠用户手动点「复查」，体验上等于没复刻完。
 *
 * 本模块每 N 秒扫一遍所有租户里「真实模式 + 训练中」的音色，向服务商查一次状态，
 * 状态变化就落库。前端下一次 bootstrap 就能看到「训练完成」。
 *
 * 设计要点（踩过的坑）：
 *   1. 必须用 store.forEachTenant 显式进入租户上下文，否则 DB 代理拿不到租户；
 *   2. 每个音色记 pollCount / lastPolledAt，超过 maxPolls 或太旧就标失败，
 *      避免一个永远 PENDING 的音色让轮询器空转一辈子；
 *   3. 单轮内查询失败（网络抖动）不算失败，只累加 retries；连续 errorLimit 次才标失败；
 *   4. 有并发上限，避免一次开播前批量复刻把服务商打挂；
 *   5. 没配服务商 key 时直接跳过整轮，不产生无效请求。
 */

const { STATUS } = require('./voice-clone');

/**
 * @param {object} deps
 *   store           多租户 store（需要 forEachTenant）
 *   DB              DB 代理
 *   saveDB          () => void
 *   queryClone      (voiceId, settings) => Promise<{status}|null>
 *   realCapable     (settings) => boolean
 *   intervalMs      轮询间隔，默认 20s
 *   maxPolls        单个音色最多查多少次，默认 40（20s × 40 ≈ 13 分钟）
 *   maxAgeMs        超过这个年龄还没好就放弃，默认 30 分钟
 *   errorLimit      连续查询异常多少次标失败，默认 5
 *   concurrency     单轮并发上限，默认 3
 *   onEvent         (type, payload) => void，用于落审计/日志
 *   log             调试日志
 */
function startVoiceClonePoller(deps) {
  const d = deps || {};
  const intervalMs = Math.max(5000, Number(d.intervalMs) || 20000);
  const maxPolls = Math.max(1, Number(d.maxPolls) || 40);
  const maxAgeMs = Math.max(60000, Number(d.maxAgeMs) || 30 * 60 * 1000);
  const errorLimit = Math.max(1, Number(d.errorLimit) || 5);
  const concurrency = Math.max(1, Number(d.concurrency) || 3);

  let running = false;
  let stopped = false;
  const stats = { rounds: 0, checked: 0, became: 0, failed: 0, skipped: 0, errors: 0 };

  /** 单次轮询：返回本轮处理的音色数 */
  async function tick() {
    if (running || stopped) return 0;
    running = true;
    stats.rounds++;
    let handled = 0;

    try {
      /**
       * forEachTenant 是同步的，而查询是异步的 —— 不能把 await 塞进回调里
       * （回调返回后租户上下文就没了）。
       * 所以分三步：① 收集待查清单 ② 出上下文并发查询 ③ 回上下文写结果。
       */
      const jobs = [];
      d.store.forEachTenant(() => {
        let changed = false;
        for (const v of (d.DB.voiceClones || [])) {
          if (!v) continue;
          if (v.mode !== 'real') continue;
          if (!v.providerVoiceId) continue;
          if (v.status !== STATUS.PENDING) continue;

          const created = Date.parse(v.createdAt || '') || 0;
          const age = created ? Date.now() - created : 0;
          if (v.pollCount >= maxPolls) { fail(v, '轮询次数达到上限（' + maxPolls + ' 次）'); changed = true; continue; }
          if (age > maxAgeMs) { fail(v, '超过 ' + Math.round(maxAgeMs / 60000) + ' 分钟仍未就绪，请检查样本质量'); changed = true; continue; }

          jobs.push({ tenantId: curTenant(d), voiceId: v.providerVoiceId, localId: v.id, name: v.name });
        }
        if (changed) d.saveDB();
      });

      if (!jobs.length) {
        stats.skipped++;
        return 0;
      }

      // 出上下文：按 concurrency 分批查询
      const results = [];
      for (let i = 0; i < jobs.length; i += concurrency) {
        const batch = jobs.slice(i, i + concurrency);
        const out = await Promise.all(batch.map(async (j) => {
          try {
            const settings = settingsOf(d, j.tenantId);
            if (!d.realCapable(settings)) return { job: j, skip: true };
            const q = await d.queryClone(j.voiceId, settings);
            return { job: j, q };
          } catch (e) {
            return { job: j, error: e && e.message ? e.message : String(e) };
          }
        }));
        results.push(...out);
      }

      // 回上下文：写回结果
      const byTenant = new Map();
      for (const r of results) {
        if (!byTenant.has(r.job.tenantId)) byTenant.set(r.job.tenantId, []);
        byTenant.get(r.job.tenantId).push(r);
      }

      for (const [tenantId, list] of byTenant) {
        d.store.als.run(
          { tenantId, dataTenant: tenantId, userId: 'system', username: 'system', role: '系统', impersonate: false },
          () => {
            let changed = false;
            for (const r of list) {
              const v = (d.DB.voiceClones || []).find((x) => x.id === r.job.localId);
              if (!v) continue;
              handled++;
              stats.checked++;

              if (r.skip) { stats.skipped++; continue; }

              if (r.error) {
                v.pollErrors = (Number(v.pollErrors) || 0) + 1;
                v.lastPollError = String(r.error).slice(0, 200);
                v.pollCount = (Number(v.pollCount) || 0) + 1;
                v.lastPolledAt = new Date().toISOString();
                stats.errors++;
                if (v.pollErrors >= errorLimit) {
                  fail(v, '连续 ' + v.pollErrors + ' 次查询失败：' + v.lastPollError);
                  stats.failed++;
                }
                changed = true;
                continue;
              }

              const q = r.q;
              if (!q || !q.status) {
                v.pollCount = (Number(v.pollCount) || 0) + 1;
                v.lastPolledAt = new Date().toISOString();
                changed = true;
                continue;
              }

              v.pollCount = (Number(v.pollCount) || 0) + 1;
              v.lastPolledAt = new Date().toISOString();
              v.pollErrors = 0;

              if (q.status === STATUS.READY && v.status !== STATUS.READY) {
                v.status = STATUS.READY;
                v.trainedAt = new Date().toISOString();
                v.statusMessage = '云端复刻完成，可直接用于合成';
                v.failReason = '';
                stats.became++;
                if (d.onEvent) d.onEvent('ready', { tenantId, id: v.id, name: v.name, voiceId: v.providerVoiceId });
              } else if (q.status === STATUS.FAILED) {
                fail(v, '服务商返回 UNDEPLOYED：音色部署失败，通常是样本质量或时长不达标');
                stats.failed++;
                if (d.onEvent) d.onEvent('failed', { tenantId, id: v.id, name: v.name, reason: v.failReason });
              }
              changed = true;
            }
            if (changed) d.saveDB();
          }
        );
      }

      if (d.log && handled) d.log('轮询 ' + handled + ' 个音色，就绪 ' + stats.became + '，失败 ' + stats.failed);
      return handled;
    } catch (e) {
      stats.errors++;
      if (d.onError) d.onError(e);
      return handled;
    } finally {
      running = false;
    }
  }

  function fail(v, reason) {
    v.status = STATUS.FAILED;
    v.failReason = String(reason || '').slice(0, 500);
    v.failedAt = new Date().toISOString();
  }

  const timer = setInterval(() => { tick().catch(() => {}); }, intervalMs);
  if (timer.unref) timer.unref();

  return {
    tick,
    stats,
    intervalMs,
    maxPolls,
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/** 当前 AsyncLocalStorage 里的租户 id */
function curTenant(d) {
  const ctx = d.store.als && d.store.als.getStore ? d.store.als.getStore() : null;
  return (ctx && (ctx.dataTenant || ctx.tenantId)) || '';
}

/** 读某租户的 settings（明文，用于判断是否配了 key） */
function settingsOf(d, tenantId) {
  try {
    const set = d.store.loadData ? d.store.loadData(tenantId) : null;
    const s = set && set.settings;
    return (s && !Array.isArray(s)) ? s : {};
  } catch (e) {
    return {};
  }
}

module.exports = { startVoiceClonePoller };
