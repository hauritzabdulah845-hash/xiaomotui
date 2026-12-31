'use strict';
/* 客户专员微信二维码 + 联系方式两行显示（用户上传微信扫码图后）：
 * - 默认二维码落 public/img/support-qr.png，品牌空/非法二维码时 publicBrandView 与 normalize 都落默认图，
 *   已填合法 URL（https / 站内路径）保留可覆盖；
 * - 客户专员页联系方式拆成微信一行、电话一行（supportContactLinesH5），不再用 break-all，
 *   避免电话号码被截断拆到两行中间。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const brand = require('../lib/brand');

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

test('默认客户专员二维码：文件存在且为 PNG，品牌默认/公开下发都指向它', () => {
  const qrPath = path.join(ROOT, 'public/img/support-qr.png');
  assert.ok(fs.existsSync(qrPath), 'public/img/support-qr.png 应存在');
  const buf = fs.readFileSync(qrPath);
  assert.equal(buf.readUInt32BE(0), 0x89504e47, '应为 PNG 文件');
  assert.ok(buf.length > 10000, '二维码文件不应为空/占位，实际 ' + buf.length);
  assert.equal(brand.DEFAULT_SUPPORT_QR_URL, '/img/support-qr.png');
  assert.equal(brand.defaultBrand().supportQrUrl, '/img/support-qr.png');
  assert.equal(brand.publicBrandView(null).supportQrUrl, '/img/support-qr.png');
  assert.equal(brand.publicBrandView({}).supportQrUrl, '/img/support-qr.png');
});

test('二维码归一化：空/非法落默认图，合法 URL 保留可覆盖', () => {
  assert.equal(brand.cleanSupportQrUrl(''), '/img/support-qr.png');
  assert.equal(brand.cleanSupportQrUrl('javascript:alert(1)'), '/img/support-qr.png');
  assert.equal(brand.cleanSupportQrUrl('/img/my-qr.png'), '/img/my-qr.png');
  assert.equal(brand.cleanSupportQrUrl('https://cdn.example.com/qr.webp'), 'https://cdn.example.com/qr.webp');
  assert.equal(brand.normalizeBrand({ supportQrUrl: '' }).supportQrUrl, '/img/support-qr.png');
  assert.equal(brand.normalizeBrand({ name: '改名' }, { supportQrUrl: 'https://cdn.example.com/qr.webp' }).supportQrUrl, 'https://cdn.example.com/qr.webp');
});

test('supportContactLinesH5：微信与电话拆两行，单段联系方式不强行拆', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const fn = new Function(fnBody(h5, 'supportContactLinesH5') + '; return supportContactLinesH5;')();
  assert.deepEqual(fn('微信 LKYSYS001 · 电话 18874413798'), ['微信 LKYSYS001', '电话 18874413798']);
  assert.deepEqual(fn('微信 abc123'), ['微信 abc123']);
  assert.deepEqual(fn('13900001111'), ['13900001111']);
  assert.deepEqual(fn('微信 abc123 电话 13900001111'), ['微信 abc123', '电话 13900001111']);
  assert.deepEqual(fn(''), []);
  assert.deepEqual(fn(null), []);
});

test('静态：客户专员页用两行渲染 + 默认二维码兜底，不再 break-all 整段联系方式', () => {
  const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
  const sheet = fnBody(h5, 'openSpecialistSheet');
  assert.ok(sheet.includes('/img/support-qr.png'), '客户专员页应兜底平台默认微信二维码');
  assert.ok(sheet.includes('contactLines.map'), '联系方式应逐行渲染为两行');
  assert.ok(!sheet.includes('word-break:break-all'), '不应再用 break-all 导致电话号码被截断拆行');
  assert.ok(sheet.includes('客服热线 / 微信'), '应保留联系方式小标签');
  assert.ok(sheet.includes("copyTextH5(contact, '已复制联系方式')"), '复制联系方式行为应保留');
});

test('后台品牌列表下发前也归一化二维码，PC 弹窗说明与新语义一致', () => {
  const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const hits = server.match(/supportQrUrl: brandLib\.cleanSupportQrUrl\(b\.supportQrUrl\)/g) || [];
  assert.ok(hits.length >= 2, 'overview 与 /api/platform/brands 两处都应归一化二维码，实际 ' + hits.length);
  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.ok(appJs.includes('留空使用平台默认微信二维码'), 'PC 品牌弹窗应说明留空落默认二维码');
});
