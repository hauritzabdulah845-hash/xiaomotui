/**
 * 全域智营 · 备份 / 校验 / 还原 / 审计归档（零第三方依赖）
 * ------------------------------------------------------------
 * 解决的问题：SQLite 开了 WAL，直接用 copy 拷 .db 会拿到不一致的快照
 * （已提交的数据还在 -wal 里）。这里用 node:sqlite 的在线备份 API
 * 生成一致性快照，服务不用停。
 *
 * 一次备份做的事：
 *   1. backup() 在线快照（失败降级 VACUUM INTO）
 *   2. 打开快照跑 PRAGMA integrity_check + 关键表行数
 *   3. gzip 压缩，可选 AES-256-GCM 加密（BACKUP_PASSPHRASE）
 *   4. 原子落盘（先写 .part 再 rename）+ SHA-256 校验文件
 *   5. 审计日志按月追加归档（只增不删，可选清理）
 *   6. 按「保留天数 + 保留份数」清理旧备份
 *   7. 写 manifest.jsonl（成功失败都记）
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { DatabaseSync, backup } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..');
const MAGIC = Buffer.from('OGENC1', 'ascii');

const DEFAULTS = {
  dbFile: path.join(ROOT, 'data', 'omnigrowth.db'),
  dir: path.join(ROOT, 'backups'),
  prefix: 'omnigrowth',
  keepDays: 30,
  keepCount: 60,
  keepMin: 3,
  archiveAudit: true,
  pruneAuditDays: 0,
  encrypt: process.env.BACKUP_ENCRYPT === '1',
  passphrase: process.env.BACKUP_PASSPHRASE || ''
};

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

const pad = (n) => String(n).padStart(2, '0');

/** 合并默认值，忽略未传（undefined）的键，避免 undefined 覆盖默认目录等 */
function mergeOpts(over) {
  const o = Object.assign({}, DEFAULTS);
  for (const [k, v] of Object.entries(over || {})) {
    if (v !== undefined && v !== null) o[k] = v;
  }
  return o;
}

function stamp(d = new Date()) {
  return d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' +
    pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}

function humanSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(2) + ' MB';
  return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
}

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/* ------------------------------------------------------------------ */
/* 加密（AES-256-GCM，scrypt 派生密钥）                                 */
/* 格式：MAGIC(6) | salt(16) | iv(12) | tag(16) | ciphertext            */
/* ------------------------------------------------------------------ */

function deriveKey(passphrase, salt) {
  return crypto.scryptSync(String(passphrase), salt, 32, { N: 1 << 15, r: 8, p: 1, maxmem: 96 * 1024 * 1024 });
}

function encryptBuf(buf, passphrase) {
  if (!passphrase || String(passphrase).length < 8) throw new Error('加密口令至少 8 位（BACKUP_PASSPHRASE）');
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  const ct = Buffer.concat([cipher.update(buf), cipher.final()]);
  return Buffer.concat([MAGIC, salt, iv, cipher.getAuthTag(), ct]);
}

function decryptBuf(buf, passphrase) {
  if (buf.length < MAGIC.length + 16 + 12 + 16 || !buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new Error('不是加密备份文件（或文件已损坏）');
  }
  let off = MAGIC.length;
  const salt = buf.subarray(off, off += 16);
  const iv = buf.subarray(off, off += 12);
  const tag = buf.subarray(off, off += 16);
  const ct = buf.subarray(off);
  const d = crypto.createDecipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
  d.setAuthTag(tag);
  try {
    return Buffer.concat([d.update(ct), d.final()]);
  } catch (e) {
    throw new Error('解密失败：口令不对，或文件被篡改');
  }
}

const isEncrypted = (buf) => buf.length > MAGIC.length && buf.subarray(0, MAGIC.length).equals(MAGIC);

/* ------------------------------------------------------------------ */
/* 快照与检查                                                          */
/* ------------------------------------------------------------------ */

