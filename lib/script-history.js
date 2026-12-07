'use strict';
/**
 * v2.6 P1-1 话术历史记录：90 天保留期（以服务端时间为准）纯函数，零 IO
 * ─────────────────────────────────────────────────────────────
 * 口径：
 *   · 保留期 90 天，截止点 = 服务端当前时间 − 90 天；前端只展示服务端
 *     返回的 total / retentionDays / serverNow，不自己算保留期。
 *   · createdAt 解析失败的记录不删除（不因时间格式问题丢用户数据），
 *     只按时间倒序排在列表里。
 *   · 过期记录由服务端在读取历史时清理（见 server.js /api/scripts/history），
 *     这里只负责划分“保留 / 过期”，不写库。
 */

const SCRIPT_HISTORY_RETENTION_DAYS = 90;
const SCRIPT_HISTORY_RETENTION_MS = SCRIPT_HISTORY_RETENTION_DAYS * 86400000;

/** 保留期截止点（毫秒时间戳）：早于该点的记录视为过期 */
function scriptHistoryCutoffMs(nowMs) {
  const now = Number(nowMs);
  const base = Number.isFinite(now) ? now : Date.now();
  return base - SCRIPT_HISTORY_RETENTION_MS;
}

function parseScriptCreatedAt(value) {
  const t = Date.parse(String(value || ''));
  return Number.isFinite(t) ? t : null;
}

/**
 * 划分话术库记录。
 * @param {Array} scripts 话术库全量记录（DB.scripts）
 * @param {number} nowMs 服务端当前时间（毫秒时间戳）
 * @returns {{ items: Array, total: number, expiredIds: Array, expiredCount: number,
 *   retentionDays: number, serverNow: string }} items 为保留期内的记录，按创建时间倒序；
 *   expiredIds 为过期记录的 id，供调用方清理。
 */
function filterScriptHistory(scripts, nowMs) {
  const now = Number(nowMs);
  const base = Number.isFinite(now) ? now : Date.now();
  const cutoff = base - SCRIPT_HISTORY_RETENTION_MS;
  const items = [];
  const expiredIds = [];
  for (const s of Array.isArray(scripts) ? scripts : []) {
    if (!s || typeof s !== 'object') continue;
    const t = parseScriptCreatedAt(s.createdAt);
    if (t != null && t < cutoff) {
      if (s.id) expiredIds.push(s.id);
      continue;
    }
    items.push(s);
  }
  items.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  return {
    items,
    total: items.length,
    expiredIds,
    expiredCount: expiredIds.length,
    retentionDays: SCRIPT_HISTORY_RETENTION_DAYS,
    serverNow: new Date(base).toISOString(),
  };
}

module.exports = {
  SCRIPT_HISTORY_RETENTION_DAYS,
  SCRIPT_HISTORY_RETENTION_MS,
  scriptHistoryCutoffMs,
  parseScriptCreatedAt,
  filterScriptHistory,
};
