'use strict';
/**
 * 记录写入的「不丢字段」合并层。
 *
 * 【为什么需要】
 * 原先是 `Object.assign(item, data)` 一把覆盖，看着像"局部更新"，实际有三个坑：
 *   1. 嵌套对象整体替换 —— 前端只改了 subAnchor.enabled，subAnchor.voices 直接消失；
 *   2. 类型漂移 —— 表单把布尔/数字都提交成字符串，`"false"` 在业务判断里是真值，
 *      `"30"` 参与算术变成字符串拼接；
 *   3. 空白覆盖 —— 表单里没填的字段提交空串，把库里已有的值冲掉。
 *
 * 【三条规则】
 *   A. 未知键一律原样保留。库里可能有更新版客户端写入的、服务端还不认识的键，
 *      服务端保存一次不能把它们抹掉（这正是手机端当年被"清空第三方 TTS 凭证"咬的地方）。
 *   B. 已知键按类型归一，归一失败就不写，并回报 ignored，绝不猜。
 *   C. 嵌套对象递归合并，数组整体替换（数组的下标语义不适合 merge）。
 *
 * 【空值口径】
 *   - `undefined`：没提交，跳过。
 *   - `null`：只有 schema 声明 nullable 的字段才允许清空。
 *   - `''`：字符串字段是合法清空；布尔/数字/数组/对象字段视为"没填"，跳过并回报。
 *     这一条是防"表单没填就冲掉旧值"的关键。
 */

/** 任何情况下都不允许由外部写入的字段。 */
const IMMUTABLE_FIELDS = new Set([
  'id', 'createdAt', 'created_at', 'tenantId', 'password', 'passwordHash', 'passwordSalt', '_rev',
]);

const TRUE_WORDS = new Set(['true', '1', '是', '启用', '开', '开启', '已启用', 'on', 'yes', 'y', '有']);
const FALSE_WORDS = new Set(['false', '0', '否', '停用', '关', '关闭', '未启用', 'off', 'no', 'n', '无']);

const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** 由已有值推断类型；推断不出来返回 'any'（原样写入）。 */
function inferType(value) {
  if (typeof value === 'boolean') return 'bool';
  if (typeof value === 'number') return Number.isInteger(value) ? 'int' : 'number';
  if (Array.isArray(value)) return 'array';
  if (isPlainObject(value)) return 'object';
  if (typeof value === 'string') return 'string';
  return 'any';
}

function toBool(value) {
  if (typeof value === 'boolean') return { ok: true, value };
  if (typeof value === 'number') {
    if (value === 1) return { ok: true, value: true };
    if (value === 0) return { ok: true, value: false };
    return { ok: false };
  }
  if (typeof value === 'string') {
    const t = value.trim().toLowerCase();
    if (TRUE_WORDS.has(t)) return { ok: true, value: true };
    if (FALSE_WORDS.has(t)) return { ok: true, value: false };
  }
  return { ok: false };
}

function toNumber(value, integer) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return { ok: false };
    return { ok: true, value: integer ? Math.trunc(value) : value };
  }
  if (typeof value === 'string') {
    const t = value.trim().replace(/[,，\s]/g, '');
    if (t === '') return { ok: false };
    const n = Number(t);
    if (!Number.isFinite(n)) return { ok: false };
    return { ok: true, value: integer ? Math.trunc(n) : n };
  }
  return { ok: false };
}

/** 一行一条 → 数组。用于模板、文案这类输入。 */
function toLines(value) {
  if (Array.isArray(value)) {
    return { ok: true, value: value.filter((x) => x !== null && x !== undefined && typeof x !== 'object').map((x) => String(x)).filter((x) => x.trim() !== '') };
  }
  if (typeof value === 'string') {
    return { ok: true, value: value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) };
  }
  return { ok: false };
}

/**
 * 把一个外部提交值按类型归一。
 * @returns {{ok:boolean, value?:any, coerced?:boolean, reason?:string}}
 */
function coerce(type, value) {
  switch (type) {
    case 'bool': {
      const r = toBool(value);
      if (!r.ok) return { ok: false, reason: 'type:bool' };
      return { ok: true, value: r.value, coerced: typeof value !== 'boolean' };
    }
    case 'int':
    case 'number': {
      const r = toNumber(value, type === 'int');
      if (!r.ok) return { ok: false, reason: 'type:number' };
      return { ok: true, value: r.value, coerced: typeof value !== 'number' };
    }
    case 'lines': {
      const r = toLines(value);
      if (!r.ok) return { ok: false, reason: 'type:lines' };
      return { ok: true, value: r.value, coerced: !Array.isArray(value) };
    }
    case 'array': {
      if (!Array.isArray(value)) return { ok: false, reason: 'type:array' };
      return { ok: true, value: value.filter((x) => x !== undefined), coerced: false };
    }
    case 'object': {
      if (!isPlainObject(value)) return { ok: false, reason: 'type:object' };
      return { ok: true, value, coerced: false };
    }
    case 'string': {
      if (typeof value === 'string') return { ok: true, value, coerced: false };
      if (typeof value === 'number' || typeof value === 'boolean') return { ok: true, value: String(value), coerced: true };
      return { ok: false, reason: 'type:string' };
    }
    default:
      return { ok: true, value, coerced: false };
  }
}

