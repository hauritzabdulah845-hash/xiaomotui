'use strict';
/**
 * APP 版本发布配置（平台 settings，平台租户 DB.settings）
 * ─────────────────────────────────────────────────────────────
 * 字段（全部存在平台 settings 里，后台 OEM 页「APP 版本发布」维护）：
 *   appVersionCode            int     最新版本号（与 Android versionCode 对应，递增整数）
 *   appVersionName            string  展示版本号（如 2.4.1）
 *   appApkUrl                 string  APK 下载地址（绝对 URL 或 / 开头的站内路径；留空用默认路径）
 *   appChangelog              string  更新说明（多行文本）
 *   appForceUpdate             bool    强制升级（壳弹窗不可取消）
 *   appMinSupportedVersionCode int     最低支持版本（低于此版本的壳强制升级）
 *   appWebVersion              string  H5 热更新展示版本号（选填，留空回退服务端产品版本）
 *   appWebChangelog            string  H5 热更新说明（选填，填写后用户在 H5 启动/回前台弹出一次）
 *   appWebUpdatedAt            string  H5 热更新说明最近修改时间（ISO，自动写入，用于去重已读）
 *
 * enabled 口径：appVersionCode > 0 才算已发布 APK；未发布时公开接口返回 enabled:false，
 * 壳据此不弹 APK 升级提示，下载页显示「敬请期待」。H5 热更新公告独立于 APK enabled。
 */

/** APK 默认站内路径：把构建产物放进 public/download/ 即可（静态服务直接托管） */
const DEFAULT_APK_PATH = '/download/zhixun-livecloud.apk';

function toInt(v, dflt) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : (dflt || 0);
}

/** 平台 settings → 归一后的版本配置（内部口径，含 enabled 判定） */
function normalizeAppVersionConfig(settings) {
  const s = settings || {};
  const versionCode = Math.max(0, toInt(s.appVersionCode, 0));
  const minSupported = Math.max(0, toInt(s.appMinSupportedVersionCode, 0));
  return {
    enabled: versionCode > 0,
    versionCode,
    versionName: String(s.appVersionName || '').trim(),
    apkUrlRaw: String(s.appApkUrl || '').trim(),
    changelog: String(s.appChangelog || '').trim(),
    forceUpdate: s.appForceUpdate === true,
    minSupportedVersionCode: minSupported,
    webVersion: String(s.appWebVersion || '').trim(),
    webChangelog: String(s.appWebChangelog || '').trim(),
    webUpdatedAt: String(s.appWebUpdatedAt || '').trim(),
  };
}

/** apkUrl 归一：空 → 默认站内路径；/ 开头 → 拼当前域名；http(s) → 原样 */
function resolveApkUrl(raw, baseUrl) {
  const u = String(raw || '').trim() || DEFAULT_APK_PATH;
  if (/^https?:\/\//i.test(u)) return u;
  const base = String(baseUrl || '').replace(/\/+$/, '');
  return base + (u.startsWith('/') ? u : '/' + u);
}

/** 公开接口 /api/app/version 的 data 视图（壳、H5 热更新与下载页共用） */
function publicAppVersion(settings, baseUrl, opts) {
  const c = normalizeAppVersionConfig(settings);
  const o = opts || {};
  return {
    enabled: c.enabled,
    versionCode: c.versionCode,
    versionName: c.versionName,
    apkUrl: c.enabled ? resolveApkUrl(c.apkUrlRaw, baseUrl) : '',
    changelog: c.changelog,
    forceUpdate: c.forceUpdate,
    minSupportedVersionCode: c.minSupportedVersionCode,
    webVersion: c.webVersion || String(o.defaultWebVersion || '').trim(),
    webChangelog: c.webChangelog,
    webUpdatedAt: c.webUpdatedAt,
    webBuild: String(o.webBuild || '').trim(),
  };
}

/**
 * 后台保存前的校验：返回 { ok, msg, patch }。
 * patch 只含版本相关字段（归一类型），供 mergeSettings 写入平台 settings。
 */
function validateAppVersionPatch(data) {
  const d = data || {};
  const patch = {};
  if ('appVersionCode' in d) patch.appVersionCode = Math.max(0, toInt(d.appVersionCode, 0));
  if ('appVersionName' in d) patch.appVersionName = String(d.appVersionName || '').trim().slice(0, 32);
  if ('appApkUrl' in d) {
    const u = String(d.appApkUrl || '').trim();
    if (u && !/^https?:\/\//i.test(u) && !u.startsWith('/')) {
      return { ok: false, msg: 'APK 下载地址必须是 http(s) 完整地址或 / 开头的站内路径' };
    }
    patch.appApkUrl = u.slice(0, 512);
  }
  if ('appChangelog' in d) patch.appChangelog = String(d.appChangelog || '').trim().slice(0, 2000);
  if ('appForceUpdate' in d) patch.appForceUpdate = d.appForceUpdate === true;
  if ('appMinSupportedVersionCode' in d) patch.appMinSupportedVersionCode = Math.max(0, toInt(d.appMinSupportedVersionCode, 0));
  if ('appWebVersion' in d) patch.appWebVersion = String(d.appWebVersion || '').trim().slice(0, 32);
  if ('appWebChangelog' in d) patch.appWebChangelog = String(d.appWebChangelog || '').trim().slice(0, 2000);
  const vc = patch.appVersionCode;
  const ms = patch.appMinSupportedVersionCode;
  if (vc != null && ms != null && ms > vc) {
    return { ok: false, msg: '最低支持版本不能高于最新版本号' };
  }
  return { ok: true, patch };
}

/**
 * CI 发布接口（POST /api/app/publish）请求体 → settings 字段名。
 * 公开字段：versionCode/versionName/apkUrl/changelog/forceUpdate/minSupportedVersionCode/webVersion/webChangelog，
 * 映射后仍走 validateAppVersionPatch 统一校验与归一。
 */
function mapPublishBody(body) {
  const b = body || {};
  const d = {};
  if ('versionCode' in b) d.appVersionCode = b.versionCode;
  if ('versionName' in b) d.appVersionName = b.versionName;
  if ('apkUrl' in b) d.appApkUrl = b.apkUrl;
  if ('changelog' in b) d.appChangelog = b.changelog;
  if ('forceUpdate' in b) d.appForceUpdate = b.forceUpdate;
  if ('minSupportedVersionCode' in b) d.appMinSupportedVersionCode = b.minSupportedVersionCode;
  if ('webVersion' in b) d.appWebVersion = b.webVersion;
  if ('webChangelog' in b) d.appWebChangelog = b.webChangelog;
  return d;
}

module.exports = {
  DEFAULT_APK_PATH,
  normalizeAppVersionConfig,
  resolveApkUrl,
  publicAppVersion,
  validateAppVersionPatch,
  mapPublishBody,
};
