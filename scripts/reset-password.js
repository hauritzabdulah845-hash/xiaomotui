#!/usr/bin/env node
/**
 * 运维通道：命令行重置口令 / 关闭强制改密（忘记 admin 密码时的唯一后路）
 *
 *   node scripts/reset-password.js --list
 *   node scripts/reset-password.js admin 'Xs@2026live01'
 *   node scripts/reset-password.js demo  --unlock
 *   node scripts/reset-password.js --all --no-force-change
 *
 * 参数：
 *   <username> <newPassword>   直接设新口令（不再强制改密，旧会话全失效）
 *   <username> --unlock        不动口令，只解除「首次登录强制改密」
 *   --all --no-force-change    给所有账号关掉强制改密（仅限内网演示环境）
 *   --tenant <id|名称>          同名账号出现在多个租户时用来定位
 *   --force                    服务还在跑也强写（默认拒绝，避免内存缓存把改动盖回去）
 *
 * 必须在服务停止时执行：Store 有内存缓存，运行中写库会被下一次 save() 覆盖。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const net = require('net');
const crypto = require('crypto');

/* node:sqlite 会打印 ExperimentalWarning，运维脚本里没必要吓人 */
const _emit = process.emitWarning;
process.emitWarning = function (w, ...rest) {
  if (String(w && w.message || w).includes('SQLite is an experimental')) return;
  return _emit.call(process, w, ...rest);
};

const { Store, now } = require('../lib/store');
const sb = require('../lib/secretbox');
const pol = require('../lib/auth-policy');

const ROOT = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'omnigrowth.db');
const SCRYPT_N = 16384;
const PROBE_PORTS = [Number(process.env.PORT || 8787), Number(process.env.HTTPS_PORT || 8443)];

