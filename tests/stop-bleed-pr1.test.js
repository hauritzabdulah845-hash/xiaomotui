'use strict';
/* 审查修复 PR1（止血）：客服假号 / 文案降级 / 模拟不自动开播 / 联系开通 / 弹幕空链接 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const brand = require('../lib/brand');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const h5 = read('public/js/h5.js');
const app = read('public/js/app.js');
const server = read('server.js');
const download = read('public/download.html');

test('客服：默认客服生效，历史假号/空值落默认，真实号保留', () => {
  assert.equal(brand.defaultBrand().supportContact, brand.DEFAULT_SUPPORT_CONTACT);
  assert.equal(brand.normalizeBrand({ supportContact: '400-888-1234' }).supportContact, brand.DEFAULT_SUPPORT_CONTACT);
  assert.equal(brand.publicBrandView({ supportContact: '400-888-1234' }).supportContact, brand.DEFAULT_SUPPORT_CONTACT);
  assert.equal(brand.normalizeBrand({ supportContact: '' }).supportContact, brand.DEFAULT_SUPPORT_CONTACT);
  assert.equal(brand.publicBrandView({ supportContact: '' }).supportContact, brand.DEFAULT_SUPPORT_CONTACT);
  assert.equal(brand.normalizeBrand({ supportContact: 'wx_kefu_01' }).supportContact, 'wx_kefu_01');
  assert.equal(brand.publicBrandView({ supportContact: 'wx_kefu_01' }).supportContact, 'wx_kefu_01');
  assert.ok(!server.includes("value: '400-888-1234'"), '种子数据不得再写假号');
});

test('客服后台入口：默认品牌可编辑、未配置有醒目警告与填写按钮', () => {
  assert.match(app, /填写客服联系方式/);
  assert.match(app, /客服联系方式未配置/);
  assert.match(app, /__createDefault/);
  assert.match(app, /客服联系方式（必填真实电话\/微信/);
});

test('登录页关注册时有开通指引（PC+H5）', () => {
  assert.match(app, /还没有账号？<\/b>当前为人工开通/);
  assert.match(h5, /还没有账号？<\/b>当前为人工开通/);
});

test('弹幕文案按平台如实，不再承诺 13 平台直连/自动进来', () => {
  for (const src of [h5, app, download]) {
    assert.ok(!src.includes('13平台') && !src.includes('13 平台'), '商家可见文案不得出现 13 平台');
    assert.ok(!src.includes('弹幕自动进来'));
  }
  assert.match(h5, /抖音填链接采集（待真机实测/);
  assert.match(h5, /快手需电脑伴侣|快手：需电脑伴侣/);
  assert.match(app, /抖音填链接待实测 \/ B站贴链接 \/ 快手电脑伴侣/);
  assert.match(download, /抖音填链接采集（待真机实测）· B站贴链接 · 快手电脑伴侣/);
  assert.ok(!download.includes('功能一致'));
  assert.ok(!download.includes('约 5MB'));
});

test('AI 话术/改写：本地模板醒目标注不是大模型', () => {
  assert.match(h5, /本地模板整理，不是大模型生成/);
  assert.ok(!h5.includes('行业结构化引擎'));
  assert.match(h5, /rewriteModelStatus/);
});

test('模拟按钮标注模拟且未开播不自动真开播', () => {
  assert.match(h5, /模拟·欢迎进场/);
  assert.match(h5, /模拟测试<\/b>：未开播时只在页面内演示，不开播、不计费/);
  assert.ok(!h5.includes('正在为您自动开播'));
  const simFn = h5.slice(h5.indexOf('async function triggerLiveSimulation'), h5.indexOf('function openForceInsertSheet'));
  assert.ok(!simFn.includes('startLiveTask'), '模拟函数不得调用开播接口');
  const insertFn = h5.slice(h5.indexOf('function openForceInsertSheet'), h5.indexOf('function openBarrageConnectSheet'));
  assert.ok(!insertFn.includes('startLiveTask'), '手动插播不得自动开播');
  assert.match(insertFn, /插播不会自动开播/);
});

test('在线充值改名联系开通/兑换码，套餐买不了置灰人话提示（PC+H5）', () => {
  assert.ok(!h5.includes('在线充值</button>') && !h5.includes('>在线购买套餐<'));
  assert.match(h5, /联系开通 \/ 输入兑换码/);
  assert.match(h5, /暂不可购买：价格与额度待平台审核，请联系客服/);
  assert.match(h5, /pk\.purchasable === true/);
  assert.match(app, /联系开通 \/ 套餐/);
  assert.match(app, /p\.purchasable === false/);
  assert.match(app, /暂不可购买：价格与额度待平台审核/);
  assert.match(app, /这里不能在线付款/);
});

test('贴弹幕链接：空链接前端+服务端拦截，状态不谎报已连接', () => {
  assert.match(h5, /空链接不能开始采集/);
  assert.match(app, /空链接不能开始采集/);
  assert.match(server, /空链接不能启动弹幕采集/);
  assert.ok(!h5.includes('已配置直连采集通道'));
  assert.match(h5, /尚未确认连通：请看状态与已采条数，未采到不算接通/);
  assert.match(app, /尚未确认连通：请看已采条数，未采到不算接通/);
});
