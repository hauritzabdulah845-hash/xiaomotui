'use strict';
/**
 * 智讯云播 · 预置 vs 自建 的资产归属标记（纯函数，零 IO）
 * ──────────────────────────────────────────────────────────────
 * 为什么需要：
 *   新租户开通时会自动塞进「示例 · 私域经营打法」开播任务、试用直播位、
 *   示例商品、系统音色等。这些是「样例」，不是客户自己的资产。
 *   之前前端把 liveTasks.length 直接当「开播任务」数量显示，新号一进首页就是
 *   1 个任务、席位 0/1、余额 205 小时 —— 客户第一反应是「这数据不对吧」。
 *
 * 口径（唯一真相，server / 前端 / 测试共用）：
 *   · origin: 'preset' = 系统预置样例（可一键清理，不计入「我的」统计）
 *   · origin: 'user'   = 客户自己建的（含客户在预置样例上改过的）
 *   · 缺省字段（老数据）按 user 处理：老租户的东西就是老租户的，
 *     不能因为升级把人家自建的资产判成样例。
 *
 * 迁移：老库里预置的示例任务没有 origin 字段，靠 PRESET_MARKERS 里的名字
 * 特征识别（见 inferOrigin），只读判断、不回写库。
 */

const ORIGIN = { PRESET: 'preset', USER: 'user' };

/** 预置资产的名字特征（老数据没有 origin 字段时兜底识别，只读不回写） */
const PRESET_MARKERS = {
  liveTasks: [/^示例\s*[·・]/, /^示例/],
  products: [/（示例商品）$/, /(^|\s)示例商品$/],
  liveSeats: [/（试用）$/],
  scripts: [/^【行业模板】/, /^行业模板/],
};

/** 是否预置资产：显式 origin=preset 优先，其次按名字特征兜底 */
function isPreset(collection, item) {
  if (!item || typeof item !== 'object') return false;
  if (String(item.origin || '') === ORIGIN.PRESET) return true;
  if (String(item.origin || '') === ORIGIN.USER) return false;
  const markers = PRESET_MARKERS[collection];
  if (!markers) return false;
  const name = String(item.name || item.title || '');
  return markers.some((re) => re.test(name));
}

/** 归一化：返回 'preset' | 'user' */
function inferOrigin(collection, item) {
  return isPreset(collection, item) ? ORIGIN.PRESET : ORIGIN.USER;
}

/** 给集合里每条记录打 origin（不改原数组，返回新数组） */
function tagCollection(collection, list) {
  return (Array.isArray(list) ? list : []).map((x) =>
    Object.assign({}, x, { origin: inferOrigin(collection, x) }));
}

/**
 * 统计：总数 / 预置数 / 自建数。
 * 前端首页「开播任务 6」应该显示 mine（自建），preset 单独标注「含 N 个示例」。
 */
function splitCount(collection, list) {
  const arr = Array.isArray(list) ? list : [];
  const preset = arr.filter((x) => isPreset(collection, x)).length;
  return { total: arr.length, preset, mine: arr.length - preset };
}

/** 「我的」列表：默认只返回自建；includePreset=true 时预置排后面并带标记 */
function listForUser(collection, list, opts) {
  const o = opts || {};
  const arr = tagCollection(collection, list);
  if (o.includePreset === false) return arr.filter((x) => x.origin === ORIGIN.USER);
  if (o.presetLast === false) return arr;
  const mine = arr.filter((x) => x.origin === ORIGIN.USER);
  const preset = arr.filter((x) => x.origin === ORIGIN.PRESET);
  return mine.concat(preset);
}

/** 预置资产 id 列表（清理示例时用） */
function presetIds(collection, list) {
  return (Array.isArray(list) ? list : [])
    .filter((x) => isPreset(collection, x))
    .map((x) => String(x.id || ''))
    .filter(Boolean);
}

module.exports = {
  ORIGIN, PRESET_MARKERS,
  isPreset, inferOrigin, tagCollection, splitCount, listForUser, presetIds,
};
