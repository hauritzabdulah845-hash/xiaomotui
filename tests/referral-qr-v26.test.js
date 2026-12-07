/**
 * H5 v2.6 P1-3 推荐注册加「保存二维码」，客户专员空状态改商户口吻
 *
 * 覆盖：
 * 1. 静态：推荐注册有「保存二维码」（与复制邀请链接并列）、保存走 Blob 下载；
 *    客户专员未配置时商户口吻空状态，不出现 PC 后台操作说明；
 *    已配置时仍显示二维码 + 联系方式 + 复制
 * 2. 单元：referralQrFileName（品牌名拼文件名、非法字符清洗、空品牌回退）
 *
 * 运行：node --test tests/referral-qr-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

function fnBody(src, name) {
  const start = src.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'h5.js 缺少 ' + name);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) { i++; break; } }
  }
  return src.slice(start, i);
}

/* -------------------- 1. 静态 -------------------- */

test('静态：推荐注册有「保存二维码」，与复制邀请链接并列', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  assert.ok(h5.includes('function saveQrSvgH5('), '应有保存二维码 helper');
  assert.ok(h5.includes('function referralQrFileName('), '应有二维码文件名纯函数');
  assert.ok(h5.includes('id="refSaveBtn">保存二维码'), '推荐注册应有「保存二维码」按钮');
  assert.ok(h5.includes('id="refCopyBtn">复制邀请链接'), '「复制邀请链接」应保留');
  const sheet = fnBody(h5, 'openReferralSheet');
  assert.ok(sheet.indexOf('refSaveBtn') < sheet.indexOf('refCopyBtn'), '保存二维码应与复制邀请链接并列（在复制之前）');
  assert.ok(sheet.includes('saveQrSvgH5(qrSvg'), '保存应把当前邀请二维码 SVG 存为文件');
  assert.ok(h5.includes('image/svg+xml'), '应以 SVG 文件形式保存');
  const saver = fnBody(h5, 'saveQrSvgH5');
  assert.ok(saver.includes("new Blob([s], { type: 'image/svg+xml"), '应以 Blob 下载 SVG');
  assert.ok(saver.includes('.download ='), '应触发浏览器下载');
  assert.ok(sheet.includes("toast(ok ? '二维码已保存'"), '保存成功应有提示');
});

test('静态：客户专员未配置时商户口吻空状态，不出现 PC 后台操作说明', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const sheet = fnBody(h5, 'openSpecialistSheet');
  assert.ok(sheet.includes('暂未添加客户专员信息'), '未配置时应显示商户口吻「暂未添加客户专员信息」');
  assert.ok(!sheet.includes('PC 后台'), '客户专员页不应出现 PC 后台操作说明');
  assert.ok(!sheet.includes('OEM 品牌'), '客户专员页不应出现 OEM 品牌操作说明');
  assert.ok(!sheet.includes('暂未配置客户专员二维码'), '不应再有旧的内部操作提示文案');
});

test('静态：客户专员已配置时仍显示二维码 + 联系方式 + 复制', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const sheet = fnBody(h5, 'openSpecialistSheet');
  assert.ok(sheet.includes('qr-frame'), '已配置时应显示二维码');
  assert.ok(sheet.includes('客服热线 / 微信'), '已配置时应显示联系方式');
  assert.ok(sheet.includes('id="spCopyBtn">复制'), '已配置时应保留复制联系方式');
  assert.ok(sheet.includes("copyTextH5(contact, '已复制联系方式')"), '复制应仍走 copyTextH5');
});

/* -------------------- 2. 单元 -------------------- */

test('P1-3 referralQrFileName：品牌名拼文件名、非法字符清洗、空品牌回退', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const fn = new Function(fnBody(h5, 'referralQrFileName') + '; return referralQrFileName;')();
  assert.equal(fn('智讯云播'), '邀请二维码-智讯云播.svg');
  assert.equal(fn(''), '邀请二维码.svg');
  assert.equal(fn(null), '邀请二维码.svg');
  assert.equal(fn('A/B:C*D'), '邀请二维码-ABCD.svg', '文件名非法字符应清洗掉');
  assert.equal(fn('  智讯云播  '), '邀请二维码-智讯云播.svg');
});
