'use strict';
/* 审查修复 PR3：余额条与日常路径（P1 第 10-12、14-15 项日常部分）。
 * 基于 PR2 本地成品；合并顺序 PR1 -> PR2 -> PR3（PR3 需 rebase 到 PR2 合并后的 main）。
 * 不改定价/售卖闸门：套餐卡只补显示已有 compute 字段。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
const pc = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');

test('统一余额条：H5 与 PC 同口径（时长/字数/算力/到期日）+ 统一联系开通/兑换入口', () => {
  for (const [name, src] of [['h5', h5], ['pc', pc]]) {
    assert.match(src, /function balanceBarHTML\(\)/, name + ' 应有余额条');
    for (const label of ['直播时长', '合成字数', '算力', '到期日']) {
      assert.ok(src.includes(label), name + ' 余额条缺 ' + label);
    }
    assert.match(src, /联系开通 \/ 输入兑换码/, name + ' 应有统一入口');
  }
  // H5 首页与我的都挂余额条；PC 在 render 里挂到商家页
  assert.ok((h5.match(/balanceBarHTML\(\)/g) || []).length >= 3, 'H5 首页/我的应挂余额条');
  assert.match(pc, /const balBar = balanceBarHTML\(\)/);
  assert.match(pc, /banner \+ trial \+ balBar/);
  // PC 首页余额取服务端 __ctx.balances，不再用本地流水重算（口径一致）
  assert.match(pc, /CTX\.balances\[t\]/);
  assert.doesNotMatch(pc, /DB\.ledgers \|\| \[\]\)\.filter\(x => x\.type === t\)/);
});

test('死货币：点数/余额不进余额条，钱包页对存量说明无消费入口', () => {
  const bar = h5.slice(h5.indexOf('function balanceBarHTML'), h5.indexOf('function bindBalanceBar'));
  assert.doesNotMatch(bar, /点数|账户余额/);
  assert.doesNotMatch(h5, /data-ledger-pick="余额"/, '钱包页不应再把余额当可用资产展示');
  assert.match(h5, /历史点数[\s\S]{0,120}没有消费入口/);
  assert.doesNotMatch(pc, /点数与余额收支明细，支持在线购包/);
});

test('套餐卡显示含算力（数据已有 compute 字段，不改定价/闸门）', () => {
  assert.match(h5, /算力 \$\{Number\(pk\.compute/);
  assert.match(pc, /算力 <b>' \+ \(Number\(p\.compute/);
  assert.match(pc, /p\.purchasable === false/, '售卖闸门置灰逻辑保留');
});

test('直播位去双账本：位上不再显示小时数/配额，永久位不像空位', () => {
  assert.doesNotMatch(h5, /配额 \$\{Number\(s\.hours/);
  assert.doesNotMatch(h5, /席位配额/);
  assert.doesNotMatch(pc, /余 ' \+ \(s\.hours/);
  assert.doesNotMatch(pc, /F\('hours','时长\(小时\)'\)/);
  assert.match(h5, /function seatMetaText\(s\)/);
  assert.match(h5, /永久激活 · 直播时长看余额条（公共池）/);
});

test('开播预检按任务所属直播位判断，不按当前选中位（c9dc7b1 误拦修复）', () => {
  const fn = h5.slice(h5.indexOf('function liveReadiness'), h5.indexOf('function liveHealth'));
  assert.match(fn, /task\.seatId/);
  assert.match(fn, /s\.id === task\.seatId \|\| s\.name === task\.seatId/);
  assert.doesNotMatch(fn, /activeSeat\(\)/, '预检不得再用选中位判定');
  assert.match(fn, /任务所属直播位/);
});

test('默认示例去不实承诺：新建任务/AI写稿/PC向导默认文案标注须替换', () => {
  for (const bad of ['源头直发', '库存只剩最后十几单', '专属福利价', '双人核销火锅团购套餐', '鲜切吊龙不限量']) {
    assert.ok(!h5.includes(bad) && !pc.includes(bad), '默认文案不应再含：' + bad);
  }
  assert.match(h5, /示例·开场（须替换）/);
  assert.match(pc, /示例·开场（须替换）/);
  assert.match(h5, /这是示例任务。[\s\S]{0,80}开播前请替换/);
  assert.doesNotMatch(server, /福利价只到今晚十二点/);
  assert.match(server, /示例任务：话术与直播间链接均为示例，开播前须替换/);
  assert.doesNotMatch(server, /请到「账户与财务」充值/, '报错指路应与实际菜单一致');
});

/* ---- 商家路径实测：起服务建新商家，看余额/示例任务/套餐数据 ---- */
const PORT = 19900 + (process.pid % 90);
const BASE = 'http://127.0.0.1:' + PORT;
let child = null; let dataDir = ''; let adminToken = ''; let tenantToken = '';
async function req(p, { method = 'GET', token = '', body } = {}) {
  const r = await fetch(BASE + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, j, data: j.data };
}
const login = (u, p) => req('/api/login', { method: 'POST', body: { username: u, password: p } });

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'xmt-balance-pr3-'));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: String(PORT), HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.on('data', () => {});
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(BASE + '/api/health'); if (r.ok) break; } catch (e) { /* not up */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  const first = await login('admin', '123456');
  assert.equal(first.j.code, 200, JSON.stringify(first.j));
  await req('/api/change-password', { method: 'POST', token: first.data.token, body: { oldPassword: '123456', newPassword: 'Zx9#Qw7!mK2$vL' } });
  adminToken = (await login('admin', 'Zx9#Qw7!mK2$vL')).data.token;
  const created = await req('/api/platform/tenants', {
    method: 'POST', token: adminToken,
    body: { name: '余额条测试店', adminName: '店主', adminUsername: 'balanceshop1', adminPassword: 'Jk6%Ty4!uM9#sD', plan: '试用', days: 14, demo: false },
  });
  assert.equal(created.j.code, 200, JSON.stringify(created.j));
  const l = await login('balanceshop1', 'Jk6%Ty4!uM9#sD');
  tenantToken = l.data.token;
  await req('/api/change-password', { method: 'POST', token: tenantToken, body: { oldPassword: 'Jk6%Ty4!uM9#sD', newPassword: 'Vb5#Nm8!qW2@eR' } });
  tenantToken = (await login('balanceshop1', 'Vb5#Nm8!qW2@eR')).data.token;
});
test.after(() => {
  if (child) child.kill('SIGKILL');
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test('商家实测：bootstrap 余额四项齐全、示例任务标注须替换、自动回复无不实承诺', async () => {
  const boot = await req('/api/bootstrap', { token: tenantToken });
  assert.equal(boot.j.code, 200, JSON.stringify(boot.j));
  const bal = boot.data.__ctx.balances;
  assert.equal(bal['直播时长'], 2);
  assert.equal(bal['合成字数'], 30000);
  assert.equal(bal['算力'], 50);
  assert.ok(boot.data.__ctx.tenant.trialEndsAt || boot.data.__ctx.tenant.expireAt, '应有到期日供余额条显示');
  const task = (boot.data.liveTasks || [])[0];
  assert.match(task.name, /^示例/);
  assert.match(task.remark || '', /须替换/);
  const replies = (boot.data.autoReplies || []).map((x) => x.reply).join(' ');
  assert.doesNotMatch(replies, /专属优惠价|48 小时内|优先安排发货/);
  assert.match(replies, /示例回复，须替换/);
  const seat = (boot.data.liveSeats || [])[0];
  assert.equal(seat.status, '已激活');
});

test('商家实测：套餐接口带 compute 算力字段供卡片显示', async () => {
  const d = await req('/api/pay/packages', { token: tenantToken });
  assert.equal(d.j.code, 200, JSON.stringify(d.j));
  const pkgs = d.data.packages || [];
  assert.ok(pkgs.length >= 4);
  assert.ok(pkgs.every((p) => Number(p.compute) > 0), '默认套餐应带算力：' + JSON.stringify(pkgs.map((p) => p.compute)));
});
