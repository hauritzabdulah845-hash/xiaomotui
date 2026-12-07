'use strict';
/**
 * v2.6 P1-2 用户协议 / 隐私政策：修改日期的服务端来源
 * ─────────────────────────────────────────────────────────────
 * 设置页「用户协议」「隐私政策」各标的修改日期从这里取，前端通过
 * GET /api/legal 拉取，不在 H5 里硬编码日期。
 *
 * 日期口径：文档正文最近一次实质修改的日期（YYYY-MM-DD）。
 * 2026-12-07：两份文档随 v2.6 P1-2 从原「帮助与隐私说明」合页拆分为
 * 独立文档并修订措辞，修改日期记为本次修订日；以后改措辞时同步改这里。
 */

const LEGAL_DOCS = {
  userAgreement: { key: 'userAgreement', title: '用户协议', updatedAt: '2026-12-07' },
  privacyPolicy: { key: 'privacyPolicy', title: '隐私政策', updatedAt: '2026-12-07' },
};

/** 是否为合法的 YYYY-MM-DD 日历日期 */
function isValidLegalDate(v) {
  const s = String(v || '');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00.000Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

/** 「2026-12-07」→「12月7日修改」；非法日期返回空串（前端不显示假日期） */
function legalUpdatedLabel(iso) {
  if (!isValidLegalDate(iso)) return '';
  const m = String(iso).split('-');
  return Number(m[1]) + '月' + Number(m[2]) + '日修改';
}

/** 公开接口 /api/legal 的 data 视图（只含标题与修改日期，正文仍在 H5 渲染） */
function publicLegalDocs() {
  const out = {};
  for (const k of Object.keys(LEGAL_DOCS)) {
    const d = LEGAL_DOCS[k];
    out[k] = { title: d.title, updatedAt: d.updatedAt, updatedLabel: legalUpdatedLabel(d.updatedAt) };
  }
  return out;
}

module.exports = { LEGAL_DOCS, isValidLegalDate, legalUpdatedLabel, publicLegalDocs };
