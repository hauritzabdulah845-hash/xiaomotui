/**
 * 小魔推对齐 · 生成链核销规则 / 售后信息
 * ------------------------------------------------------------
 * 背景：小魔推 AI 闪播的「AI 自动生成直播话术」录入字段是
 * 「商品名称、售价、卖点、核销规则、售后信息」（+ 上传商品素材）。
 * 本测试守护：这两项能完整流经
 *   products 素材库 → schema 登记 → formatProductContext → 生成 brief →
 *   variants 本地引擎（核销段/售后段真实值）→ server generateScriptPro 注入。
 *
 * 静态段只读源码，单元段用纯函数，不启动服务（生成链的线程级集成在 tests/script-rewrite-v26.test.js）。
 * 运行：node --test tests/script-generation-rules-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const live = require('../lib/live-assist');
const liveAi = require('../lib/live-ai');
const schemas = require('../lib/schema');

/* -------------------- 1. 静态：字段接入各层 -------------------- */

test('静态：schema 登记 products 的 rules / afterSales，server 保存两项', () => {
  const products = schemas.SCHEMAS && schemas.SCHEMAS.products
    ? schemas.SCHEMAS.products
    : (Object.values(schemas).find((x) => x && x.fields && x.fields.sellingPoints) || null);
  assert.ok(products, '应能解析 products schema');
  assert.equal(products.fields.rules, 'string', 'products 应登记 rules');
  assert.equal(products.fields.afterSales, 'string', 'products 应登记 afterSales');
  assert.equal(products.maxLength.rules, 500);
  assert.equal(products.maxLength.afterSales, 500);

  const srv = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.ok(srv.includes("rules: String(p.rules"), 'saveProduct 应保存 rules');
  assert.ok(srv.includes("afterSales: String(p.afterSales"), 'saveProduct 应保存 afterSales');
  assert.ok(srv.includes("const rules = String(p.rules"), 'generateScriptPro 应从请求或商品库解析 rules');
  assert.ok(srv.includes("const afterSales = String(p.afterSales"), 'generateScriptPro 应从请求或商品库解析 afterSales');
});

/* -------------------- 2. 单元：本地模板引擎 -------------------- */

test('buildScript/variants：团购核销段与售后段使用真实录入值', () => {
  const paras = live.buildScript({
    scene: 'groupbuy', platform: 'meituan', industry: '餐饮美食', style: 'store',
    product: '双人川味火锅套餐', selling: '鲜切吊龙 + 现熬锅底', price: '128元',
    rules: '下单后生成核销码，30 天内有效',
    afterSales: '七天无理由，过期自动退',
    seed: 't1',
  });
  const storeSeg = paras.find((p) => p.key === 'store');
  const trustSeg = paras.find((p) => p.key === 'trust');
  assert.ok(storeSeg, '团购骨架应有核销段');
  assert.ok(trustSeg, '团购骨架应有售后段');
  assert.match(storeSeg.text, /下单后生成核销码/);
  assert.match(storeSeg.text, /30 天内有效/);
  assert.match(trustSeg.text, /七天无理由/);
});

test('buildScript/variants：未传 rules / afterSales 时退回行业兜底口径（防空洞稿）', () => {
  const paras = live.buildScript({
    scene: 'goods', platform: 'douyin', industry: '家居日百', style: 'passion',
    product: '可转折折叠椅', selling: '轻量便携', price: '99元',
    seed: 't2',
  });
  const trustSeg = paras.find((p) => p.key === 'trust');
  assert.ok(trustSeg, '带货骨架应有售后段');
  // 行业兜底 guarantee 有内容，且不留空洞
  assert.ok(trustSeg.text.length > 40, '信任售后段不能为空洞');
});

