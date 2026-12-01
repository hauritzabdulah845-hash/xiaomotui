/**
 * 素材驱动应答（P2）回归测试
 * 运行：node --test tests/ground-reply.test.js
 *
 * 这组测试的存在理由：
 * 这个功能曾经在**真实直播链路上完全没生效**，单测一个都没有，所以谁也不知道。
 * 根因是「读数据的层级」而不是「判断逻辑」——判断逻辑本身是对的，
 * 但调用它的地方跑在请求上下文之外，DB 代理读到的是空。
 *
 * 所以这里的重点是钉死三件事：
 *   1. 判断逻辑本身（价格/库存/参数/卖点/不知道就说不知道）；
 *   2. 取数必须发生在租户上下文里（用真 Store + 真 DB 代理跑，不打桩）；
 *   3. 音色解析也必须发生在租户上下文里（克隆音色不能退化成机器音）。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');

const { groundReply, pickProduct, cleanPoint } = require('../lib/ground-reply');
const { Store, makeDBProxy } = require('../lib/store');

/* ------------------------------------------------------------------ */
/* 测试用商品素材                                                      */
/* ------------------------------------------------------------------ */

const HOTPOT = {
  id: 'p1', name: '蜀味牛油火锅底料 500g', status: '在售',
  price: 39.9, originPrice: 59.9, stock: 128, unit: '袋',
  params: '规格 500g/袋，牛油含量 42%，保质期 12 个月',
  sellingPoints: ['1. 牛油含量高，汤底红亮不浑', '2. 一袋四到六人份，性价比高', '3. 独立小包装，开封不返潮'],
  notes: '含花生制品，过敏人群慎用',
};
const JUICER = {
  id: 'p2', name: '便携榨汁杯 600ml', status: '在售',
  price: 89, originPrice: 129, stock: 0, unit: '个',
  params: '容量 600ml，电池 4000mAh',
  sellingPoints: ['1. 一键清洗'], notes: '',
};
const OFFLINE = { id: 'p3', name: '下架商品', status: '下架', price: 1 };

/* ------------------------------------------------------------------ */
/* 1. 判断逻辑                                                         */
/* ------------------------------------------------------------------ */

test('价格类提问：报现价 + 直降金额，不读素材以外的数字', () => {
  const r = groundReply({ question: '这个多少钱', products: [HOTPOT] });
  assert.match(r, /39\.9 元/);
  assert.match(r, /原价 59\.9 元/);
  assert.match(r, /直降 20 元/);
  assert.match(r, /按袋发/);
});

test('价格类提问覆盖多种口语：「几块」「优惠」「多少米」', () => {
  const list = [HOTPOT];
  for (const q of ['几块钱', '有优惠吗', '多少米', '售价多少']) {
    assert.match(groundReply({ question: q, products: list }), /39\.9/, q + ' 未命中价格');
  }
});

test('库存类提问：有货报真实库存，缺货引导关注而不是硬说能发', () => {
  assert.match(groundReply({ question: '还有库存吗', products: [HOTPOT] }), /还有 128 袋/);
  const out = groundReply({ question: '有货吗', products: [JUICER] });
  assert.match(out, /暂时缺货/);
  assert.doesNotMatch(out, /当天就能发/, '缺货时不能说当天能发 —— 这是履约承诺');
});

test('参数类提问：原样复述素材参数，不二次加工', () => {
  const r = groundReply({ question: '规格是什么', products: [HOTPOT] });
  assert.match(r, /500g\/袋/);
  assert.match(r, /牛油含量 42%/);
});

test('卖点兜底：问题里出现卖点关键词就复述那条卖点，并去掉序号', () => {
  const r = groundReply({ question: '汤底会浑吗，牛油含量高不高', products: [HOTPOT] });
  assert.match(r, /牛油含量高/);
  assert.doesNotMatch(r, /^「.*」1\. /, '直播间念出来不该带序号');
});

test('不知道就说不知道：素材里没有的坚决不编', () => {
  for (const q of ['什么时候发货', '支持花呗吗', '发什么快递', '能开发票吗']) {
    assert.equal(groundReply({ question: q, products: [HOTPOT] }), '', q + ' 应该返回空串交给通用话术');
  }
});

test('空问题 / 空商品列表返回空串，不抛异常', () => {
  assert.equal(groundReply({ question: '', products: [HOTPOT] }), '');
  assert.equal(groundReply({ question: '多少钱', products: [] }), '');
  assert.equal(groundReply({ question: '多少钱', products: null }), '');
  assert.equal(groundReply({}), '');
  assert.equal(groundReply(), '');
});

test('下架 / 停售商品不参与作答', () => {
  assert.equal(pickProduct([OFFLINE], null), null);
  assert.equal(groundReply({ question: '多少钱', products: [OFFLINE] }), '');
});

test('指定 productId 时优先用指定商品，找不到则回落第一个在售', () => {
  const list = [HOTPOT, JUICER];
  assert.match(groundReply({ question: '多少钱', products: list, productId: 'p2' }), /89 元/);
  assert.match(groundReply({ question: '多少钱', products: list, productId: 'nope' }), /39\.9/);
});

test('cleanPoint 去掉各种序号写法', () => {
  assert.equal(cleanPoint('1. 牛油含量高'), '牛油含量高');
  assert.equal(cleanPoint('2、一袋四到六人份'), '一袋四到六人份');
  assert.equal(cleanPoint('12. 独立小包装'), '独立小包装');
  assert.equal(cleanPoint(null), '');
});

