/**
 * 智讯云播 · 每日本地备份调度
 * ------------------------------------------------------------
 * 由 server.js 在启动时拉起，默认每天 03:00 跑一次备份。
 * 触发时用独立子进程执行 scripts/backup.js：
 *   - 备份不占主服务内存，出错也不影响业务
 *   - 用的是独立 SQLite 连接，在线快照，服务不用停
 *
 * 环境变量：
 *   BACKUP_ENABLED=0        关闭进程内调度（改用系统计划任务时设 0）
 *   BACKUP_TIME=03:00       每天备份时间（本地时区）
 *   BACKUP_ON_START=1       启动 60 秒后先跑一次
 *   BACKUP_DIR=...          备份目录
 *   BACKUP_KEEP_DAYS / BACKUP_KEEP_COUNT
 *   BACKUP_ENCRYPT=1 + BACKUP_PASSPHRASE=...
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const LOG_DIR = path.join(ROOT, 'data', 'logs');
const LOG_FILE = path.join(LOG_DIR, 'backup.log');
const MAX_LOG = 2 * 1024 * 1024;

function appendLog(text) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG) {
      fs.renameSync(LOG_FILE, LOG_FILE + '.1');
    }
    const local = new Date().toLocaleString('zh-CN', { hour12: false });
    fs.appendFileSync(LOG_FILE, '[' + local + '] ' + text + '\n', 'utf8');
  } catch (e) { /* 日志失败不影响主流程 */ }
}

function parseTime(s) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
  if (!m) return { hour: 3, minute: 0 };
  const hour = Math.min(23, Math.max(0, Number(m[1])));
  const minute = Math.min(59, Math.max(0, Number(m[2])));
  return { hour, minute };
}

function nextRun(hour, minute, from = new Date()) {
  const d = new Date(from);
  d.setSeconds(0, 0);
  d.setHours(hour, minute, 0, 0);
  if (d.getTime() <= from.getTime() + 1000) d.setDate(d.getDate() + 1);
  return d;
}

function runBackupOnce(tag) {
  return new Promise((resolve) => {
    const args = [path.join(ROOT, 'scripts', 'backup.js'), '--json'];
    if (process.env.BACKUP_DIR) args.push('--dir', process.env.BACKUP_DIR);
    if (process.env.BACKUP_KEEP_DAYS) args.push('--keep-days', process.env.BACKUP_KEEP_DAYS);
    if (process.env.BACKUP_KEEP_COUNT) args.push('--keep-count', process.env.BACKUP_KEEP_COUNT);
    if (process.env.BACKUP_ENCRYPT === '1') args.push('--encrypt');
    if (process.env.BACKUP_ARCHIVE === '0') args.push('--no-archive');
    if (process.env.BACKUP_PRUNE_AUDIT_DAYS) args.push('--prune-audit-days', process.env.BACKUP_PRUNE_AUDIT_DAYS);

    const child = spawn(process.execPath, args, {
      cwd: ROOT,
      env: Object.assign({}, process.env, { NODE_NO_WARNINGS: '1' }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    });

    let out = '';
    let err = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { err += c; });

    const killTimer = setTimeout(() => {
      try { child.kill(); } catch (e) { /* ignore */ }
      appendLog('[BACKUP] ' + tag + ' 超时（10 分钟）已终止');
    }, 10 * 60 * 1000);
    killTimer.unref && killTimer.unref();

    child.on('exit', (code) => {
      clearTimeout(killTimer);
      let res = null;
      const s = out.indexOf('{');
      if (s >= 0) {
        try { res = JSON.parse(out.slice(s)); } catch (e) { /* 非 JSON 输出 */ }
      }
      if (res && res.ok) {
        appendLog('[BACKUP] ' + tag + ' 成功 file=' + path.basename(res.file) +
          ' size=' + res.bytes + 'B tenants=' + (res.counts && res.counts.tenants) +
          ' docs=' + (res.counts && res.counts.docs) +
          ' audit+' + (res.audit ? res.audit.exported : 0) +
          ' pruned=' + (res.pruned ? res.pruned.length : 0) +
          ' ' + res.durationMs + 'ms');
      } else {
        appendLog('[BACKUP] ' + tag + ' 失败 code=' + code + ' ' +
          ((res && res.error) || err.trim().split('\n').slice(-3).join(' | ') || '未知错误'));
      }
      resolve(res);
    });

    child.on('error', (e) => {
      appendLog('[BACKUP] ' + tag + ' 子进程启动失败：' + e.message);
      resolve(null);
    });
  });
}

/**
 * @returns {{ stop:Function, nextAt:Date|null, info:Object }}
 */
function startBackupScheduler(over = {}) {
  const env = process.env;
  const enabled = (over.enabled != null ? over.enabled : env.BACKUP_ENABLED !== '0');
  if (!enabled) {
    appendLog('[BACKUP] 调度已关闭（BACKUP_ENABLED=0）');
    return { stop() {}, nextAt: null, info: { enabled: false } };
  }

  const { hour, minute } = parseTime(over.time || env.BACKUP_TIME || '03:00');
  let timer = null;
  let stopped = false;
  let running = false;
  let nextAt = nextRun(hour, minute);
  const info = { enabled: true, hour, minute, nextAt: nextAt.toISOString(), logFile: LOG_FILE };

  const schedule = () => {
    if (stopped) return;
    nextAt = nextRun(hour, minute);
    info.nextAt = nextAt.toISOString();
    const delay = Math.max(1000, nextAt.getTime() - Date.now());
    timer = setTimeout(async () => {
      timer = null;
      if (stopped) return;
      if (running) {
        appendLog('[BACKUP] 上一轮还在跑，跳过本次');
      } else {
        running = true;
        await runBackupOnce('定时');
        running = false;
      }
      schedule();
    }, delay);
    timer.unref && timer.unref();
  };

  schedule();

  if (env.BACKUP_ON_START === '1') {
    const t = setTimeout(async () => {
      if (stopped || running) return;
      running = true;
      await runBackupOnce('启动');
      running = false;
    }, 60 * 1000);
    t.unref && t.unref();
  }

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
      info.enabled = false;
    },
    get nextAt() { return nextAt; },
    info
  };
}

module.exports = { startBackupScheduler, runBackupOnce, nextRun, parseTime, LOG_FILE };
