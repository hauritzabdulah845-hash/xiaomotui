'use strict';
/**
 * 弹幕回复合并窗口。
 *
 * 直播间弹幕是突发式的：3 秒内可能连着来 5 条"多少钱""有货吗""包邮吗"。
 * 一条一条各回一遍既吵又费算力，也不像真人。参考系统的做法是：
 * 一个窗口内（默认 3 秒、最多 3 条）攒着，窗口结束合成**一次**回复。
 *
 * 这里的实现刻意保持"纯内存、不碰 DB"：
 *   · 每条弹幕 enqueue 后返回一个 Promise，窗口关闭时一起 resolve；
 *   · 只有**第一个**入队的那条是 leader，负责生成并写入那一条回复，
 *     其余 follower 只拿到"已并入本次回复"的结果 —— 避免 N 条各写一条自动回复；
 *   · 条数达到上限立即触发，不必等满窗口；
 *   · 窗口内完全相同的文本（刷屏）只算一次。
 *
 * 之所以用 Promise 而不是后台定时任务：定时任务会脱离请求的 AsyncLocalStorage 租户上下文，
 * 得手动 re-enter；而 await 是同一上下文，写完直接返回给调用方，不会串租户。
 */

const MIN_WINDOW_MS = 100;
const MAX_WINDOW_MS = 5000;
const DEFAULT_WINDOW_MS = 3000;
const DEFAULT_MAX_ITEMS = 3;

function clampInt(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function createMerger() {
  /** key → { items:[{text,meta}], waiters:[{resolve}], timer, startedAt } */
  const buffers = new Map();
  let flushes = 0;
  let mergedItems = 0;

  function snapshot(buf) {
    const texts = [];
    let dupes = 0;
    for (const it of buf.items) {
      const t = String(it.text || '');
      if (texts.includes(t)) { dupes += 1; continue; }
      texts.push(t);
    }
    return {
      items: buf.items.slice(),
      texts,
      mergedText: texts.join(' ｜ '),
      count: buf.items.length,
      unique: texts.length,
      dupes,
      elapsedMs: Date.now() - buf.startedAt,
    };
  }

  function flush(key) {
    const buf = buffers.get(key);
    if (!buf) return;
    buffers.delete(key);
    if (buf.timer) clearTimeout(buf.timer);
    const snap = snapshot(buf);
    flushes += 1;
    mergedItems += snap.count;
    buf.waiters.forEach((w, i) => {
      w.resolve(Object.assign({}, snap, { leader: i === 0, waiterIndex: i }));
    });
  }

  /**
   * 入队一条弹幕，返回窗口关闭时的合并结果。
   * @param {string} key 隔离键（含租户与房间）
   * @param {{text:string, meta?:object}} item
   * @param {{windowMs?:number, maxItems?:number}} opts
   */
  function enqueue(key, item, opts = {}) {
    const windowMs = clampInt(opts.windowMs, MIN_WINDOW_MS, MAX_WINDOW_MS, DEFAULT_WINDOW_MS);
    const maxItems = clampInt(opts.maxItems, 2, 20, DEFAULT_MAX_ITEMS);
    const k = String(key || 'local');

    let buf = buffers.get(k);
    if (!buf) {
      buf = { items: [], waiters: [], timer: null, startedAt: Date.now() };
      buffers.set(k, buf);
    }
    buf.items.push({ text: String(item && item.text != null ? item.text : ''), meta: (item && item.meta) || {} });

    const p = new Promise((resolve) => buf.waiters.push({ resolve }));

    // 条数够了立即合并；否则等窗口自然关闭
    if (buf.items.length >= maxItems) {
      if (buf.timer) clearTimeout(buf.timer);
      flush(k);
    } else if (!buf.timer) {
      buf.timer = setTimeout(() => flush(k), windowMs);
    }
    return p;
  }

  function pending(key) {
    const buf = buffers.get(String(key || 'local'));
    return buf ? buf.items.length : 0;
  }

  function stats() {
    return { pendingKeys: buffers.size, flushes, mergedItems };
  }

  function clear() {
    for (const [, buf] of buffers) if (buf.timer) clearTimeout(buf.timer);
    buffers.clear();
  }

  return { enqueue, pending, stats, clear };
}

module.exports = { createMerger, MIN_WINDOW_MS, MAX_WINDOW_MS, DEFAULT_WINDOW_MS, DEFAULT_MAX_ITEMS };