test('variants：多版本稿中核销与售后值随同一 brief 传递且确定性稳定', () => {
  const brief = {
    scene: 'goods', platform: 'douyin', industry: '通用电商',
    product: '便携榨汁杯', selling: 'Type-C 充电', price: '79元',
    afterSales: '支持七天无理由退换',
    seed: 't3',
  };
  const v1 = live.variants(brief, 2);
  const v2 = live.variants(brief, 2);
  assert.equal(v1.length, 2);
  v1.forEach((v) => {
    const trustSeg = v.paras.find((p) => p.key === 'trust');
    assert.ok(trustSeg, '每版都应有信任售后段');
    assert.match(trustSeg.text, /支持七天无理由退换/);
  });
  assert.equal(JSON.stringify(v1), JSON.stringify(v2), '同 seed 同输入应逐字复现');
});

/* -------------------- 3. 单元：formatProductContext 注入 -------------------- */

test('formatProductContext：核销规则 / 售后信息进入生成依据上下文', () => {
  const prod = {
    name: '双人火锅套餐', price: 128, unit: '份', originPrice: 168,
    stock: 30, sellingPoints: ['鲜切不限量', '锅底全含'],
    params: '容量：双人份；口味：川味',
    notes: '回避收益承诺',
    rules: '下单后生成核销码，30 天内有效',
    afterSales: '七天无理由，过期自动退',
  };
  const ctx = liveAi.formatProductContext(prod);
  assert.match(ctx, /核销规则：下单后生成核销码，30 天内有效/);
  assert.match(ctx, /售后信息：七天无理由，过期自动退/);
  assert.match(ctx, /规格参数/);
  assert.match(ctx, /商家特别规则\/禁忌/);
});

test('formatProductContext：未传 rules / afterSales 时不注入空段', () => {
  const ctx = liveAi.formatProductContext({ name: '无规则商品', price: 10 });
  assert.doesNotMatch(ctx, /核销规则/);
  assert.doesNotMatch(ctx, /售后信息/);
});

/* -------------------- 4. 集成：真实 server（spawn） -------------------- */

const os = require('node:os');
const { spawn } = require('node:child_process');
const PORT = 20411 + (process.pid % 200);
const BASE = 'http://127.0.0.1:' + PORT;
let child = null;
let dataDir = '';
let tenantToken = '';

