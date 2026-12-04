'use strict';
/**
 * 智讯云播 · 敏感字段落盘加密（AES-256-GCM）
 * ------------------------------------------------------------
 * 问题：数据库是明文 SQLite 文件，谁拿到 data/omnigrowth.db 就等于
 *       拿到了所有租户的抖音 ClientSecret、AI API Key、平台 access_token。
 *       备份文件（哪怕开了 BACKUP_ENCRYPT）在导出/交接时也常被随手拷走。
 *
 * 做法：字段级信封加密，只加密「确实是密钥」的字段，不动业务数据。
 *   - 存储格式：enc:v1:<iv_b64>:<tag_b64>:<ciphertext_b64>（base64url）
 *   - 密钥来源：环境变量 OMNI_SECRET_KEY（推荐，生产用）
 *              → 否则读 data/secret.key（首次自动生成，权限 0600）
 *   - 内存里始终是明文：业务代码读到的就是原值，不需要到处解密。
 *   - 向后兼容：库里已有的明文值原样读出（decrypt 对非 enc: 前缀直接透传），
 *     下一次保存时自动升级成密文，不需要写迁移脚本。
 *
 * 边界（必须知道）：
 *   1. 密钥文件和数据库放在同一台机器上时，能读数据库的人通常也能读密钥文件。
 *      真正隔离需要把密钥放到 KMS / 环境变量注入（生产建议这么做）。
 *   2. 加密的是「字段值」，不是整个库；查询/索引不受影响，因为业务上不需要按密钥检索。
 *   3. 密钥丢失 = 已加密的密钥字段永久无法恢复（业务数据不受影响）。
 *      所以 data/secret.key 必须和数据库备份同等对待，或者直接用环境变量注入。
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PREFIX = 'enc:v1:';
const ALGO = 'aes-256-gcm';
const IV_LEN = 12;
const TAG_LEN = 16;

/* ------------------------------------------------------------------ */
/* 密钥                                                                */
/* ------------------------------------------------------------------ */

const b64u = {
  enc: (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64')
};

/** 环境变量里的密钥：支持 64 位 hex / 44 位 base64 / 32 字节原始串 */
function parseKey(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) return Buffer.from(s, 'hex');
  try {
    const b = Buffer.from(s, 'base64');
    if (b.length === 32) return b;
  } catch (e) { /* ignore */ }
  if (Buffer.byteLength(s) === 32) return Buffer.from(s, 'utf8');
  return null;
}

/**
 * 解析密钥：环境变量优先，其次密钥文件，都没有就生成一个。
 * @param {{envKey?:string, keyFile?:string, allowCreate?:boolean, quiet?:boolean}} opts
 */
function resolveKey(opts = {}) {
  const envKey = opts.envKey !== undefined ? opts.envKey : process.env.OMNI_SECRET_KEY;
  const keyFile = opts.keyFile || process.env.OMNI_SECRET_KEY_FILE || '';

  const fromEnv = parseKey(envKey);
  if (fromEnv) return { key: fromEnv, source: 'env', keyFile: '', created: false };

  if (keyFile) {
    if (fs.existsSync(keyFile)) {
      const k = parseKey(fs.readFileSync(keyFile, 'utf8'));
      if (k) return { key: k, source: 'file', keyFile, created: false };
      throw new Error('密钥文件格式不对（需 64 位 hex 或 32 字节 base64）：' + keyFile);
    }
    if (opts.allowCreate === false) throw new Error('密钥文件不存在：' + keyFile);
    const k = crypto.randomBytes(32);
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    const tmp = keyFile + '.tmp' + process.pid;
    fs.writeFileSync(tmp, k.toString('hex') + '\n', { mode: 0o600 });
    fs.renameSync(tmp, keyFile);
    try { fs.chmodSync(keyFile, 0o600); } catch (e) { /* Windows 上可能不支持 */ }
    if (!opts.quiet) console.log('[secret] 已生成新的字段加密密钥：' + keyFile + '（请与数据库一起备份，丢失将无法解密）');
    return { key: k, source: 'file', keyFile, created: true };
  }

  return { key: null, source: 'none', keyFile: '', created: false };
}

/* ------------------------------------------------------------------ */
/* 信封加解密                                                          */
/* ------------------------------------------------------------------ */