const C = process.stdout.isTTY
  ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', d: '\x1b[2m', b: '\x1b[1m', x: '\x1b[0m' }
  : { g: '', r: '', y: '', d: '', b: '', x: '' };

function hashPwd(p) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(p), salt, 32, { N: SCRYPT_N, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return 'scrypt$' + SCRYPT_N + '$' + salt.toString('hex') + '$' + h.toString('hex');
}

function alive(port) {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.setTimeout(600, () => { s.destroy(); resolve(false); });
    s.on('error', () => resolve(false));
  });
}

function usage(code = 1) {
  console.log(`
${C.b}智讯云播 · 口令维护${C.x}

  node scripts/reset-password.js --list
  node scripts/reset-password.js <账号> <新口令> [--tenant <租户>]
  node scripts/reset-password.js <账号> --unlock
  node scripts/reset-password.js --all --no-force-change

  --list              列出所有账号（角色 / 租户 / 是否需改密）
  --unlock            只解除强制改密，不改口令
  --no-force-change   配合 --all，批量关闭强制改密
  --tenant <id|名称>   同名账号跨租户时定位
  --force             服务运行中也强写（不推荐）

${C.d}建议：口令改完立刻重启服务，并第一时间用新口令登录验证。${C.x}
`);
  process.exit(code);
}

/* 同名账号在多个租户里出现是常态（每个租户都有自己的 admin），
   所以定位顺序是：显式 --tenant > 全局唯一 > 报错让人选。 */
function pickUsers(userRows, username, tenantArg) {
  const key = String(username).toLowerCase();
  let hits = userRows.filter(r => String(r.user.username).toLowerCase() === key);
  if (tenantArg) {
    const t = String(tenantArg).toLowerCase();
    hits = hits.filter(r => r.tenantId.toLowerCase() === t || String(r.tenantName).toLowerCase().includes(t));
  }
  return hits;
}

function describe(u) {
  return [
    u.role,
    u.status === '启用' ? '' : u.status,
    u.pwdMustChange ? '需改密' : '正常',
    u.lastLoginAt ? '上次登录 ' + String(u.lastLoginAt).slice(0, 16).replace('T', ' ') : '从未登录'
  ].filter(Boolean).join(' · ');
}

(async () => {
  const argv = process.argv.slice(2);
  if (!argv.length || argv.includes('-h') || argv.includes('--help')) usage(argv.length ? 0 : 1);

  if (!fs.existsSync(DB_FILE)) {
    console.error(C.r + '找不到数据库：' + DB_FILE + C.x);
    console.error('先跑一次 node server.js 让它初始化。');
    process.exit(1);
  }

  const force = argv.includes('--force');
  const readOnly = argv.includes('--list');
  const busy = [];
  for (const p of PROBE_PORTS) if (await alive(p)) busy.push(p);
  if (busy.length && !force && !readOnly) {
    console.error(C.y + '\n服务正在运行（端口 ' + busy.join(' / ') + ' 在监听），不能直接改库。' + C.x);
    console.error('Store 有内存缓存，运行中写入会被下一次 save() 覆盖。请先停服务：');
    console.error('  关闭开始跑服务的那个终端窗口（Ctrl+C），或用任务管理器结束 node.exe');
    console.error('  Linux: systemctl stop omnigrowth / pkill -f start-all.js');
    console.error('\n确实要强写就加 --force，然后立刻重启服务。\n');
    process.exit(2);
  }

  const secretBox = sb.createSecretBox({
    envKey: process.env.OMNI_SECRET_KEY,
    keyFile: process.env.OMNI_SECRET_KEY_FILE || path.join(DATA_DIR, 'secret.key'),
    quiet: true
  });
  const store = new Store(DB_FILE, { codec: sb.makeCodec(secretBox) });

  /* 把所有租户的账号摊平，带上租户名，方便定位与展示 */
  const all = [];
  for (const t of store.listTenants()) {
    const d = store.loadData(t.id);
    const users = Array.isArray(d.users) ? d.users : [];
    for (const u of users) all.push({ tenantId: t.id, tenantName: t.name, user: u });
  }

  const tenantIdx = argv.indexOf('--tenant');
  const tenantArg = tenantIdx >= 0 ? argv[tenantIdx + 1] : '';

  /* ---------- 列表 ---------- */
  if (argv.includes('--list')) {
    console.log('\n' + C.b + '账号清单' + C.x + C.d + '（共 ' + all.length + ' 个 / ' + store.listTenants().length + ' 个租户）' + C.x + '\n');
    const w = Math.max(9, ...all.map(a => a.user.username.length));
    for (const a of all.sort((x, y) => (x.tenantName + x.user.username).localeCompare(y.tenantName + y.user.username))) {
      const nm = a.tenantName.length > 14 ? a.tenantName.slice(0, 14) + '…' : a.tenantName;
      console.log('  ' + nm.padEnd(16) + ' ' + a.user.username.padEnd(w) + '  ' + C.d + describe(a.user) + C.x);
    }
    console.log('');
    return;
  }

  /* ---------- 批量关闭强制改密 ---------- */
  if (argv.includes('--all')) {
    if (!argv.includes('--no-force-change')) {
      console.error(C.y + '--all 必须配 --no-force-change（明确表示要给所有账号关掉强制改密）' + C.x);
      process.exit(1);
    }
    let n = 0;
    for (const t of store.listTenants()) {
      const d = store.loadData(t.id);
      if (!Array.isArray(d.users) || !d.users.length) continue;
      let dirty = false;
      for (const u of d.users) {
        if (!u.pwdMustChange) continue;
        u.pwdMustChange = false;
        u.pwdChangedAt = u.pwdChangedAt || now();
        dirty = true; n++;
      }
      if (dirty) {
        store.writeColl(t.id, 'users', d.users);
        store.audit({ tenantId: t.id, userId: 'cli', username: 'cli', role: '运维', ip: 'local' },
          '安全', '命令行关闭强制改密', '全部账号', '运维脚本 --all --no-force-change');
      }
    }
    console.log(C.g + '✔ 已关闭 ' + n + ' 个账号的「首次登录强制改密」' + C.x);
    if (n === 0) console.log(C.d + '（本来就没有账号处于强制改密状态）' + C.x);
    console.log(C.y + '⚠ 这是演示/内网便利开关，对外运营前记得把新账号的开户强制改密加回来。' + C.x);
    return;
  }

  /* ---------- 单账号操作 ---------- */
  const pos = argv.filter(a => !a.startsWith('--') && a !== tenantArg);
  const [username, newPassword] = pos;
  if (!username) usage(1);

  const hits = pickUsers(all, username, tenantArg);
  if (!hits.length) {
    console.error(C.r + '没有找到账号：' + username + (tenantArg ? '（租户 ' + tenantArg + '）' : '') + C.x);
    console.error('先跑 --list 看看现有账号。');
    process.exit(1);
  }
  if (hits.length > 1) {
    console.error(C.y + '账号 ' + username + ' 在多个租户里都存在，加 --tenant 指定：' + C.x);
    for (const h of hits) console.error('  --tenant ' + h.tenantId + '   (' + h.tenantName + ')');
    process.exit(1);
  }

  const target = hits[0];
  const u = target.user;
  const data = store.loadData(target.tenantId);

  if (argv.includes('--unlock')) {
    u.pwdMustChange = false;
    u.status = '启用';
    store.writeColl(target.tenantId, 'users', data.users);
    store.audit({ tenantId: target.tenantId, userId: 'cli', username: 'cli', role: '运维', ip: 'local' },
      '安全', '命令行解除强制改密', username, target.tenantName);
    console.log(C.g + '✔ ' + username + '（' + target.tenantName + '）已解除强制改密，口令未变' + C.x);
    return;
  }

  if (!newPassword) usage(1);

  const adminRole = pol.isAdminRole(u.role);
  const chk = pol.analyzePassword(newPassword, {
    username: u.username, role: u.role, minLength: adminRole ? 12 : 10
  });
  if (!chk.ok) {
    console.error(C.r + '新口令不符合要求：' + pol.explain(chk) + C.x);
    console.error(C.d + '（' + (adminRole ? '管理员 ≥12 位' : '普通账号 ≥10 位') + '，不能纯数字/纯字母/键盘连串/含账号名）' + C.x);
    process.exit(1);
  }

  u.password = hashPwd(newPassword);
  u.pwdMustChange = false;            // 口令是运维人员现场定的，本人已知晓，不再强制改
  u.pwdChangedAt = now();
  u.status = '启用';
  store.writeColl(target.tenantId, 'users', data.users);
  store.audit({ tenantId: target.tenantId, userId: 'cli', username: 'cli', role: '运维', ip: 'local' },
    '安全', '命令行重置口令', username + '@' + target.tenantName, '强度 ' + chk.level + ' / 分数 ' + chk.score);

  // 旧会话必须失效：口令一换，之前发出去的 token 就不该再能用
  let killed = 0;
  try { killed = store.deleteUserSessions(u.id); } catch (e) { /* 老库无 sessions 表时忽略 */ }
  if (typeof killed !== 'number') killed = 0;

  console.log(C.g + '✔ 已重置 ' + username + '（' + target.tenantName + '，' + u.role + '）' + C.x);
  console.log('  新口令强度：' + chk.level + '（' + chk.score + ' 分）');
  console.log('  强制改密：已关闭' + (killed ? ' · 已踢下线 ' + killed + ' 个会话' : ''));
  console.log(C.d + '  重启服务后生效验证；登录用 ' + target.tenantName + ' 这个租户。' + C.x);
})().catch((e) => {
  console.error(C.r + '执行失败：' + (e && e.message || e) + C.x);
  process.exit(1);
});
