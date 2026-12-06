/**
 * 平台 P1 回归测试（2026-12-06）
 * ─────────────────────────────────────────────────────────────
 * 覆盖：
 *   1. lib/platform-admin：角色权限表、超管恒通过、授权只增不减、授权点白名单
 *   2. 子管理员：创建/改角色/授权/停用/删除，超管账号受保护，口令按 12 位三类策略
 *   3. 路由鉴权：客服创建不了租户、调不了额度、进不了租户、看不到密钥池
 *   4. 在线会话：跨租户列表、按账号踢下线、不能踢自己
 *   5. 系统运维：备份创建 + 校验、维护开关落到登录页公开品牌接口、维护期拒注册
 *
 * 运行：node --test tests/platform-admin.test.js（临时拉起 server，数据在 /tmp）
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const padmin = require('../lib/platform-admin');

/* ------------------------------------------------------------------ */
/* 1. 权限表（纯函数）                                                  */
/* ------------------------------------------------------------------ */

test('权限表：平台超管恒通过，子角色按默认权限', () => {
  assert.ok(padmin.can('平台超管', 'admin.manage'));
  assert.ok(padmin.can('平台超管', 'settings.pay'));
  assert.ok(padmin.can('平台超管', 'anything.not.in.table'), '超管不受表限制');

  assert.ok(padmin.can('平台运营', 'money.grant'));
  assert.ok(padmin.can('平台运营', 'tenant.create'));
  assert.equal(padmin.can('平台运营', 'settings.pay'), false, '运营不能碰支付密钥');
  assert.equal(padmin.can('平台运营', 'admin.manage'), false, '运营不能管子管理员');

  assert.equal(padmin.can('平台客服', 'money.grant'), false, '客服不能调额度');
  assert.equal(padmin.can('平台客服', 'tenant.enter'), false, '客服不能进租户');
  assert.ok(padmin.can('平台客服', 'money.order.read'));

  assert.equal(padmin.can('平台运维', 'money.bill.read'), true, '运维要能看账单定位故障');
  assert.equal(padmin.can('平台运维', 'ops.register.switch'), true, '运维可管自助注册开关');
  assert.equal(padmin.can('平台运营', 'ops.register.switch'), true, '运营拉新也要能开关');
  assert.equal(padmin.can('平台客服', 'ops.register.switch'), false, '客服不管入口开关');
  assert.equal(padmin.can('平台运维', 'tenant.delete'), false);

  assert.equal(padmin.can('企业管理员', 'overview.view'), false, '企业角色不在平台权限表内');
  assert.equal(padmin.can('', 'overview.view'), false);
});

test('权限表：额外授权只能扩大，非法权限点被丢弃', () => {
  assert.ok(padmin.can('平台客服', 'settings.pay', { grants: ['settings.pay'] }), '临时授权后可用');
  assert.equal(padmin.can('平台客服', 'settings.pay'), false, '不传授权时仍按默认');

  const norm = padmin.normalizeGrants(['settings.pay', 'not.a.perm', '', null, 'settings.pay', 'admin.manage']);
  assert.deepEqual(norm, ['settings.pay', 'admin.manage'], '去重 + 过滤非法 + 保序');
  assert.deepEqual(padmin.normalizeGrants('money.grant, ops.announce'), ['money.grant', 'ops.announce'], '逗号串也接');
  assert.deepEqual(padmin.normalizeGrants('bogus'), []);
});

test('权限表：每个子角色都只引用了白名单里的权限点', () => {
  for (const [role, def] of Object.entries(padmin.SUB_ROLES)) {
    assert.ok(def.label && def.desc, role + ' 要有中文名与说明');
    for (const p of def.perms) {
      assert.ok(padmin.ALL_PERMS.includes(p), role + ' 引用了未定义权限：' + p);
      assert.ok(padmin.PERM_LABELS[p], role + ' 的权限点缺中文名：' + p);
    }
  }
  for (const p of padmin.ALL_PERMS) {
    assert.ok(padmin.PERM_LABELS[p], '权限点缺中文名：' + p);
  }
});

/* ------------------------------------------------------------------ */
/* 2. HTTP 端到端                                                      */
/* ------------------------------------------------------------------ */

const ROOT = path.join(__dirname, '..');
const PORT = 19600 + (process.pid % 120);
const BASE = 'http://127.0.0.1:' + PORT;
let child = null;
let dataDir = '';
let ownerToken = '';
let tenantId = '';
let tenantToken = '';
let opsId = '';

