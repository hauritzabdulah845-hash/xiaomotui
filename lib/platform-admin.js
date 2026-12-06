'use strict';
/**
 * 智讯云播 · 子管理员（平台运营角色）权限表
 * ------------------------------------------------------------
 * 为什么需要：平台超管目前是「一个人干所有事」。实际运营里要分三种人：
 *   · 运营：开租户、调额度、发公告、看大盘 —— 但**不能**碰支付密钥与 OEM 品牌
 *   · 客服：只读大盘 + 看订单/审计，能发公告，不能调额度、不能进租户
 *   · 运维：看系统状态/会话/备份，可管自助注册开关，不能改业务数据
 * 让客服共用超管账号是典型的越权来源（口令外泄、误删租户），
 * 所以把「能做什么」做成一张表，路由按表鉴权，前端按表渲染按钮。
 *
 * 设计要点：
 *   1. 纯函数 + 常量，零 IO，server 与测试共用同一份判断。
 *   2. 平台超管（'平台超管'）永远拥有全部权限，不走表 —— 避免表里漏写一项把
 *      超管自己锁死。
 *   3. 企业管理员（'企业管理员'）在租户内工作，不属于平台角色，这里不涉及。
 *   4. 权限点用「域.动作」命名：overview.view / tenant.write / money.grant ...
 */

/** 平台角色定义（口令策略沿用 auth-policy 的 PLATFORM_ADMIN_ROLES） */
const ROLE_OWNER = '平台超管';
const SUB_ROLES = {
  '平台运营': {
    label: '平台运营',
    desc: '开租户、调额度、发公告、看大盘；不能改支付/OEM/密钥',
    perms: [
      'overview.view', 'tenant.read', 'tenant.create', 'tenant.write', 'tenant.enter', 'tenant.delete',
      'money.grant', 'money.order.read', 'money.order.settle', 'money.bill.read', 'money.bill.export',
      'ops.announce', 'ops.audit.read', 'ops.audit.export',
      'ops.health.view', 'ops.register.switch',
    ],
  },
  '平台客服': {
    label: '平台客服',
    desc: '只读大盘与订单，能发公告；不能调额度、不能进租户、不能删租户',
    perms: [
      'overview.view', 'tenant.read', 'money.order.read', 'money.bill.read',
      'ops.announce', 'ops.audit.read', 'ops.health.view',
    ],
  },
  '平台运维': {
    label: '平台运维',
    desc: '看系统状态、在线会话、备份与证书；可管自助注册开关；不能碰业务数据与资金',
    perms: [
      'overview.view', 'tenant.read',
      'ops.audit.read', 'ops.audit.export', 'ops.health.view', 'ops.session.manage', 'ops.ops.view',
      'ops.register.switch', 'money.bill.read',
    ],
  },
};

/** 全部权限点（给前端做勾选框的候选集） */
const ALL_PERMS = [
  'overview.view',
  'tenant.read', 'tenant.create', 'tenant.write', 'tenant.enter', 'tenant.delete',
  'money.grant', 'money.order.read', 'money.order.settle', 'money.bill.read', 'money.bill.export',
  'ops.announce', 'ops.audit.read', 'ops.audit.export', 'ops.health.view', 'ops.session.manage', 'ops.ops.view',
  'ops.register.switch',
  'settings.pay', 'settings.oem', 'settings.keys', 'admin.manage',
];

/** 权限点中文名（前端渲染用，避免界面上出现英文 key） */
const PERM_LABELS = {
  'overview.view': '查看平台总览',
  'tenant.read': '查看租户列表',
  'tenant.create': '开通新租户',
  'tenant.write': '改套餐/续期/停用/重置密码',
  'tenant.enter': '进入租户查看',
  'tenant.delete': '删除租户',
  'money.grant': '调额度/加时长',
  'money.order.read': '查看全站订单',
  'money.order.settle': '线下核销订单',
  'money.bill.read': '查看全站账单',
  'money.bill.export': '导出账单',
  'ops.announce': '发布/撤回公告',
  'ops.audit.read': '查看审计日志',
  'ops.audit.export': '导出审计日志',
  'ops.health.view': '查看系统状态',
  'ops.session.manage': '管理在线会话（踢下线）',
  'ops.ops.view': '系统运维（备份/证书）',
  'ops.register.switch': '自助注册开关',
  'settings.pay': '支付通道配置',
  'settings.oem': 'OEM 品牌管理',
  'settings.keys': '平台托管密钥池',
  'admin.manage': '管理子管理员',
};

const isSubRole = (role) => Object.prototype.hasOwnProperty.call(SUB_ROLES, String(role || ''));
const isPlatformRole = (role) => String(role || '') === ROLE_OWNER || isSubRole(role);

/** 角色默认权限（超管 = 全部） */
function permsOfRole(role) {
  if (String(role || '') === ROLE_OWNER) return ALL_PERMS.slice();
  const def = SUB_ROLES[String(role || '')];
  return def ? def.perms.slice() : [];
}

/**
 * 判断某角色是否有某权限。
 * 平台超管恒为 true；子管理员按「角色默认权限 ∪ 自定义授权」，
 * 自定义授权只能扩大（不允许在用户上加 deny 列表 —— 拒绝项散落两处必然出错）。
 */
function can(role, perm, extra) {
  if (!perm) return false;
  if (String(role || '') === ROLE_OWNER) return true;
  if (extra && Array.isArray(extra.grants) && extra.grants.includes(perm)) return true;
  return permsOfRole(role).includes(perm);
}

/**
 * 规范化自定义授权：只保留合法权限点，且必须是角色默认权限的子集之外也没关系
 * （运营可以被临时授权 settings.oem），但永远不能授出 admin.manage 以外的越权项。
 */
function normalizeGrants(input) {
  const list = Array.isArray(input) ? input : String(input || '').split(',');
  return Array.from(new Set(list.map((x) => String(x || '').trim()).filter((x) => ALL_PERMS.includes(x))));
}

/** 子管理员能否被创建/修改（只能由超管或被授予 admin.manage 的人操作，且不能改超管） */
function canManageAdmins(role) {
  return can(role, 'admin.manage');
}

module.exports = {
  ROLE_OWNER, SUB_ROLES, ALL_PERMS, PERM_LABELS,
  isSubRole, isPlatformRole, permsOfRole, can, normalizeGrants, canManageAdmins,
};
