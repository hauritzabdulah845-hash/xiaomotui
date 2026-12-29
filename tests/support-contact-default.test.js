'use strict';
/* 默认客服配置：微信 LKYSYS001 / 电话 18874413798（用户确认）。
 * 存量为空或历史假号 400-888-1234 时生效；已填真实配置不覆盖。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const brand = require('../lib/brand');

const EXPECTED = '微信 LKYSYS001 · 电话 18874413798';
const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

test('默认客服常量含确认的微信与电话', () => {
  assert.equal(brand.DEFAULT_SUPPORT_CONTACT, EXPECTED);
  assert.equal(brand.defaultBrand().supportContact, EXPECTED);
});

test('空值/空白/历史假号在 normalize 与公开下发时都落默认客服', () => {
  for (const v of ['', '   ', null, undefined, '400-888-1234', ' 400-888-1234 ']) {
    assert.equal(brand.cleanSupportContact(v), EXPECTED, JSON.stringify(v));
    assert.equal(brand.normalizeBrand({ supportContact: v }).supportContact, EXPECTED, JSON.stringify(v));
    assert.equal(brand.publicBrandView({ supportContact: v }).supportContact, EXPECTED, JSON.stringify(v));
  }
  // 存量品牌对象（未走 normalize）公开下发也生效
  assert.equal(brand.publicBrandView(null).supportContact, EXPECTED);
  assert.equal(brand.publicBrandView({}).supportContact, EXPECTED);
});

test('已填真实配置不被默认覆盖', () => {
  for (const v of ['微信 abc123', '13900001111', '微信 LKYSYS002 · 电话 13900001111']) {
    assert.equal(brand.cleanSupportContact(v), v);
    assert.equal(brand.normalizeBrand({ supportContact: v }).supportContact, v);
    assert.equal(brand.publicBrandView({ supportContact: v }).supportContact, v);
    // 编辑其它字段（不传 supportContact）时保留存量真实配置
    assert.equal(brand.normalizeBrand({ name: '改名' }, { supportContact: v }).supportContact, v);
  }
});

test('后台品牌列表下发前也归一化，不再误报未配置', () => {
  const hits = server.match(/supportContact: brandLib\.cleanSupportContact\(b\.supportContact\)/g) || [];
  assert.ok(hits.length >= 2, 'overview 与 /api/platform/brands 两处都应归一化，实际 ' + hits.length);
});