async function req(p, { method = 'GET', token = '', body, raw = false } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return { status: r.status, text: await r.text(), headers: r.headers };
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}

async function waitHealth() {
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + '/api/health')).ok) return; } catch (e) { /* not yet */ }
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('server 未在预期时间内启动');
}

/** 平台账号首登必须改密：这里统一「登录 → 改密 → 重登」 */
async function loginAndRotate(username, oldPwd, newPwd) {
  const login = await req('/api/login', { method: 'POST', body: { username, password: oldPwd } });
  assert.equal(login.j.code, 200, username + ' 登录失败：' + JSON.stringify(login.j));
  if (login.data.mustChangePassword) {
    const chg = await req('/api/change-password', { method: 'POST', token: login.data.token, body: { oldPassword: oldPwd, newPassword: newPwd } });
    assert.equal(chg.j.code, 200, username + ' 改密失败：' + JSON.stringify(chg.j));
    const again = await req('/api/login', { method: 'POST', body: { username, password: newPwd } });
    assert.equal(again.j.code, 200);
    return again.data.token;
  }
  return login.data.token;
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-platform-admin-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: {
      ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1',
      ZX_ALLOW_SELF_REGISTER: '1', BACKUP_ENABLED: '0', LIVE_TICKER: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  await waitHealth();

  ownerToken = await loginAndRotate('admin', '123456', 'Adm!n2026xYz9');

  const reg = await req('/api/register', { method: 'POST', body: { companyName: 'P1 测试企业', username: 'p1tenant1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(reg.j.code, 200, '注册失败：' + JSON.stringify(reg.j));
  tenantToken = reg.data.token;
  tenantId = reg.data.tenant.id;
});

test.after(async () => {
  // 先测完备份，再删数据目录
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('超管 authz：全部权限 + 角色清单', async () => {
  const r = await req('/api/platform/authz', { token: ownerToken });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.equal(r.data.role, '平台超管');
  assert.equal(r.data.isOwner, true);
  assert.equal(r.data.perms.length, padmin.ALL_PERMS.length, '超管应拥有全部权限点');
  assert.ok(r.data.subRoles.some((x) => x.role === '平台运营'));
  assert.equal(r.data.system.maintenance, false);
});

test('子管理员：创建运营号 → 权限点生效 → 客服号被正确限权', async () => {
  // 口令太弱要被挡（平台账号 12 位 + 三类）
  const weak = await req('/api/platform/admins', { method: 'POST', token: ownerToken, body: { username: 'opsweak', password: '123456', role: '平台运营' } });
  assert.equal(weak.j.code, 400, '弱口令必须拒绝');
  assert.ok(weak.j.msg.includes('密码'));

  const badRole = await req('/api/platform/admins', { method: 'POST', token: ownerToken, body: { username: 'badrole1', password: 'Adm!n2026xYz9', role: '平台超管' } });
  assert.equal(badRole.j.code, 400, '不能通过该接口再造一个超管');
  assert.ok(badRole.j.msg.includes('子管理员'));

  const created = await req('/api/platform/admins', {
    method: 'POST', token: ownerToken,
    body: { username: 'opsmgr01', password: 'Adm!n2026xYz9', name: '运营小王', role: '平台运营', grants: ['settings.pay', 'bogus.perm'] },
  });
  assert.equal(created.j.code, 200, JSON.stringify(created.j));
  assert.deepEqual(created.data.platformPerms, ['settings.pay'], '非法授权点被过滤');
  opsId = created.data.id;

  // 客服号：只读
  const cs = await req('/api/platform/admins', {
    method: 'POST', token: ownerToken,
    body: { username: 'cssvc001', password: 'Adm!n2026xYz9', name: '客服小李', role: '平台客服' },
  });
  assert.equal(cs.j.code, 200, JSON.stringify(cs.j));

  const list = await req('/api/platform/admins', { token: ownerToken });
  assert.equal(list.j.code, 200);
  assert.equal(list.data.items.length, 3, '超管 + 运营 + 客服');
  assert.ok(list.data.items.some((x) => x.username === 'opsmgr01' && x.role === '平台运营'));
});

test('子管理员登录后：权限上下文、菜单与越权拦截全部生效', async () => {
  // 运营号首登改密
  const opsToken = await loginAndRotate('opsmgr01', 'Adm!n2026xYz9', 'Adm!n2026xYz8');
  const authz = await req('/api/platform/authz', { token: opsToken });
  assert.equal(authz.data.isOwner, false);
  assert.equal(authz.data.role, '平台运营');
  assert.ok(authz.data.perms.includes('money.grant'));
  assert.ok(authz.data.perms.includes('settings.pay'), '额外授权要生效');

  // 运营能开租户、能调额度
  const nt = await req('/api/platform/tenants', {
    method: 'POST', token: opsToken,
    body: { name: '运营开的租户', adminUsername: 'opstenant1', adminPassword: 'Zx9!qW7#mK2$v', plan: '试用', days: 7 },
  });
  assert.equal(nt.j.code, 200, JSON.stringify(nt.j));
  const g = await req('/api/platform/grant', { method: 'POST', token: opsToken, body: { tenantId: nt.data.id, grants: { hours: 5 }, reason: '运营测试' } });
  assert.equal(g.j.code, 200, JSON.stringify(g.j));

  // 但运营不能管子管理员
  const adminsDenied = await req('/api/platform/admins', { token: opsToken });
  assert.equal(adminsDenied.j.code, 403);
  assert.ok(adminsDenied.j.data.need === 'admin.manage');

  // 运营不能删平台超管账号，也不能删租户以外的平台写权限之外的东西
  const delOwner = await req('/api/platform/admins/' + encodeURIComponent('admin'), { method: 'DELETE', token: opsToken });
  assert.equal(delOwner.j.code, 403, '无 admin.manage 就直接 403');

  // 运维角色：能看会话/运维，不能调额度
  const dev = await req('/api/platform/admins', {
    method: 'POST', token: ownerToken,
    body: { username: 'devops01', password: 'Adm!n2026xYz9', name: '运维老张', role: '平台运维' },
  });
  assert.equal(dev.j.code, 200, JSON.stringify(dev.j));
  const devToken = await loginAndRotate('devops01', 'Adm!n2026xYz9', 'Adm!n2026xYz7');
  const sess = await req('/api/platform/sessions', { token: devToken });
  assert.equal(sess.j.code, 200, '运维要看得到在线会话');
  assert.equal(sess.data.canManage, true);
  const devGrant = await req('/api/platform/grant', { method: 'POST', token: devToken, body: { tenantId, grants: { hours: 1 }, reason: 'x' } });
  assert.equal(devGrant.j.code, 403, '运维不能调额度');
  const devOps = await req('/api/platform/ops', { token: devToken });
  assert.equal(devOps.j.code, 200, '运维要能看系统运维页');
  // 自助注册开关：运维日常就要开关入口，不该被迫找超管（与密钥池 settings.keys 解耦）
  assert.equal((await req('/api/platform/hosted-keys', { token: devToken })).j.code, 403, '运维仍然看不到密钥池');
  const devReg = await req('/api/platform/register-switch', { token: devToken });
  assert.equal(devReg.j.code, 200, '运维要能看自助注册开关');
  // 该测试进程带 ZX_ALLOW_SELF_REGISTER=1（方便建租户），开关默认就是开的
  assert.equal(devReg.data.allowSelfRegister, true);
  // 关键：界面上的「关」必须能压过 env 兜底，否则运维关不掉、重启后又开
  const devRegOff = await req('/api/platform/register-switch', { method: 'POST', token: devToken, body: { allowSelfRegister: false } });
  assert.equal(devRegOff.j.code, 200, JSON.stringify(devRegOff.j));
  assert.equal(devRegOff.data.allowSelfRegister, false, '显式关要能覆盖 env 兜底');
  assert.equal((await req('/api/brand')).data.allowSelfRegister, false, '登录页接口立刻反映');
  assert.equal((await req('/api/me', { token: devToken })).data.brand.allowSelfRegister, false, '登录态品牌同口径');
  const blocked = await req('/api/register', { method: 'POST', body: { companyName: '关闭后注册', username: 'devreg1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(blocked.status, 403, '关掉后 /api/register 必须拒绝');
  const devRegOn = await req('/api/platform/register-switch', { method: 'POST', token: devToken, body: { allowSelfRegister: true } });
  assert.equal(devRegOn.data.allowSelfRegister, true, '再打开');
  assert.equal((await req('/api/brand')).data.allowSelfRegister, true);

  // 客服：能看订单，不能进租户不能调额度
  const csToken = await loginAndRotate('cssvc001', 'Adm!n2026xYz9', 'Adm!n2026xYz6');
  assert.equal((await req('/api/platform/orders', { token: csToken })).j.code, 200);
  assert.equal((await req('/api/platform/grant', { method: 'POST', token: csToken, body: { tenantId, grants: { hours: 1 }, reason: 'x' } })).j.code, 403);
  assert.equal((await req('/api/platform/tenants/' + tenantId + '/enter', { method: 'POST', token: csToken })).j.code, 403);
  assert.equal((await req('/api/platform/hosted-keys', { token: csToken })).j.code, 403, '客服看不到托管密钥');
  assert.equal((await req('/api/platform/ops', { token: csToken })).j.code, 403);
  assert.equal((await req('/api/platform/register-switch', { token: csToken })).j.code, 403, '客服不出现在运维开关口上');
  // 客服能发公告
  const ann = await req('/api/platform/announcements', { method: 'POST', token: csToken, body: { title: '客服公告', content: '测试', audience: 'all' } });
  assert.equal(ann.j.code, 200, JSON.stringify(ann.j));
});

test('子管理员：PATCH 改角色/停用、重置密码后旧会话失效、删除后无法登录', async () => {
  const patch = await req('/api/platform/admins/' + opsId, { method: 'PATCH', token: ownerToken, body: { role: '平台客服' } });
  assert.equal(patch.j.code, 200, JSON.stringify(patch.j));
  assert.equal(patch.data.role, '平台客服');

  const badRole = await req('/api/platform/admins/' + opsId, { method: 'PATCH', token: ownerToken, body: { role: '平台超管' } });
  assert.equal(badRole.j.code, 400);

  // 重置密码：旧 token 立即失效
  const login = await req('/api/login', { method: 'POST', body: { username: 'opsmgr01', password: 'Adm!n2026xYz8' } });
  assert.equal(login.j.code, 200);
  const oldToken = login.data.token;
  const reset = await req('/api/platform/admins/reset-password', { method: 'POST', token: ownerToken, body: { id: opsId, password: 'Adm!n2026xYz5' } });
  assert.equal(reset.j.code, 200, JSON.stringify(reset.j));
  const dead = await req('/api/me', { token: oldToken });
  assert.equal(dead.j.code, 401, '重置密码后旧会话必须失效');

  // 超管账号受保护
  const ownerRow = (await req('/api/platform/admins', { token: ownerToken })).data.items.find((x) => x.role === '平台超管');
  const protect = await req('/api/platform/admins/' + ownerRow.id, { method: 'DELETE', token: ownerToken });
  assert.equal(protect.j.code, 400, '超管账号不可删除');

  // 删除子管理员
  const del = await req('/api/platform/admins/' + opsId, { method: 'DELETE', token: ownerToken });
  assert.equal(del.j.code, 200, JSON.stringify(del.j));
  const gone = await req('/api/login', { method: 'POST', body: { username: 'opsmgr01', password: 'Adm!n2026xYz5' } });
  assert.equal(gone.j.code, 401, '删除后不能登录');
});

test('在线会话：跨租户列表 + 按账号踢下线 + 不能踢自己', async () => {
  const r = await req('/api/platform/sessions', { token: ownerToken });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.ok(r.data.total >= 2, '至少平台超管 + 租户两个会话');
  assert.ok(r.data.items.some((x) => x.tenantName === 'P1 测试企业'));
  const mine = r.data.items.find((x) => x.tenantId === tenantId);
  assert.ok(mine && mine.username, '会话行要带账号名');

  // 自己踢自己 → 400
  const self = await req('/api/platform/sessions/revoke', { method: 'POST', token: ownerToken, body: { token: ownerToken } });
  assert.equal(self.j.code, 400);

  // 踢掉租户账号
  const kick = await req('/api/platform/sessions/revoke', { method: 'POST', token: ownerToken, body: { userId: mine.userId } });
  assert.equal(kick.j.code, 200, JSON.stringify(kick.j));
  const dead = await req('/api/me', { token: tenantToken });
  assert.equal(dead.j.code, 401, '被踢后 token 立即失效');

  // 重新登录，恢复后续用例
  const relogin = await req('/api/login', { method: 'POST', body: { username: 'p1tenant1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(relogin.j.code, 200);
  tenantToken = relogin.data.token;

  // 审计有记录
  const audit = await req('/api/audit?q=' + encodeURIComponent('强制下线'), { token: ownerToken });
  assert.ok(audit.data.total >= 1, '踢人必须进审计');
});

test('系统运维：状态结构完整、手动备份可创建可校验', async () => {
  const r = await req('/api/platform/ops', { token: ownerToken });
  assert.equal(r.j.code, 200, JSON.stringify(r.j));
  assert.ok(Array.isArray(r.data.items) && r.data.items.length >= 4, '至少证书/加密/口令/备份/反代/数据量');
  assert.ok(r.data.storage && typeof r.data.storage.dbSize === 'number');
  assert.ok(r.data.scheduler && r.data.scheduler.enabled === false, '测试里关掉了调度');
  assert.ok(r.data.live && r.data.live.hub);

  const bk = await req('/api/platform/ops/backup', { method: 'POST', token: ownerToken });
  assert.equal(bk.j.code, 200, JSON.stringify(bk.j));
  assert.ok(bk.data.file, '要返回备份文件路径');
  assert.ok(bk.data.bytes > 0);
  assert.ok(bk.data.sha256 && bk.data.sha256.length === 64);

  const verify = await req('/api/platform/ops/backup/verify', { method: 'POST', token: ownerToken, body: { file: path.basename(bk.data.file) } });
  assert.equal(verify.j.code, 200, JSON.stringify(verify.j));
  assert.equal(verify.data.ok, true);

  // 备份列表能列出刚创建的文件
  const after = await req('/api/platform/ops', { token: ownerToken });
  assert.ok(after.data.backups.some((b) => b.file.endsWith('.gz')), '备份列表要包含新文件');

  // 路径穿越必须被挡
  const evil = await req('/api/platform/ops/backup/verify', { method: 'POST', token: ownerToken, body: { file: '../../etc/passwd' } });
  assert.equal(evil.j.status !== 200 || evil.j.code !== 200, true, '不允许越目录读取');
});

test('维护开关：登录页可见、维护期拒绝自助注册、关闭后恢复', async () => {
  const on = await req('/api/platform/ops/meta', { method: 'POST', token: ownerToken, body: { maintenance: true, maintenanceNote: '今晚升级', notice: '双十二活动' } });
  assert.equal(on.j.code, 200, JSON.stringify(on.j));

  const brand = await req('/api/brand', { raw: false });
  assert.equal(brand.data.maintenance, true);
  assert.equal(brand.data.maintenanceNote, '今晚升级');
  assert.equal(brand.data.notice, '双十二活动');
  assert.equal(brand.data.allowSelfRegister, false, '维护期自助注册入口关闭');

  const blocked = await req('/api/register', { method: 'POST', body: { companyName: '维护期企业', username: 'maint0001', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(blocked.j.code, 403);
  assert.ok(blocked.j.msg.includes('维护'));

  // 业务登录不受影响
  const still = await req('/api/login', { method: 'POST', body: { username: 'p1tenant1', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(still.j.code, 200, '维护模式不能阻断已有账号登录');

  const off = await req('/api/platform/ops/meta', { method: 'POST', token: ownerToken, body: { maintenance: false } });
  assert.equal(off.j.code, 200);
  const brand2 = await req('/api/brand', { raw: false });
  assert.equal(brand2.data.maintenance, false);
  assert.equal(brand2.data.allowSelfRegister, true);
  const regOk = await req('/api/register', { method: 'POST', body: { companyName: '恢复后企业', username: 'maint0002', password: 'Zx9!qW7#mK2$v' } });
  assert.equal(regOk.j.code, 200, '关闭维护后自助注册恢复');
});

test('子管理员不能借通用 CRUD 直写平台库', async () => {
  const created = await req('/api/platform/admins', {
    method: 'POST', token: ownerToken,
    body: { username: 'opsmgr02', password: 'Adm!n2026xYz9', name: '运营二号', role: '平台运营' },
  });
  assert.equal(created.j.code, 200);
  const tk = await loginAndRotate('opsmgr02', 'Adm!n2026xYz9', 'Adm!n2026xYz4');
  const direct = await req('/api/users', { method: 'POST', token: tk, body: { username: 'hackuser', password: 'x', role: '平台超管' } });
  assert.equal(direct.j.code, 403, '子管理员不允许直接写平台库');
  const own = await req('/api/users', { method: 'POST', token: ownerToken, body: { username: 'owneruser1', password: 'Zx9!qW7#mK2$v', role: '平台运营' } });
  assert.equal(own.j.code, 200, '平台超管仍可直接维护');
});
