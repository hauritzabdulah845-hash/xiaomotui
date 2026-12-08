/**
 * 审计日志脱敏。
 * 通用动作曾经把请求 JSON 原样写入审计，改密/建号/重置时明文密码会落库。
 * 这里在审计入口统一递归处理：敏感键的值一律替换为 ******，普通字段保留，
 * 这样既能追踪“做了什么”，又不会把口令、密钥、令牌写进日志。
 * 已存在的历史审计记录不会被回改。
 */
'use strict';

const SENSITIVE_KEY = /(pass(word)?|pwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|token|credential|cookie|authorization)/i;
const MASK = '******';

function redactAuditValue(value, depth = 0) {
  if (depth > 8) return '[已截断]';
  if (Array.isArray(value)) return value.map((item) => redactAuditValue(item, depth + 1));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, item] of Object.entries(value)) {
    out[key] = SENSITIVE_KEY.test(key) ? MASK : redactAuditValue(item, depth + 1);
  }
  return out;
}

function redactAuditText(value) {
  const text = String(value == null ? '' : value);
  const trimmed = text.trim();
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try { return JSON.stringify(redactAuditValue(JSON.parse(trimmed))); } catch (e) { /* 不是 JSON 时继续按文本处理 */ }
  }
  return text.replace(
    /((?:old|new|confirm|admin|initial)?pass(?:word)?|pwd|secret|api[-_]?key|access[-_]?key|private[-_]?key|token|credential|cookie|authorization)(\s*[=:]\s*)([^\s,;，；]+)/gi,
    '$1$2' + MASK,
  );
}

module.exports = { MASK, redactAuditValue, redactAuditText };
