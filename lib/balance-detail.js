'use strict';
/**
 * 智讯云播 · 余额明细（对账）纯函数，零 IO
 * ──────────────────────────────────────────────────────────────
 * 背景：首页只显示一个「可用直播时长余额 205.1 小时」，客户问「凭什么」。
 *   这里把账本按类型切成「收入 / 支出 / 净额」三段，并给出可下钻的逐笔明细，
 *   前端口径与 /api/ledgers 完全一致（都走 balanceOf 的求和规则）。
 *
 * 口径：
 *   · 净额 = Σ收入 − Σ支出（与 server.js balanceOf 完全一致，不另立规则）
 *   · 收入按原因归组（试用赠送 / 位卡兑换 / 平台调整 / 套餐购买 ...），
 *     方便客户一眼看出「205 小时里哪 200 是买的、哪 5 是送的」
 *   · 明细按时间倒序，分页由调用方处理
 */

const TYPES = ['算力', '点数', '余额', '直播时长', '合成字数'];

/** 原因 → 归类（用于收入构成，客户看不懂「bizType」但看得懂「买的/送的」） */
const REASON_GROUP = [
  { key: 'purchase', label: '购买套餐', re: /套餐购买|套餐充值|订单|支付成功/ },
  { key: 'trial', label: '新用户赠送', re: /新用户|试用赠送|赠送/ },
  { key: 'card', label: '卡密/位卡兑换', re: /卡密|位卡|兑换/ },
  { key: 'platform', label: '平台调整', re: /平台|管理员|调整|补偿/ },
  { key: 'live', label: '开播扣费', re: /开播消耗|直播消耗|关播/ },
  { key: 'ai', label: 'AI 生成', re: /AI|话术|改写|文本生成/ },
];

function groupOf(entry) {
  const reason = String((entry && entry.reason) || '');
  for (const g of REASON_GROUP) {
    if (g.re.test(reason)) return g;
  }
  return { key: 'other', label: '其他' };
}

const num = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (v) => Math.round(num(v) * 100) / 100;
const signed = (e) => (String((e && e.direction) || '') === '收入' ? 1 : -1) * num(e && e.amount);

/**
 * 某类型的完整对账视图。
 * @param {Array} ledgers 全量账本（调用方按租户隔离后传入）
 * @param {string} type 余额类型
 * @param {object} opts { limit, offset, from, to }
 */
function balanceDetail(ledgers, type, opts) {
  const o = opts || {};
  const all = (Array.isArray(ledgers) ? ledgers : [])
    .filter((l) => l && String(l.type) === String(type));
  const from = String(o.from || '');
  const to = String(o.to || '');
  const inRange = all.filter((l) => {
    const at = String(l.createdAt || '');
    if (from && at.slice(0, 10) < from) return false;
    if (to && at.slice(0, 10) > to) return false;
    return true;
  });

  let income = 0;
  let expense = 0;
  const byGroup = {};
  for (const l of inRange) {
    const s = signed(l);
    if (s >= 0) {
      income += s;
      const g = groupOf(l);
      byGroup[g.key] = byGroup[g.key] || { key: g.key, label: g.label, amount: 0, count: 0 };
      byGroup[g.key].amount = round2(byGroup[g.key].amount + s);
      byGroup[g.key].count += 1;
    } else {
      expense += -s;
    }
  }

  const sorted = inRange.slice().sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const limit = Math.max(1, Math.min(Number(o.limit) || 50, 500));
  const offset = Math.max(0, Number(o.offset) || 0);
  const page = sorted.slice(offset, offset + limit).map((l) => {
    const g = groupOf(l);
    return {
      id: l.id || '',
      at: l.createdAt || '',
      direction: l.direction || '',
      amount: round2(Math.abs(num(l.amount))),
      signed: round2(signed(l)),
      reason: l.reason || '',
      bizType: l.bizType || '',
      group: g.key,
      groupLabel: g.label,
      /* v2.6 P1-4：卡密兑换落账时存的兑换前后余额（老记录没有则为 null，不重算编造） */
      balanceBefore: l.balanceBefore != null ? round2(num(l.balanceBefore)) : null,
      balanceAfter: l.balanceAfter != null ? round2(num(l.balanceAfter)) : null,
    };
  });

  return {
    type: String(type),
    range: { from, to },
    balance: round2(income - expense),
    income: round2(income),
    expense: round2(expense),
    count: inRange.length,
    composition: Object.keys(byGroup).map((k) => byGroup[k])
      .sort((a, b) => b.amount - a.amount),
    items: page,
    total: sorted.length,
    limit,
    offset,
    // 明细为空但余额不为 0，说明是历史迁移数据（没有账本流水），要如实告诉客户
    migratedNoDetail: sorted.length === 0 && round2(income - expense) !== 0,
  };
}

/** 所有类型的余额 + 明细摘要（首页点任意数字都能下钻） */
function balanceDetailAll(ledgers, opts) {
  const o = opts || {};
  const out = {};
  for (const type of TYPES) {
    const d = balanceDetail(ledgers, type, { limit: o.limit, offset: o.offset, from: o.from, to: o.to });
    // 首页只需摘要，明细单独翻页拉；这里保留最近 3 笔做「一眼看明白」
    out[type] = Object.assign({}, d, {
      items: d.items.slice(0, o.recent == null ? 3 : o.recent),
      recentOnly: true,
    });
  }
  return out;
}

module.exports = { TYPES, REASON_GROUP, groupOf, balanceDetail, balanceDetailAll };