/* ------------------------------------------------------------------ */
/* 2. 取数必须发生在租户上下文里（真 Store + 真 DB 代理）               */
/* ------------------------------------------------------------------ */

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-ground-'));
  const store = new Store(path.join(dir, 'test.db'));
  return { store, cleanup: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* ignore */ } } };
}

test('无租户上下文时 DB 代理读不到商品 —— 这正是线上失效的根因', () => {
  const { store, cleanup } = tempStore();
  try {
    const DB = makeDBProxy(store);
    assert.equal(DB.products, undefined, '没有上下文时集合必须是 undefined，不是空数组');
    // 旧写法 `(DB.products||[]).filter(...)` 会得到 []，然后静默返回 ''
    const broken = (DB.products || []).length;
    assert.equal(broken, 0, '这就是那个「不报错但永远不生效」的形态');
  } finally { cleanup(); }
});

test('在租户上下文里读商品，素材应答能取到数据并正常作答', () => {
  const { store, cleanup } = tempStore();
  try {
    const DB = makeDBProxy(store);
    store.createTenant({ id: 't-ground', name: '火锅测试租户' });
    store.runAs({ tenantId: 't-ground', dataTenant: 't-ground', userId: 'u1', username: 'u1', role: '企业管理员' }, () => {
      DB.products = [HOTPOT];
      store.save();
    });

    // 错误做法：无上下文直读
    assert.equal(groundReply({ question: '多少钱', products: DB.products }), '');

    // 正确做法：withTenant 包一层再读
    const answer = store.runAs(
      { tenantId: 't-ground', dataTenant: 't-ground', userId: 'u1', username: 'u1', role: '企业管理员' },
      () => groundReply({ question: '这个多少钱', products: DB.products })
    );
    assert.match(answer, /39\.9 元/, '带上下文读到的商品必须能正常作答');
  } finally { cleanup(); }
});

test('租户隔离：A 租户的商品不会答 B 租户的问题', () => {
  const { store, cleanup } = tempStore();
  try {
    const DB = makeDBProxy(store);
    store.createTenant({ id: 't-a', name: 'A 租户' });
    store.createTenant({ id: 't-b', name: 'B 租户' });
    const as = (tid) => ({ tenantId: tid, dataTenant: tid, userId: 'u', username: 'u', role: '企业管理员' });

    store.runAs(as('t-a'), () => { DB.products = [HOTPOT]; store.save(); });
    store.runAs(as('t-b'), () => { DB.products = [JUICER]; store.save(); });

    const a = store.runAs(as('t-a'), () => groundReply({ question: '多少钱', products: DB.products }));
    const b = store.runAs(as('t-b'), () => groundReply({ question: '多少钱', products: DB.products }));
    assert.match(a, /火锅底料/);
    assert.match(b, /榨汁杯/);
    assert.doesNotMatch(a, /榨汁杯/, '跨租户串答是不可接受的越权');
  } finally { cleanup(); }
});

/* ------------------------------------------------------------------ */
/* 3. 音色解析也必须在租户上下文里                                      */
/* ------------------------------------------------------------------ */

test('克隆音色必须能解析出 providerVoiceId（否则合成退化成机器音）', () => {
  const { store, cleanup } = tempStore();
  try {
    const DB = makeDBProxy(store);
    store.createTenant({ id: 't-voice', name: '音色租户' });
    const as = { tenantId: 't-voice', dataTenant: 't-voice', userId: 'u', username: 'u', role: '企业管理员' };
    store.runAs(as, () => {
      DB.voiceClones = [{ id: 'vc-1', name: '主播-晓雅', mode: 'clone', status: '训练完成', providerVoiceId: 'cosyvoice-v2-zxab12-9f3c' }];
      store.save();
    });

    // 无上下文：解析不到（线上旧写法就是这样，静默回落到本地 id）
    assert.equal(DB.voiceClones, undefined);

    // 带上下文：能拿到服务商音色 id
    const resolved = store.runAs(as, () => {
      const vc = (DB.voiceClones || []).find((x) => x.id === 'vc-1');
      return vc && vc.providerVoiceId ? vc.providerVoiceId : 'vc-1';
    });
    assert.equal(resolved, 'cosyvoice-v2-zxab12-9f3c');
  } finally { cleanup(); }
});

test('server.js 的合成路径必须把音色查询包进 withTenant', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const at = src.indexOf('async function synthesizeFor(');
  assert.ok(at > 0, '找不到 synthesizeFor');
  const body = src.slice(at, at + 3000);
  assert.match(body, /withTenant\(\s*tid/, 'synthesizeFor 读 voiceClones 必须包 withTenant —— 这是「克隆成功但播放还是机器音」的根因');
});

test('server.js 的素材应答必须显式带租户，不能裸读 DB.products', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const at = src.indexOf('function groundReplyFromProducts(');
  assert.ok(at > 0, '找不到 groundReplyFromProducts');
  const body = src.slice(at, at + 1600);
  assert.match(body, /withTenant\(/, '素材应答必须包 withTenant，否则直播链路上静默失效');
  assert.match(body, /tenantId/, '租户必须由调用方传入，不能只靠隐式上下文');
});
