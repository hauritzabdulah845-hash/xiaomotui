'use strict';
/**
 * 智讯云播 · 企业实名认证（F7）
 * ------------------------------------------------------------
 * 商户提交企业资料 → 平台审核（通过/驳回+原因）→ 状态商户端可见。
 * 敏感字段（联系人证件号）落库加密（secretbox 登记 realNameAuth.contactIdCard），
 * 所有对外视图一律脱敏；导出不含明文。未认证默认不阻断功能，
 * 是否强制由平台设置 requireRealNameAuth 控制（默认关）。
 */

const STATUSES = ['未认证', '审核中', '已认证', '已驳回'];

/** 证件号脱敏：保留前 6 后 4，中间打码 */
function maskIdCard(v) {
  const s = String(v || '');
  if (s.length <= 10) return s ? '******' : '';
  return s.slice(0, 6) + '********' + s.slice(-4);
}

/** 手机号脱敏：保留前 3 后 4 */
function maskPhone(v) {
  const s = String(v || '');
  if (s.length < 7) return s ? '******' : '';
  return s.slice(0, 3) + '****' + s.slice(-4);
}

/** 品牌名称：接受数组或逗号/换行分隔字符串，最多 9 个 */
function normalizeBrands(input) {
  const arr = Array.isArray(input)
    ? input.map((x) => String(x || '').trim()).filter(Boolean)
    : String(input || '').split(/[,，\n;；]+/).map((x) => x.trim()).filter(Boolean);
  return arr.map((x) => x.slice(0, 30)).slice(0, 9);
}

/** 营业执照 data URL 校验：图片类型 + ≤5MB */
function checkLicense(dataUrl) {
  const s = String(dataUrl || '');
  const m = s.match(/^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (!m) return { ok: false, reason: '营业执照请上传图片（PNG/JPG/WebP）' };
  const bytes = Math.floor((m[2].length * 3) / 4);
  if (bytes > 5 * 1024 * 1024) return { ok: false, reason: '营业执照图片不能超过 5MB' };
  return { ok: true, ext: m[1] === 'jpeg' ? 'jpg' : m[1], bytes };
}

/**
 * 校验提交表单，返回 { ok, errors, clean }（clean 不含执照 dataUrl 本体，另行落文件）。
 */
function validateSubmission(p = {}) {
  const errors = [];
  const clean = {
    enterpriseName: String(p.enterpriseName || '').trim().slice(0, 100),
    industry: String(p.industry || '').trim().slice(0, 50),
    creditCode: String(p.creditCode || '').trim().toUpperCase().slice(0, 18),
    address: String(p.address || '').trim().slice(0, 200),
    detailAddress: String(p.detailAddress || '').trim().slice(0, 200),
    contactName: String(p.contactName || '').trim().slice(0, 30),
    contactPhone: String(p.contactPhone || '').trim().slice(0, 11),
    contactIdCard: String(p.contactIdCard || '').trim().toUpperCase().slice(0, 18),
    brandNames: normalizeBrands(p.brandNames),
    promise: p.promise === true || p.promise === '是' || p.promise === 'true',
  };
  if (clean.enterpriseName.length < 2) errors.push('请填写企业名称');
  if (!clean.industry) errors.push('请选择所属行业');
  if (!/^[0-9A-Z]{18}$/.test(clean.creditCode)) errors.push('统一社会信用代码应为 18 位字母/数字');
  if (!clean.address) errors.push('请填写通讯地址');
  if (!clean.detailAddress) errors.push('请填写详细地址');
  if (clean.contactName.length < 2) errors.push('请填写联系人姓名');
  if (!/^1\d{10}$/.test(clean.contactPhone)) errors.push('联系人手机号应为 11 位');
  if (!/^\d{17}[\dX]$/.test(clean.contactIdCard)) errors.push('联系人证件号应为 18 位');
  if (!clean.brandNames.length) errors.push('至少填写 1 个品牌名称（最多 9 个）');
  if (!clean.promise) errors.push('请勾选真实性承诺');
  return { ok: errors.length === 0, errors, clean };
}

/** 对外视图：证件号/手机号脱敏，永不返回明文 */
function publicView(rec) {
  if (!rec || typeof rec !== 'object') return { status: '未认证' };
  return {
    status: rec.status || '未认证',
    enterpriseName: rec.enterpriseName || '',
    industry: rec.industry || '',
    creditCode: rec.creditCode || '',
    address: rec.address || '',
    detailAddress: rec.detailAddress || '',
    contactName: rec.contactName || '',
    contactPhone: maskPhone(rec.contactPhone),
    contactIdCard: maskIdCard(rec.contactIdCard),
    brandNames: Array.isArray(rec.brandNames) ? rec.brandNames.slice() : [],
    licenseFile: rec.licenseFile || '',
    submittedAt: rec.submittedAt || '',
    reviewedAt: rec.reviewedAt || '',
    reviewReason: rec.reviewReason || '',
    reviewer: rec.reviewer || '',
  };
}

module.exports = { STATUSES, maskIdCard, maskPhone, normalizeBrands, checkLicense, validateSubmission, publicView };