function createSecretBox(opts = {}) {
  const resolved = resolveKey(opts);
  const key = resolved.key;
  const errors = [];
  const stats = { enc: 0, dec: 0, failed: 0, passthrough: 0 };

  const isEnc = (v) => typeof v === 'string' && v.startsWith(PREFIX);

  function encrypt(plain) {
    if (plain == null || plain === '') return plain == null ? '' : plain;
    if (!key) return String(plain);           // 没配密钥就退化为明文，但要能看出来
    const s = String(plain);
    if (isEnc(s)) return s;                   // 已加密，避免二次包裹
    const iv = crypto.randomBytes(IV_LEN);
    const cipher = crypto.createCipheriv(ALGO, key, iv, { authTagLength: TAG_LEN });
    const ct = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    stats.enc++;
    return PREFIX + b64u.enc(iv) + ':' + b64u.enc(tag) + ':' + b64u.enc(ct);
  }

  function decrypt(v) {
    if (typeof v !== 'string' || !v) return typeof v === 'string' ? v : '';
    if (!isEnc(v)) { if (v) stats.passthrough++; return v; }   // 老数据明文，原样返回
    if (!key) { stats.failed++; pushError('no-key', '没有可用密钥，无法解密'); return ''; }
    try {
      const parts = v.slice(PREFIX.length).split(':');
      if (parts.length !== 3) throw new Error('格式不对');
      const iv = b64u.dec(parts[0]);
      const tag = b64u.dec(parts[1]);
      const ct = b64u.dec(parts[2]);
      if (iv.length !== IV_LEN) throw new Error('iv 长度不对');
      const decipher = crypto.createDecipheriv(ALGO, key, iv, { authTagLength: TAG_LEN });
      decipher.setAuthTag(tag);
      const out = Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
      stats.dec++;
      return out;
    } catch (e) {
      // 换了密钥 / 密文被改过：不能把整个租户的数据卡死，返回空值并记账
      stats.failed++;
      pushError('decrypt-failed', e.message);
      return '';
    }
  }

  function pushError(code, msg) {
    if (errors.length > 50) return;
    if (errors.some(x => x.code === code && x.msg === msg)) return;
    errors.push({ code, msg, at: new Date().toISOString() });
    console.warn('[secret] ' + code + '：' + msg);
  }

  /** 对单个对象按字段名加密（浅层；嵌套对象用 paths） */
  function encryptFields(obj, fields) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(fields) || !fields.length) return obj;
    const out = Object.assign({}, obj);
    for (const f of fields) {
      if (typeof out[f] === 'string' && out[f]) out[f] = encrypt(out[f]);
    }
    return out;
  }
  function decryptFields(obj, fields) {
    if (!obj || typeof obj !== 'object' || !Array.isArray(fields) || !fields.length) return obj;
    for (const f of fields) {
      if (typeof obj[f] === 'string' && obj[f]) obj[f] = decrypt(obj[f]);
    }
    return obj;
  }

  const fingerprint = key
    ? crypto.createHash('sha256').update(key).digest('hex').slice(0, 12)
    : '';

  return {
    ready: !!key,
    source: resolved.source,
    keyFile: resolved.keyFile,
    created: resolved.created,
    fingerprint,
    encrypt, decrypt, isEnc, encryptFields, decryptFields,
    errors, stats,
    info() {
      return {
        enabled: !!key, source: resolved.source, keyFile: resolved.keyFile,
        fingerprint, errors: errors.slice(0, 10),
        encryptedValues: stats.enc, decryptedValues: stats.dec, failed: stats.failed
      };
    }
  };
}

/* ------------------------------------------------------------------ */
/* 集合 → 敏感字段表                                                    */
/* ------------------------------------------------------------------ */

/**
 * 哪些集合的哪些字段要加密。
 * 只放「拿到就等于拿到权限或金钱」的字段；用户密码存的是 scrypt 哈希，不再二次加密。
 */
const SECRET_FIELDS = {
  settings: ['douyinClientSecret', 'aiApiKey', 'ttsApiKey', 'payPrivateKey', 'payWebhookSecret', 'barrageSignApiKey', 'barrageBiliCookie', 'smtpPassword', 'webhookSecret'],
  socialAccounts: ['accessToken', 'refreshToken'],
  realNameAuth: ['contactIdCard'],   // 实名认证联系人证件号：落库加密，对外一律脱敏
  cardKeys: [],              // 卡密本身是凭据，但需要能按码查询/展示，明文 + 租户隔离
  liveTasks: []              // 任务里只有话术，没有密钥
};

/** 生成给 Store 用的编解码器：落盘前加密、读库后解密 */
function makeCodec(box, spec = SECRET_FIELDS) {
  const fieldsOf = (coll) => spec[coll] || [];
  return {
    /** 返回新对象，绝不就地修改（内存缓存必须保持明文） */
    encode(coll, row) {
      const f = fieldsOf(coll);
      if (!f.length || !row || typeof row !== 'object') return row;
      return box.encryptFields(row, f);
    },
    /** 就地解密即可：解出来的就是内存缓存要用的明文 */
    decode(coll, row) {
      const f = fieldsOf(coll);
      if (!f.length || !row || typeof row !== 'object') return row;
      return box.decryptFields(row, f);
    },
    fieldsOf
  };
}

/** 对外展示用：永远是掩码，不管库里是明文还是密文 */
function maskSecret(v) {
  if (!v) return '';
  return '******';
}

module.exports = {
  PREFIX, createSecretBox, resolveKey, makeCodec, maskSecret,
  SECRET_FIELDS, isEncrypted: (v) => typeof v === 'string' && v.startsWith(PREFIX)
};
