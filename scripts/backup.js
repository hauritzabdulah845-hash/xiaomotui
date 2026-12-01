#!/usr/bin/env node
/**
 * 备份命令行
 *
 *   node scripts/backup.js                        # 备份 + 审计归档 + 清理旧备份
 *   node scripts/backup.js --list                 # 看已有备份
 *   node scripts/backup.js --verify <file>        # 校验某个备份能不能还原
 *   node scripts/backup.js --restore <file> --force   # 还原（先停服务！）
 *
 * 常用参数
 *   --dir <path>             备份目录，默认 ./backups
 *   --keep-days <n>          保留天数，默认 30
 *   --keep-count <n>         保留份数，默认 60
 *   --encrypt                加密（需 BACKUP_PASSPHRASE 或 --passphrase）
 *   --passphrase <str>       加密口令
 *   --no-archive             本次不做审计归档
 *   --prune-audit-days <n>   归档后删除 n 天前的审计行（默认 0 = 不删）
 *   --json                   机器可读输出（调度器/监控用）
 */
'use strict';

const path = require('path');
const backupLib = require('../lib/backup');

function parseArgs(argv) {
  const o = { action: 'backup', force: false, json: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--dir') o.dir = path.resolve(next());
    else if (a === '--db') o.dbFile = path.resolve(next());
    else if (a === '--prefix') o.prefix = next();
    else if (a === '--keep-days') o.keepDays = Number(next());
    else if (a === '--keep-count') o.keepCount = Number(next());
    else if (a === '--keep-min') o.keepMin = Number(next());
    else if (a === '--encrypt') o.encrypt = true;
    else if (a === '--no-encrypt') o.encrypt = false;
    else if (a === '--passphrase') o.passphrase = next();
    else if (a === '--no-archive') o.archiveAudit = false;
    else if (a === '--prune-audit-days') o.pruneAuditDays = Number(next());
    else if (a === '--list') o.action = 'list';
    else if (a === '--verify') { o.action = 'verify'; o.file = path.resolve(next()); }
    else if (a === '--restore') { o.action = 'restore'; o.file = path.resolve(next()); }
    else if (a === '--force') o.force = true;
    else if (a === '--json') o.json = true;
    else if (a === '--quiet') o.quiet = true;
    else if (a === '--help' || a === '-h') o.action = 'help';
  }
  return o;
}

const fmt = (n) => backupLib.humanSize(n);
const line = () => console.log('──────────────────────────────────────────────────────');

function printHelp() {
  console.log(`智讯云播 · 备份工具

  node scripts/backup.js                         备份一次
  node scripts/backup.js --list                  列出已有备份
  node scripts/backup.js --verify <文件>         校验备份
  node scripts/backup.js --restore <文件> --force 还原（先停服务）

可选：
  --dir <目录>              默认 ./backups（建议指到另一块盘/网络盘）
  --keep-days <天>          默认 30
  --keep-count <份>         默认 60
  --encrypt                 加密备份（AES-256-GCM，需口令）
  --passphrase <口令>       或设环境变量 BACKUP_PASSPHRASE
  --no-archive              本次跳过审计归档
  --prune-audit-days <天>   归档后清理过期审计（默认不删）
  --json                    输出 JSON，便于脚本消费`);
}

