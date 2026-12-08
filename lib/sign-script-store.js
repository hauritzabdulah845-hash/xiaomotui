'use strict';
/**
 * 壳内「可热更签名脚本」存储（备用通道）
 * ─────────────────────────────────────────────────────────────
 * 作用：签名脚本不放 APK，由服务端下发；Android 壳隐藏 WebView 执行后拿到
 *      WSS 连接信息，再由原生建连收帧。脚本失效时服务端替换即可生效，无需发版。
 *
 * 存储：<DATA_DIR>/shell-sign/<platform>.js + <platform>.meta.json
 * 约束：平台标识只允许小写字母/数字/下划线/短横线（防路径穿越）；
 *      脚本 100B ~ 4MB；写入走临时文件 + rename，避免客户端读到半截脚本。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const MIN_BYTES = 100;
const MAX_BYTES = 4 * 1024 * 1024;
const PLATFORM_RE = /^[a-z][a-z0-9_-]{1,23}$/;

function normalizePlatform(p) {
  return String(p || '').trim().toLowerCase();
}

function validPlatform(p) {
  return PLATFORM_RE.test(p);
}

function dirOf(baseDir) {
  return path.join(baseDir, 'shell-sign');
}

function scriptFile(baseDir, platform) {
  return path.join(dirOf(baseDir), platform + '.js');
}

function metaFile(baseDir, platform) {
  return path.join(dirOf(baseDir), platform + '.meta.json');
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * 读取平台签名脚本。
 * @returns {null | {platform:string, version:string, sha256:string, updatedAt:string, bytes:number, script:string}}
 */
function get(baseDir, platform) {
  const pf = normalizePlatform(platform);
  if (!validPlatform(pf)) return null;
  let script = '';
  try {
    script = fs.readFileSync(scriptFile(baseDir, pf), 'utf8');
  } catch (e) {
    return null;
  }
  if (!script) return null;
  const buf = Buffer.from(script, 'utf8');
  let meta = {};
  try {
    meta = JSON.parse(fs.readFileSync(metaFile(baseDir, pf), 'utf8')) || {};
  } catch (e) {
    meta = {};
  }
  const sha = sha256(buf);
  return {
    platform: pf,
    version: meta.version || sha.slice(0, 12),
    sha256: sha,
    updatedAt: meta.updatedAt || '',
    bytes: buf.length,
    script,
  };
}

/**
 * 保存 / 覆盖平台签名脚本。
 * @returns {{ok:true, platform:string, version:string, sha256:string, updatedAt:string, bytes:number} | {ok:false, error:string}}
 */
function save(baseDir, platform, script) {
  const pf = normalizePlatform(platform);
  if (!validPlatform(pf)) return { ok: false, error: '平台标识不合法（仅小写字母/数字/下划线/短横线）' };
  const text = String(script == null ? '' : script);
  const buf = Buffer.from(text, 'utf8');
  if (buf.length < MIN_BYTES) return { ok: false, error: '脚本内容过短（至少 ' + MIN_BYTES + ' 字节）' };
  if (buf.length > MAX_BYTES) return { ok: false, error: '脚本内容过大（上限 4MB）' };
  try {
    fs.mkdirSync(dirOf(baseDir), { recursive: true });
    const fp = scriptFile(baseDir, pf);
    const tmp = fp + '.tmp-' + process.pid + '-' + Date.now();
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, fp);
    const sha = sha256(buf);
    const meta = {
      platform: pf,
      version: sha.slice(0, 12),
      sha256: sha,
      bytes: buf.length,
      updatedAt: new Date().toISOString(),
    };
    fs.writeFileSync(metaFile(baseDir, pf), JSON.stringify(meta, null, 2), 'utf8');
    return Object.assign({ ok: true }, meta);
  } catch (e) {
    return { ok: false, error: '保存失败：' + (e && e.message ? e.message : e) };
  }
}

module.exports = { get, save, MIN_BYTES, MAX_BYTES };
