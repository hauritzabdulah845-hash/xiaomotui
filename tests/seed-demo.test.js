/**
 * 演示数据 seeder 回归测试
 * 运行：node --test tests/seed-demo.test.js
 *
 * 这个脚本会被反复执行（演示前每次都跑一遍），所以两件事必须成立：
 *   1. **幂等**：跑 1 次和跑 5 次，结果一模一样。卡密不会越攒越多、
 *      用户在库里不会越积越乱、余额不会莫名其妙翻倍。
 *   2. **隔离**：只写演示租户，真实客户租户一个字节都不能动。
 *
 * 这两条都不是「写一次就完了」的代码性质 —— 后续任何一次改动都可能破坏它们，
 * 而且破坏后的表现很隐蔽（余额多了一倍，演示时看着还挺"富"）。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');

/** 造一份最小可运行副本（seeder 需要 lib/ + server 里没有的东西） */
function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-seed-'));
  for (const rel of ['scripts/seed-demo.js', 'lib/store.js', 'lib/schema.js', 'lib/secretbox.js', 'lib/version.js']) {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) continue;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(src, path.join(dir, rel));
  }
  fs.copyFileSync(path.join(ROOT, '.gitignore'), path.join(dir, '.gitignore'));
  return { dir, db: path.join(dir, 'data/omnigrowth.db'), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function runSeed(dir, extra = []) {
  return execFileSync(process.execPath, [path.join(dir, 'scripts/seed-demo.js'), ...extra], {
    cwd: dir, encoding: 'utf8', stdio: 'pipe', timeout: 60000,
    // 沙箱里的库和 8787 上那个服务毫无关系，跳过探针（探针只能看到「端口上有本产品」）
    env: Object.assign({}, process.env, { SEED_SKIP_PORT_PROBE: '1' }),
  });
}

/** 直接读库，绕开 Store 的内存缓存 —— 要验证的是"落盘结果" */
function readColl(dbPath, coll) {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dbPath);
  try {
    const rows = db.prepare('SELECT data FROM docs WHERE coll = ?').all(coll);
    return rows.map((r) => JSON.parse(r.data));
  } finally { db.close(); }
}

test('首次执行：建库并写入全部演示集合', () => {
  const { dir, db, cleanup } = sandbox();
  try {
    const out = runSeed(dir);
    assert.match(out, /演示数据已就绪/);
    assert.ok(fs.existsSync(db), '数据库没建出来');

    for (const [coll, n] of [['products', 3], ['scripts', 3], ['voiceClones', 3], ['liveTasks', 2], ['cardKeys', 3], ['ledgers', 3]]) {
      assert.equal(readColl(db, coll).length, n, coll + ' 条数不对');
    }
  } finally { cleanup(); }
});

test('余额是 100 小时，不是 100 的整数倍', () => {
  // 这条守的是「重复执行导致余额累加」——曾经在脏库上出现过 209.9 小时
  const { dir, db, cleanup } = sandbox();
  try {
    runSeed(dir);
    const balance = readColl(db, 'ledgers')
      .filter((l) => l.type === '直播时长')
      .reduce((s, l) => s + (l.direction === '收入' ? 1 : -1) * Number(l.amount || 0), 0);
    assert.equal(balance, 100, '直播时长余额应为 100，实际 ' + balance);
  } finally { cleanup(); }
});

test('幂等：连跑 3 次，各集合条数与余额完全一致', () => {
  const { dir, db, cleanup } = sandbox();
  try {
    runSeed(dir);
    const first = {
      ledgers: readColl(db, 'ledgers').length,
      cardKeys: readColl(db, 'cardKeys').length,
      products: readColl(db, 'products').length,
      users: readColl(db, 'users').length,
      balance: readColl(db, 'ledgers').filter((l) => l.type === '直播时长')
        .reduce((s, l) => s + (l.direction === '收入' ? 1 : -1) * Number(l.amount || 0), 0),
    };

    runSeed(dir);
    runSeed(dir);

    const third = {
      ledgers: readColl(db, 'ledgers').length,
      cardKeys: readColl(db, 'cardKeys').length,
      products: readColl(db, 'products').length,
      users: readColl(db, 'users').length,
      balance: readColl(db, 'ledgers').filter((l) => l.type === '直播时长')
        .reduce((s, l) => s + (l.direction === '收入' ? 1 : -1) * Number(l.amount || 0), 0),
    };
    assert.deepEqual(third, first, '重复执行改变了数据 —— 演示前反复跑会越跑越乱');
  } finally { cleanup(); }
});

