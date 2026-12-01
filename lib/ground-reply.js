/**
 * 素材驱动应答（P2）—— 「只回答素材里有的东西」。
 *
 * 单独成模块，不是为了好看，是因为它原来长在 server.js 里、直接读全局 `DB` 代理，
 * 结果在直播链路上静默失效：hub 的 replyFor 回调跑在请求上下文之外，
 * DB 代理（AsyncLocalStorage）读不到租户就返回 undefined，
 * `(undefined||[]).filter(...)` → 空数组 → 永远返回 ''。
 * 观众问「多少钱」得到的是通用话术，日志里一句报错都没有。
 *
 * 现在职责拆开：
 *   - 本模块：纯函数，输入商品数组，输出应答文本，零依赖、可单测；
 *   - 调用方（server.js）：负责把「当前租户的商品」取出来传进来。
 * 这样「取数」和「判断」各自有各自的测试，不用起服务也能钉死行为。
 *
 * @module lib/ground-reply
 */
'use strict';

/** 只有这两种状态可以对外报价/报库存 */
const SELLABLE = ['在售', '预售'];

const PRICE_RE = /(多少钱|价格|几块|优惠|便宜|多少米|售?价)/;
const STOCK_RE = /(有货|库存|还有吗|卖完|缺货|现货)/;
const SPEC_RE = /(参数|规格|尺寸|型号|容量|配置|材质|怎么用|怎么使用|用法|续航|功率)/;

/** 去掉卖点前面的序号「1. 」「2、」，直播间念出来不该带编号 */
function cleanPoint(s) {
  return String(s == null ? '' : s).replace(/^[0-9]+[.、]\s*/, '').trim();
}

/** 在售/预售的商品里挑一个：指定了 productId 且命中就用它，否则用第一个 */
function pickProduct(products, productId) {
  const list = (Array.isArray(products) ? products : []).filter((x) => x && SELLABLE.indexOf(x.status) >= 0);
  if (!list.length) return null;
  if (productId) {
    const hit = list.find((x) => x.id === productId);
    if (hit) return hit;
  }
  return list[0];
}

/**
 * 依据商品素材回答观众提问。
 *
 * 命中顺序：价格 → 库存 → 参数 → 卖点兜底。
 * 都不命中返回 ''（交给关键词规则 / 通用话术）——
 * 「不知道就说不知道」这条边界比「让模型自由发挥」值钱得多，
 * 直播间最怕 AI 编参数，出了事是商家担。
 *
 * @param {object} p
 * @param {string} p.question 观众提问
 * @param {object[]} p.products 当前租户的商品列表（由调用方带租户上下文取出）
 * @param {string} [p.productId] 指定商品
 * @returns {string} 应答文本；未命中返回 ''
 */
function groundReply(p) {
  const o = p || {};
  const q = String(o.question == null ? '' : o.question).trim();
  if (!q) return '';
  const prod = pickProduct(o.products, o.productId);
  if (!prod) return '';

  const name = String(prod.name || '这款商品');
  const price = prod.price;
  const origin = prod.originPrice;
  const unit = prod.unit ? String(prod.unit) : '';

  if (PRICE_RE.test(q)) {
    const off = origin > price
      ? '，原价 ' + origin + ' 元，现在直降 ' + (origin - price) + ' 元'
      : '';
    return '「' + name + '」现在 ' + price + ' 元' + off + '，' +
      (unit ? '按' + unit + '发' : '拍下就发') + '。';
  }

  if (STOCK_RE.test(q)) {
    return Number(prod.stock) > 0
      ? '「' + name + '」还有 ' + prod.stock + ' ' + (unit || '件') + '，现货当天就能发。'
      : '「' + name + '」暂时缺货了，点上关注，到货第一时间通知你。';
  }

  if (SPEC_RE.test(q) && prod.params) {
    // 参数原样复述，不做二次加工：加工一次就多一次编错的机会
    return '「' + name + '」的参数给你放这儿：' + String(prod.params).slice(0, 120);
  }

  // 卖点兜底：问题里出现某个卖点的关键词就复述那条卖点
  const points = Array.isArray(prod.sellingPoints) ? prod.sellingPoints : [];
  const flatQ = q.replace(/\s/g, '');
  const hit = points.map(cleanPoint).find((pt) => {
    if (!pt) return false;
    const keys = pt.replace(/[0-9.、，,。；;：:（）()\s]/g, '').slice(0, 6);
    return keys.length >= 2 && flatQ.includes(keys.slice(0, 4));
  });
  if (hit) return '「' + name + '」' + hit + '。';

  return '';
}

module.exports = { groundReply, pickProduct, cleanPoint, SELLABLE };
