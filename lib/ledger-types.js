'use strict';
/**
 * 智讯云播 · 算力明细变更类型（对标竞品「算力明细」口径细化）
 * ------------------------------------------------------------
 * 账本条目在原有 type（额度类型：算力/直播时长/合成字数/点数/余额，
 * 余额计算依赖它，不动）之外增加 bizType（业务变更类型）：
 * 充值/兑换/赠送/退款/管理员调整/转入转出/购买服务/音频生成/文本生成/
 * 声音克隆/克隆训练/套餐购买/服务续费/手动扣除/自动扣除。
 *
 * 新写入点显式带 bizType；历史记录没有该字段时按 reason 推断展示
 * （inferBizType），不回写历史数据、不造假类型。
 */

const BIZ_TYPES = [
  '充值', '兑换', '赠送', '退款', '管理员调整', '转入转出', '购买服务',
  '音频生成', '文本生成', '声音克隆', '克隆训练', '套餐购买', '服务续费',
  '手动扣除', '自动扣除', '其他',
];

function isBizType(v) { return BIZ_TYPES.includes(String(v || '')); }

/** 按 reason + 方向推断历史记录的变更类型（显式 bizType 优先） */
function inferBizType(entry) {
  if (!entry) return '其他';
  if (isBizType(entry.bizType)) return String(entry.bizType);
  const r = String(entry.reason || '');
  const dir = String(entry.direction || '');
  if (/退款|退还|退回/.test(r)) return '退款';
  if (/兑换为|由.+兑换|转入|转出/.test(r)) return '转入转出';
  if (/在线购买|套餐购买/.test(r)) return '套餐购买';
  if (/续费|延期/.test(r)) return '服务续费';
  if (/卡密兑换|位卡兑换/.test(r)) return '兑换';
  if (dir === '收入' && /赠送|试用|直播位激活/.test(r)) return '赠送';
  if (/调账|管理员调整|平台调整/.test(r)) return '管理员调整';
  if (dir === '支出' && /TTS|音频合成|实时合成|合成音频/.test(r)) return '音频生成';
  if (/话术生成|话术改写|文本生成/.test(r)) return '文本生成';
  if (/声音克隆|克隆声音/.test(r)) return '声音克隆';
  if (/再训练|克隆训练|训练音色/.test(r)) return '克隆训练';
  if (/购买.*槽位|购买服务/.test(r)) return '购买服务';
  if (/开播消耗/.test(r)) return '自动扣除';
  if (/充值/.test(r)) return '充值';
  if (dir === '支出') return '手动扣除';
  return '其他';
}

/** 给账本列表补齐 bizType（就地，返回同数组） */
function annotate(ledgers) {
  (Array.isArray(ledgers) ? ledgers : []).forEach((l) => { if (l) l.bizType = inferBizType(l); });
  return ledgers;
}

/** 按变更类型筛选（'全部' 或空 = 不筛） */
function filterByBizType(ledgers, bizType) {
  const list = Array.isArray(ledgers) ? ledgers : [];
  if (!bizType || bizType === '全部') return list.slice();
  return list.filter((l) => inferBizType(l) === bizType);
}

module.exports = { BIZ_TYPES, isBizType, inferBizType, annotate, filterByBizType };
