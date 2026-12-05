'use strict';
/**
 * 智讯云播 · 服务端日志落盘（按天滚动）
 *
 * 背景：正式使用就绪检查（2026-12-05 §六-14）——此前服务端只有 console 输出，
 * 靠进程管理器捕获，排障时无据可查。本模块把关键请求/错误/审计事件按天写到
 * logs/server-YYYY-MM-DD.log（本地时区），不改变现有 console 行为。
 *
 * 安全：写入前统一脱敏——密码/令牌/密钥类字段、Bearer 令牌、卡密码一律掩码，
 * 绝不把密钥与密码写进日志。
 *
 * 开关：FILE_LOG=0 关闭；LOG_DIR 可改目录（默认 <仓库根>/logs，已在 .gitignore）。
 */

const fs = require('fs');
const path = require('path');

let logDir = '';
let stream = null;
let streamDay = '';

function pad(n) { return String(n).padStart(2, '0'); }

function dayStr(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function tsStr(d) {
  d = d || new Date();
  return dayStr(d) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
}

/** 日志脱敏：密钥/密码/令牌/卡密一律掩码 */
function redact(s) {
  return String(s == null ? '' : s)
    .replace(/("(?:password|passwd|pwd|token|secret|api[_-]?key|apikey|authorization|cookie|sig|access[_-]?key)"\s*:\s*")[^"]*"/gi, '$1***"')
    .replace(/\b(password|passwd|pwd|token|secret|api[_-]?key|apikey|authorization|cookie|sig|access[_-]?key)=[^\s&,;]+/gi, '$1=***')
    .replace(/Bearer\s+[A-Za-z0-9._\-]+/gi, 'Bearer ***')
    .replace(/XM-[A-Z0-9]{4}-[A-Z0-9]{4}/gi, 'XM-****-****');
}

function openStream(day) {
  try { if (stream) stream.end(); } catch (e) { /* 忽略 */ }
  stream = fs.createWriteStream(path.join(logDir, 'server-' + day + '.log'), { flags: 'a' });
  stream.on('error', () => { /* 写盘失败不影响主流程 */ });
  streamDay = day;
}

function write(level, tag, msg) {
  if (!logDir) return;
  try {
    const day = dayStr();
    if (day !== streamDay) openStream(day);
    stream.write(tsStr() + ' [' + level + ']' + (tag ? ' [' + tag + ']' : '') + ' ' + redact(msg) + '\n');
  } catch (e) { /* 日志失败不影响主流程 */ }
}

function init(dir) {
  logDir = String(dir || '');
  if (!logDir) return api;
  try { fs.mkdirSync(logDir, { recursive: true }); } catch (e) { /* 目录建不了就静默降级为不落盘 */ }
  try { openStream(dayStr()); } catch (e) { logDir = ''; }
  return api;
}

const api = {
  init,
  info: (tag, msg) => write('INFO', tag, msg),
  warn: (tag, msg) => write('WARN', tag, msg),
  error: (tag, msg) => write('ERROR', tag, msg),
  redact,
  dir: () => logDir,
  /** 测试/关停用：刷盘并关闭 */
  close: () => { try { if (stream) stream.end(); } catch (e) { /* 忽略 */ } stream = null; streamDay = ''; },
};

module.exports = api;