async function snapshot(dbFile, dest) {
  if (!fs.existsSync(dbFile)) throw new Error('数据库不存在：' + dbFile);
  try { fs.unlinkSync(dest); } catch (e) { /* 不存在 */ }

  const db = new DatabaseSync(dbFile);
  let mode = 'online-backup';
  try {
    if (typeof backup === 'function') {
      await backup(db, dest);
    } else {
      throw new Error('当前 Node 版本没有 sqlite.backup()');
    }
  } catch (e) {
    // 降级：VACUUM INTO（SQLite >= 3.27），同样是事务内一致快照
    mode = 'vacuum-into';
    try { fs.unlinkSync(dest); } catch (err) { /* ignore */ }
    const safe = dest.replace(/'/g, "''");
    db.exec("VACUUM INTO '" + safe + "'");
  } finally {
    db.close();
  }
  return mode;
}

function countRows(db) {
  const one = (sql, ...a) => {
    try { return db.prepare(sql).get(...a).c; } catch (e) { return 0; }
  };
  return {
    tenants: one('SELECT COUNT(*) c FROM tenants'),
    docs: one('SELECT COUNT(*) c FROM docs'),
    sessions: one('SELECT COUNT(*) c FROM sessions'),
    audit: one('SELECT COUNT(*) c FROM audit')
  };
}

function inspect(dbFile) {
  if (!fs.existsSync(dbFile)) throw new Error('文件不存在：' + dbFile);
  const db = new DatabaseSync(dbFile);
  try {
    const integrity = db.prepare('PRAGMA integrity_check').get();
    const sqliteVersion = db.prepare('SELECT sqlite_version() v').get().v;
    const counts = countRows(db);
    const ok = integrity && String(Object.values(integrity)[0]).toLowerCase() === 'ok';
    return { ok, integrity: ok ? 'ok' : JSON.stringify(integrity), sqliteVersion, counts };
  } finally {
    db.close();
    for (const ext of ['-wal', '-shm']) {
      try { fs.unlinkSync(dbFile + ext); } catch (e) { /* ignore */ }
    }
  }
}

/* ------------------------------------------------------------------ */
/* 审计归档（按月追加，幂等游标）                                        */
/* ------------------------------------------------------------------ */

function archiveAudit(dbFile, dir) {
  const auditDir = path.join(dir, 'audit');
  const stateFile = path.join(auditDir, '_state.json');
  let state = { lastId: 0, months: {}, updatedAt: '' };
  if (fs.existsSync(stateFile)) {
    try { state = Object.assign(state, JSON.parse(fs.readFileSync(stateFile, 'utf8'))); } catch (e) { /* 损坏则重来 */ }
  }
  ensureDir(auditDir);

  const db = new DatabaseSync(dbFile);
  let exported = 0;
  let touched = 0;
  try {
    for (let round = 0; round < 20; round++) {
      const rows = db.prepare('SELECT * FROM audit WHERE id > ? ORDER BY id ASC LIMIT 5000').all(state.lastId || 0);
      if (!rows.length) break;
      const byMonth = new Map();
      for (const r of rows) {
        const m = String(r.at || '').slice(0, 7) || 'unknown';
        if (!byMonth.has(m)) byMonth.set(m, []);
        byMonth.get(m).push(r);
      }
      for (const [m, list] of byMonth) {
        const fp = path.join(auditDir, 'audit-' + m + '.jsonl');
        fs.appendFileSync(fp, list.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
        state.months[m] = (state.months[m] || 0) + list.length;
        touched++;
      }
      exported += rows.length;
      state.lastId = rows[rows.length - 1].id;
      if (rows.length < 5000) break;
    }
    state.updatedAt = new Date().toISOString();
    fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  } finally {
    db.close();
  }
  return { exported, touched, lastId: state.lastId };
}

function pruneAudit(dbFile, days, lastArchivedId) {
  if (!days || days <= 0) return 0;
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const db = new DatabaseSync(dbFile);
  try {
    const r = db.prepare('DELETE FROM audit WHERE at < ? AND id <= ?').run(cutoff, lastArchivedId || 0);
    return Number(r.changes || 0);
  } finally {
    db.close();
  }
}

/* ------------------------------------------------------------------ */
/* 保留策略                                                            */
/* ------------------------------------------------------------------ */

function listBackupFiles(dir, prefix) {
  if (!fs.existsSync(dir)) return [];
  const re = new RegExp('^' + prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '-\\d{8}-\\d{6}\\.db\\.gz(\\.enc)?$');
  return fs.readdirSync(dir)
    .filter(f => re.test(f))
    .map(f => {
      const fp = path.join(dir, f);
      const st = fs.statSync(fp);
      return { file: f, path: fp, mtime: st.mtimeMs, bytes: st.size, encrypted: f.endsWith('.enc') };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

function pruneBackups(dir, { prefix, keepDays, keepCount, keepMin }) {
  const items = listBackupFiles(dir, prefix);
  const cutoff = Date.now() - keepDays * 86400000;
  const removed = [];
  items.forEach((it, i) => {
    if (i < keepMin) return;                       // 最近 N 份永不删
    const withinCount = i < keepCount;
    const withinDays = it.mtime >= cutoff;
    if (withinCount && withinDays) return;
    try {
      fs.unlinkSync(it.path);
      const sha = it.path + '.sha256';
      if (fs.existsSync(sha)) fs.unlinkSync(sha);
      removed.push(it.file);
    } catch (e) { /* 单个失败不影响其他 */ }
  });
  return removed;
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

async function createBackup(over = {}) {
  const opt = mergeOpts(over);
  if (opt.encrypt && !opt.passphrase) throw new Error('开启了加密但没有提供 BACKUP_PASSPHRASE');

  const started = Date.now();
  const dir = ensureDir(opt.dir);
  const tmpDir = ensureDir(path.join(dir, '.tmp'));
  const ts = stamp();
  const base = opt.prefix + '-' + ts;
  const snapshotPath = path.join(tmpDir, base + '.db');
  const ext = '.db.gz' + (opt.encrypt ? '.enc' : '');
  const finalPath = path.join(dir, base + ext);
  const partPath = finalPath + '.part';

  const result = {
    ok: false, file: '', bytes: 0, sha256: '', encrypted: !!opt.encrypt,
    counts: null, mode: '', durationMs: 0, pruned: [], audit: null, error: ''
  };
  let manifestLine = null;

  try {
    result.mode = await snapshot(opt.dbFile, snapshotPath);

    const info = inspect(snapshotPath);
    if (!info.ok) throw new Error('快照完整性校验失败：' + info.integrity);
    result.counts = info.counts;

    const raw = fs.readFileSync(snapshotPath);
    const gz = zlib.gzipSync(raw, { level: 6 });
    const out = opt.encrypt ? encryptBuf(gz, opt.passphrase) : gz;

    fs.writeFileSync(partPath, out);
    fs.renameSync(partPath, finalPath);

    result.file = finalPath;
    result.bytes = out.length;
    result.sha256 = sha256(out);
    fs.writeFileSync(finalPath + '.sha256', result.sha256 + '  ' + path.basename(finalPath) + '\n', 'utf8');

    // 审计归档用「快照」而不是主库：保证归档出来的每一行都已经在这份备份里，
    // 后面才能安全地按 lastId 清理主库中的过期审计记录。
    if (opt.archiveAudit) {
      result.audit = archiveAudit(snapshotPath, dir);
      if (opt.pruneAuditDays > 0) {
        result.audit.prunedRows = pruneAudit(opt.dbFile, opt.pruneAuditDays, result.audit.lastId);
      }
    }
    try { fs.unlinkSync(snapshotPath); } catch (e) { /* ignore */ }

    result.pruned = pruneBackups(dir, {
      prefix: opt.prefix, keepDays: opt.keepDays, keepCount: opt.keepCount, keepMin: opt.keepMin
    });

    result.ok = true;
  } catch (e) {
    result.error = e.message || String(e);
    try { fs.unlinkSync(partPath); } catch (err) { /* ignore */ }
    try { fs.unlinkSync(snapshotPath); } catch (err) { /* ignore */ }
  }

  result.durationMs = Date.now() - started;

  manifestLine = Object.assign({ ts: new Date().toISOString(), host: os.hostname(), db: opt.dbFile }, result);
  delete manifestLine.pruned;
  manifestLine.prunedCount = result.pruned.length;
  try {
    fs.appendFileSync(path.join(dir, 'manifest.jsonl'), JSON.stringify(manifestLine) + '\n', 'utf8');
  } catch (e) { /* 清单写失败不影响备份本身 */ }

  return result;
}

/* ------------------------------------------------------------------ */
/* 校验 / 还原 / 列表                                                   */
/* ------------------------------------------------------------------ */

function readBackup(file, passphrase) {
  if (!fs.existsSync(file)) throw new Error('备份文件不存在：' + file);
  let buf = fs.readFileSync(file);
  if (isEncrypted(buf)) {
    if (!passphrase) throw new Error('这是加密备份，需要 BACKUP_PASSPHRASE 或 --passphrase');
    buf = decryptBuf(buf, passphrase);
  }
  try {
    return zlib.gunzipSync(buf);
  } catch (e) {
    throw new Error('解压失败：文件不是有效的 gzip 备份');
  }
}

function verifyBackup(file, { passphrase = '' } = {}) {
  const raw = readBackup(file, passphrase);
  const tmp = path.join(os.tmpdir(), 'omnigrowth-verify-' + crypto.randomBytes(6).toString('hex') + '.db');
  try {
    fs.writeFileSync(tmp, raw);
    const info = inspect(tmp);
    return Object.assign({ file, bytes: raw.length }, info);
  } finally {
    try { fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
  }
}

async function restoreBackup(file, over = {}) {
  const opt = mergeOpts(over);
  if (!opt.force) throw new Error('还原会覆盖当前数据库，请加 --force 确认（并先停掉服务）');

  const verify = verifyBackup(file, { passphrase: opt.passphrase });
  if (!verify.ok) throw new Error('备份文件校验失败：' + verify.integrity);

  const dbFile = opt.dbFile;
  ensureDir(path.dirname(dbFile));

  // 1) 先把当前库另存一份，防止还原错文件
  let safety = '';
  if (fs.existsSync(dbFile)) {
    safety = dbFile + '.pre-restore-' + stamp();
    try {
      await snapshot(dbFile, safety);
    } catch (e) {
      fs.copyFileSync(dbFile, safety);   // 极端情况下退化为直接复制
    }
  }

  // 2) 落盘到同目录（保证 rename 不跨盘），再原子替换
  const raw = readBackup(file, opt.passphrase);
  const tmp = path.join(path.dirname(dbFile), '.restore-' + stamp() + '.db');
  fs.writeFileSync(tmp, raw);

  for (const ext of ['-wal', '-shm']) {
    try { fs.unlinkSync(dbFile + ext); } catch (e) { /* ignore */ }
  }

  try {
    fs.renameSync(tmp, dbFile);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (err) { /* ignore */ }
    if (e.code === 'EBUSY' || e.code === 'EPERM') {
      throw new Error('数据库文件被占用，请先停止 server.js 再还原');
    }
    throw e;
  }

  const after = inspect(dbFile);
  return { ok: after.ok, safety, counts: after.counts, sqliteVersion: after.sqliteVersion };
}

function listBackups({ dir = DEFAULTS.dir, prefix = DEFAULTS.prefix } = {}) {
  const files = listBackupFiles(dir, prefix);
  const manifest = [];
  const mf = path.join(dir, 'manifest.jsonl');
  if (fs.existsSync(mf)) {
    for (const line of fs.readFileSync(mf, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try { manifest.push(JSON.parse(line)); } catch (e) { /* 跳过坏行 */ }
    }
  }
  const byFile = new Map(manifest.map(m => [path.basename(m.file || ''), m]));
  return files.map(f => {
    const m = byFile.get(f.file) || {};
    return Object.assign({}, f, {
      counts: m.counts || null,
      ok: m.ok !== false,
      createdAt: new Date(f.mtime).toISOString(),
      createdAtLocal: new Date(f.mtime).toLocaleString('zh-CN', { hour12: false })
    });
  });
}

module.exports = {
  DEFAULTS, createBackup, verifyBackup, restoreBackup, listBackups,
  archiveAudit, pruneAudit, inspect, humanSize, stamp
};