/**
 * 深合并：对象递归、数组替换、其余覆盖。
 * 未知子键保留（以 base 为底）。
 */
function deepMerge(base, patch) {
  if (!isPlainObject(patch)) return patch;
  const out = isPlainObject(base) ? Object.assign({}, base) : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    if (isPlainObject(v) && isPlainObject(out[k])) out[k] = deepMerge(out[k], v);
    else out[k] = v;
  }
  return out;
}

/**
 * 合并一条记录。
 *
 * @param {object} existing 库里的记录（不会被修改）
 * @param {object} patch    外部提交
 * @param {object} schema   { fields:{k:'bool'|'int'|'number'|'string'|'lines'|'array'|'object'},
 *                            nullable:[k], keepEmpty:[k], nested:{k:{fields:{...}}}, maxLength:{k:number} }
 * @returns {{record, changed, changes, ignored, coerced}}
 */
function mergeRecord(existing, patch, schema = {}) {
  const base = isPlainObject(existing) ? existing : {};
  const input = isPlainObject(patch) ? patch : {};
  const fields = schema.fields || {};
  const nullable = new Set(schema.nullable || []);
  const keepEmpty = new Set(schema.keepEmpty || []);
  const nested = schema.nested || {};
  const maxLength = schema.maxLength || {};

  const record = Object.assign({}, base);
  const changes = [];
  const ignored = [];
  const coerced = [];

  for (const [key, raw] of Object.entries(input)) {
    if (raw === undefined) continue;
    if (IMMUTABLE_FIELDS.has(key)) {
      ignored.push({ key, reason: 'immutable' });
      continue;
    }

    const type = fields[key] || inferType(base[key]);

    if (raw === null) {
      if (!nullable.has(key)) {
        ignored.push({ key, reason: 'null-not-allowed' });
        continue;
      }
      if (base[key] !== null) changes.push({ key, from: base[key], to: null });
      record[key] = null;
      continue;
    }

    if (raw === '' || (Array.isArray(raw) && raw.length === 0 && base[key] && Array.isArray(base[key]) && base[key].length === 0)) {
      if (raw === '' && (type === 'bool' || type === 'int' || type === 'number' || type === 'array' || type === 'object')) {
        // 表单没填 → 不动旧值。这是"空串冲掉配置"的主要来源。
        ignored.push({ key, reason: 'blank-skipped' });
        continue;
      }
      if (raw === '' && keepEmpty.has(key)) {
        ignored.push({ key, reason: 'blank-protected' });
        continue;
      }
    }

    if (maxLength[key] && typeof raw === 'string' && raw.length > maxLength[key]) {
      ignored.push({ key, reason: 'too-long' });
      continue;
    }

    if (type === 'object' && isPlainObject(raw)) {
      const spec = nested[key];
      const merged = spec ? mergeNested(base[key], raw, spec) : deepMerge(base[key], raw);
      if (JSON.stringify(merged) !== JSON.stringify(base[key])) changes.push({ key, from: base[key], to: merged });
      record[key] = merged;
      continue;
    }

    const r = coerce(type, raw);
    if (!r.ok) {
      ignored.push({ key, reason: r.reason || 'coerce-failed' });
      continue;
    }
    if (r.coerced) coerced.push({ key, from: raw, to: r.value });
    if (JSON.stringify(r.value) !== JSON.stringify(base[key])) changes.push({ key, from: base[key], to: r.value });
    record[key] = r.value;
  }

  return { record, changed: changes.length > 0, changes, ignored, coerced };
}

/** 嵌套对象合并：叶子按 spec.fields 归一，未知子键保留。 */
function mergeNested(baseObj, patchObj, spec = {}) {
  const base = isPlainObject(baseObj) ? baseObj : {};
  const fields = spec.fields || {};
  const out = Object.assign({}, base);

  // mapOf：这个键下是「id → 子对象」的映射（如 settings.liveConfigs.<platform>），
  // 每个子对象各按一份 schema 合并，未提交的 id 保持原样。
  if (spec.mapOf) {
    for (const [k, v] of Object.entries(patchObj)) {
      if (v === undefined) continue;
      if (!isPlainObject(v)) continue;
      out[k] = mergeRecord(base[k] || {}, v, spec.mapOf).record;
    }
    return out;
  }

  for (const [k, v] of Object.entries(patchObj)) {
    if (v === undefined) continue;
    const type = fields[k] || inferType(base[k]);
    if (v === null) { out[k] = null; continue; }
    if (v === '' && (type === 'bool' || type === 'int' || type === 'number' || type === 'array' || type === 'object')) continue;
    if (type === 'object' && isPlainObject(v)) { out[k] = deepMerge(base[k], v); continue; }
    if (Array.isArray(base[k]) && !Array.isArray(v) && type === 'array') continue;
    const r = coerce(type, v);
    if (r.ok) out[k] = r.value;
  }
  return out;
}

module.exports = { mergeRecord, deepMerge, coerce, inferType, IMMUTABLE_FIELDS };