test('幂等：用户不会越积越多（每次只补缺失的那个）', () => {
  const { dir, db, cleanup } = sandbox();
  try {
    runSeed(dir);
    const t1 = readColl(db, 'users').map((u) => u.username).sort();
    runSeed(dir);
    runSeed(dir);
    const t2 = readColl(db, 'users').map((u) => u.username).sort();
    assert.deepEqual(t2, t1, '用户列表变了：' + JSON.stringify(t1) + ' → ' + JSON.stringify(t2));
    assert.equal(t2.length, t1.length, '用户数不应该增长');
  } finally { cleanup(); }
});

test('隔离：只写演示租户，不碰其它租户', () => {
  const { dir, db, cleanup } = sandbox();
  try {
    // 先造一个"真实客户"租户，塞一条能认出身份的数据
    const { Store } = require(path.join(dir, 'lib/store.js'));
    const store = new Store(db);
    store.ensureTenant({ id: 't-real-customer', name: '真实客户（不许动）' });
    store.writeColl('t-real-customer', 'products', [{ id: 'KEEP-ME', name: '客户真实商品', status: '在售', price: 999 }]);
    store.close ? store.close() : null;

    runSeed(dir);

    const kept = readColl(db, 'products');
    const real = kept.filter((p) => p.id === 'KEEP-ME');
    // 注意：readColl 不区分租户，所以这里靠 id 认
    assert.equal(real.length, 1, '真实客户的数据被删了 —— 这是最严重的事故');
    assert.equal(real[0].price, 999);
  } finally { cleanup(); }
});

test('--dry-run 不写库', () => {
  const { dir, db, cleanup } = sandbox();
  try {
    const out = runSeed(dir, ['--dry-run']);
    assert.match(out, /dry-run/);
    assert.match(out, /不会写库/);
    assert.ok(!fs.existsSync(db), 'dry-run 竟然建了数据库');
  } finally { cleanup(); }
});

test('演示数据内容可用：商品必须有卖点+参数+价格（素材应答全靠它们）', () => {
  const { dir, db, cleanup } = sandbox();
  try {
    runSeed(dir);
    const prods = readColl(db, 'products');
    for (const p of prods) {
      assert.ok(Array.isArray(p.sellingPoints) && p.sellingPoints.length >= 2, p.name + ' 卖点不足，演示时 AI 会答不上来');
      assert.ok(p.params, p.name + ' 缺参数');
      assert.ok(Number(p.price) > 0, p.name + ' 没有价格，价格类提问就演示不了');
      assert.ok(p.name, '商品必须有名');
    }
  } finally { cleanup(); }
});

test('演示数据内容可用：话术必须用【】分段（开播才有时间轴）', () => {
  const { dir, db, cleanup } = sandbox();
  try {
    runSeed(dir);
    for (const s of readColl(db, 'scripts')) {
      assert.match(s.content, /【/, s.name + ' 没有【】分段，播控会当成一整段');
      // 分段数要够：少于 2 段等于没分段。不断言总长度 ——
      // 「通用 · 开场与收尾」是一份可复用的短模板，本来就该短。
      const segs = (s.content.match(/【/g) || []).length;
      assert.ok(segs >= 2, s.name + ' 只有 ' + segs + ' 段，播控没有时间轴可走');
    }
  } finally { cleanup(); }
});

test('演示数据内容可用：任务状态必须是系统认识的「未开播」', () => {
  // 「待开播」是很自然但错误的状态值 —— 系统里是「未开播」，写成前者会显示空白
  const { dir, db, cleanup } = sandbox();
  try {
    runSeed(dir);
    for (const t of readColl(db, 'liveTasks')) {
      assert.equal(t.status, '未开播', t.name + ' 状态应为「未开播」');
    }
  } finally { cleanup(); }
});