async function req(p, opts = {}) {
  const r = await fetch(BASE + p, {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json', ...(opts.token ? { Authorization: 'Bearer ' + opts.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.status === 200) return; } catch (e) { /* retry */ }
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error('server 未在预期时间内启动');
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-rules-v26-test-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1', ZX_ALLOW_SELF_REGISTER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();
  const r = await req('/api/register', { method: 'POST', body: { companyName: '核销规则测试企业', username: 'rules1', password: 'Kx9!mP4#qL7$vR' } });
  assert.equal(r.j.code, 200, '注册失败: ' + JSON.stringify(r.j));
  tenantToken = r.data.token;
});

test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('集成：saveProduct 保存核销规则 / 售后信息，generateScriptPro 注入生成稿', async () => {
  const save = await req('/api/action/saveProduct', {
    method: 'POST', token: tenantToken,
    body: {
      name: '双人川味火锅套餐', category: '餐饮美食', price: 128, unit: '份',
      stock: 30,
      sellingPoints: ['鲜切吊龙', '现熬牛油锅底'],
      rules: '下单后生成核销码，30 天内有效',
      afterSales: '七天无理由，过期自动退',
      notes: '不设收益承诺',
    },
  });
  assert.equal(save.j.code, 200, '保存商品失败: ' + JSON.stringify(save.j));
  const productId = save.data.item.id;
  assert.ok(save.data.item.rules.includes('核销码'), '保存后 rules 应保留');
  assert.ok(save.data.item.afterSales.includes('过期自动退'), '保存后 afterSales 应保留');

  const gen = await req('/api/action/generateScriptPro', {
    method: 'POST', token: tenantToken,
    body: { scene: '团购直播', platform: '抖音', productId, product: '双人川味火锅套餐', count: 1 },
  });
  assert.equal(gen.j.code, 200, '生成失败: ' + JSON.stringify(gen.j));
  const text = String(gen.data.content || '');
  assert.match(text, /下单后生成核销码/, '生成稿应含商品库核销规则原值');
  assert.match(text, /七天无理由/, '生成稿应含商品库售后信息原值');
  assert.match(text, /全额退/, '团购售后段应保持「随时退」口径');
  assert.equal(gen.data.source, 'local', '无模型 Key 时应诚实标注本地模板');
});

/* -------------------- 5. 集成：任务上下文继承 -------------------- */

test('集成：generateScriptPro taskId 继承任务平台/场景/商品与当前时段', async () => {
  // 1) 保存一个带核销规则/售后的商品
  const save = await req('/api/action/saveProduct', {
    method: 'POST', token: tenantToken,
    body: {
      name: '川味牛肉火锅套餐', category: '餐饮美食', price: 168, unit: '份',
      stock: 15, sellingPoints: ['大块牛肉', '现煮牛油锅底'],
      rules: '核销规则：30 天内发放核销码，验真后方可抵用',
      afterSales: '七天无理由退款，过期自动退还',
    },
  });
  assert.equal(save.j.code, 200, '保存商品失败: ' + JSON.stringify(save.j));
  const productId = save.data.item.id;

  // 2) 创建一个带多品队列/时段的开播任务（任务参数显式覆盖）
  const taskRes = await req('/api/action/saveLiveTask', {
    method: 'POST', token: tenantToken,
    body: {
      name: '任务继承测试', platform: '快手', liveType: '团购',
      productId, activeProductId: productId,
      productQueue: [{ productId, startSeg: 0, endSeg: 5 }],
      timeSlots: [{ name: '晚安排位', startHM: '00:00', endHM: '23:59', enabled: true }],
      customerPrompt: '今天重点讲团购核销',
      stream: ['开场欢迎语', '卖点讲解'],
    },
  });
  assert.equal(taskRes.j.code, 200, '创建任务失败: ' + JSON.stringify(taskRes.j));
  const taskId = taskRes.data.item ? taskRes.data.item.id : (taskRes.j && taskRes.j.data ? taskRes.j.data.item.id : null);
  assert.ok(taskId, '任务应返回 id');

  // 3) 显式 taskId 生成：平台/场景应继承任务，核销/售后取任务商品库
  const gen = await req('/api/action/generateScriptPro', {
    method: 'POST', token: tenantToken,
    body: { taskId, count: 1 },
  });
  assert.equal(gen.j.code, 200, '生成失败: ' + JSON.stringify(gen.j));
  const text = String(gen.data.content || '');
  assert.match(text, /30 天内发放核销码/, '任务继承生成应含核销规则原值');
  assert.match(text, /七天无理由退款/, '任务继承生成应含售后信息原值');
  // 服务端应识别到任务（taskContext 注入实情——默认 productName 继承任务 activeProductId）
  assert.ok(/川味牛肉火锅套餐/.test(text), '任务继承生成应以任务当前商品为主');

  // 4) 显式 productId 覆盖任务商品：优先级显式 > 任务
  const other = await req('/api/action/saveProduct', {
    method: 'POST', token: tenantToken,
    body: { name: '单品回归商品', category: '通用', price: 99, unit: '件', stock: 9, sellingPoints: ['测试卖点'] },
  });
  const otherId = other.data.item.id;
  const gen2 = await req('/api/action/generateScriptPro', {
    method: 'POST', token: tenantToken,
    body: { taskId, productId: otherId, count: 1 },
  });
  assert.equal(gen2.j.code, 200, JSON.stringify(gen2.j));
  // 显式商品优先，稿中应把显式商品名调出
  assert.ok(/单品回归商品/.test(String(gen2.data.content || '')), '显式 productId 应覆盖任务解析的商品');
});