(async () => {
  const o = parseArgs(process.argv.slice(2));

  if (o.action === 'help') return printHelp();

  if (o.action === 'list') {
    const rows = backupLib.listBackups({ dir: o.dir || backupLib.DEFAULTS.dir, prefix: o.prefix || backupLib.DEFAULTS.prefix });
    if (o.json) return console.log(JSON.stringify(rows, null, 2));
    if (!rows.length) return console.log('还没有任何备份。执行 node scripts/backup.js 生成第一份。');
    console.log('\n现有备份（新→旧）：');
    line();
    rows.forEach((r, i) => {
      const c = r.counts || {};
      console.log(
        String(i + 1).padStart(2) + '. ' + r.file + (r.encrypted ? '  [加密]' : '') + (r.ok ? '' : '  ⚠校验异常') + '\n' +
        '    ' + r.createdAtLocal + '   ' + fmt(r.bytes) +
        '   租户 ' + (c.tenants == null ? '-' : c.tenants) + ' / 记录 ' + (c.docs == null ? '-' : c.docs)
      );
    });
    line();
    return console.log('共 ' + rows.length + ' 份，占用 ' + fmt(rows.reduce((s, r) => s + r.bytes, 0)) + '\n');
  }

  if (o.action === 'verify') {
    const r = backupLib.verifyBackup(o.file, { passphrase: o.passphrase || process.env.BACKUP_PASSPHRASE || '' });
    if (o.json) return console.log(JSON.stringify(r, null, 2));
    console.log('\n' + (r.ok ? '✓ 备份完好' : '✗ 备份损坏') + '：' + path.basename(o.file));
    console.log('  完整性：' + r.integrity + '   SQLite ' + r.sqliteVersion);
    console.log('  内容  ：租户 ' + r.counts.tenants + ' / 记录 ' + r.counts.docs + ' / 会话 ' + r.counts.sessions + ' / 审计 ' + r.counts.audit + '\n');
    process.exit(r.ok ? 0 : 1);
  }

  if (o.action === 'restore') {
    const r = await backupLib.restoreBackup(o.file, {
      dbFile: o.dbFile || backupLib.DEFAULTS.dbFile,
      force: o.force,
      passphrase: o.passphrase || process.env.BACKUP_PASSPHRASE || ''
    });
    if (o.json) return console.log(JSON.stringify(r, null, 2));
    console.log('\n✓ 已还原：' + path.basename(o.file));
    console.log('  租户 ' + r.counts.tenants + ' / 记录 ' + r.counts.docs);
    if (r.safety) console.log('  还原前的库已另存：' + r.safety);
    console.log('  现在可以启动服务：node server.js\n');
    return;
  }

  // 备份
  const r = await backupLib.createBackup({
    dir: o.dir,
    dbFile: o.dbFile,
    prefix: o.prefix,
    keepDays: Number.isFinite(o.keepDays) ? o.keepDays : undefined,
    keepCount: Number.isFinite(o.keepCount) ? o.keepCount : undefined,
    keepMin: Number.isFinite(o.keepMin) ? o.keepMin : undefined,
    encrypt: o.encrypt,
    passphrase: o.passphrase || process.env.BACKUP_PASSPHRASE || '',
    archiveAudit: o.archiveAudit,
    pruneAuditDays: Number.isFinite(o.pruneAuditDays) ? o.pruneAuditDays : undefined
  });

  if (o.json) {
    console.log(JSON.stringify(r, null, 2));
    process.exit(r.ok ? 0 : 1);
  }

  if (!r.ok) {
    console.error('\n✗ 备份失败：' + r.error + '\n');
    process.exit(1);
  }

  if (!o.quiet) {
    console.log('\n✓ 备份完成');
    line();
    console.log(' 文件    : ' + r.file);
    console.log(' 大小    : ' + fmt(r.bytes) + (r.encrypted ? '（已加密）' : ''));
    console.log(' 快照方式: ' + r.mode);
    console.log(' 内容    : 租户 ' + r.counts.tenants + ' / 记录 ' + r.counts.docs + ' / 审计 ' + r.counts.audit);
    console.log(' 校验    : ' + r.sha256.slice(0, 16) + '…');
    console.log(' 耗时    : ' + r.durationMs + ' ms');
    if (r.audit) console.log(' 审计归档: 新增 ' + r.audit.exported + ' 行' + (r.audit.prunedRows ? '，清理 ' + r.audit.prunedRows + ' 行' : ''));
    if (r.pruned.length) console.log(' 清理旧份: ' + r.pruned.length + ' 份');
    line();
  }
})();
