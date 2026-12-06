'use strict';
/**
 * qr-lite · 精简 QR Code 编码（零依赖）
 * ─────────────────────────────────────────────────────────────
 * 范围：字节模式（UTF-8）、纠错等级 M、版本 1–9（最大 180 字节，
 * 覆盖下载页 URL 这类短文本绰绰有余）。超出容量返回 null。
 * 用法：QrLite.encode(text) → { version, size, modules }（modules 为
 * 二维布尔数组，true=深色）；QrLite.toSvg(text, {cell, margin, dark, light})。
 * 浏览器挂 window.QrLite，Node 走 module.exports（供测试回读校验）。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.QrLite = api;
})(typeof self !== 'undefined' ? self : this, function () {

  /* ---------- GF(256) ---------- */
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGf() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x; GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();
  function gfMul(a, b) { return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]]; }

  /* ---------- Reed-Solomon ---------- */
  function rsDivisor(deg) {
    const result = new Uint8Array(deg);
    result[deg - 1] = 1;
    let root = 1;
    for (let i = 0; i < deg; i++) {
      for (let j = 0; j < deg; j++) {
        result[j] = gfMul(result[j], root);
        if (j + 1 < deg) result[j] ^= result[j + 1];
      }
      root = gfMul(root, 0x02);
    }
    return result;
  }
  function rsRemainder(data, divisor) {
    const result = new Array(divisor.length).fill(0);
    for (const b of data) {
      const factor = b ^ result.shift();
      result.push(0);
      divisor.forEach((coef, i) => { result[i] ^= gfMul(coef, factor); });
    }
    return Uint8Array.from(result);
  }

  /* ---------- 版本参数（纠错等级 M） ---------- */
  // [纠错码/块, [[块数, 每块数据码], ...], 对齐图案中心, 余数位]
  const VERSIONS = [
    null,
    [10, [[1, 16]], [], 0],
    [16, [[1, 28]], [6, 18], 7],
    [26, [[1, 44]], [6, 22], 7],
    [18, [[2, 32]], [6, 26], 7],
    [24, [[2, 43]], [6, 30], 7],
    [16, [[4, 27]], [6, 34], 7],
    [18, [[4, 31]], [6, 22, 38], 0],
    [22, [[2, 38], [2, 39]], [6, 24, 42], 0],
    [22, [[3, 36], [2, 37]], [6, 26, 46], 0],
  ];
  function dataCapacity(version) {
    return VERSIONS[version][1].reduce((s, g) => s + g[0] * g[1], 0);
  }

  /* ---------- 数据码字 ---------- */
  function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(text);
    const out = [];
    for (let i = 0; i < text.length; i++) {
      let c = text.codePointAt(i);
      if (c > 0xffff) i++;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return Uint8Array.from(out);
  }

  function encodeDataCodewords(bytes, version) {
    const cap = dataCapacity(version);
    const bits = [];
    const push = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    push(0x4, 4);                 // 字节模式 0100
    push(bytes.length, 8);        // 长度（版本 ≤9 为 8 位）
    for (const b of bytes) push(b, 8);
    const capBits = cap * 8;
    const term = Math.min(4, capBits - bits.length);
    for (let i = 0; i < term; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const pads = [0xec, 0x11];
    for (let i = 0; bits.length < capBits; i++) push(pads[i % 2], 8);
    const out = new Uint8Array(cap);
    for (let i = 0; i < cap; i++) {
      let v = 0;
      for (let j = 0; j < 8; j++) v = (v << 1) | bits[i * 8 + j];
      out[i] = v;
    }
    return out;
  }

  function interleaveWithEc(data, version) {
    const [ecLen, groups] = VERSIONS[version];
    const divisor = rsDivisor(ecLen);
    const blocks = [];
    let off = 0;
    for (const [count, per] of groups) {
      for (let i = 0; i < count; i++) {
        const blk = data.slice(off, off + per); off += per;
        blocks.push({ data: blk, ec: rsRemainder(blk, divisor) });
      }
    }
    const out = [];
    const maxData = Math.max(...blocks.map((b) => b.data.length));
    for (let i = 0; i < maxData; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]);
    for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.ec[i]);
    return Uint8Array.from(out);
  }

  /* ---------- 矩阵绘制 ---------- */
  function formatBits(mask) {
    const data = mask; // 纠错等级 M 的等级位为 00，数据 5 位 = 00 + 掩码 3 位
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    return ((data << 10) | (rem & 0x3ff)) ^ 0x5412;
  }
  function versionInfoBits(v) {
    let rem = v;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    return (v << 12) | (rem & 0xfff);
  }
  const MASKS = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (r, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  function buildMatrix(version, codewords) {
    const size = version * 4 + 17;
    const mod = Array.from({ length: size }, () => new Array(size).fill(false));
    const fn = Array.from({ length: size }, () => new Array(size).fill(false));
    const set = (x, y, dark) => {
      if (x >= 0 && x < size && y >= 0 && y < size) { mod[y][x] = dark; fn[y][x] = true; }
    };
    // 定位图案
    const finder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        set(cx + dx, cy + dy, d !== 2 && d !== 4);
      }
    };
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    // 时序图案
    for (let i = 0; i < size; i++) {
      if (!fn[6][i]) set(i, 6, i % 2 === 0);
      if (!fn[i][6]) set(6, i, i % 2 === 0);
    }
    // 对齐图案
    const centers = VERSIONS[version][2];
    for (const cy of centers) for (const cx of centers) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
    // 预留格式信息区（先占位，掩码选定后填）
    const reserveFormat = () => {
      for (let i = 0; i <= 5; i++) set(8, i, true);
      set(8, 7, true); set(8, 8, true); set(7, 8, true);
      for (let i = 9; i < 15; i++) set(14 - i, 8, true);
      for (let i = 0; i < 8; i++) set(size - 1 - i, 8, true);
      for (let i = 8; i < 15; i++) set(8, size - 15 + i, true);
      set(8, size - 8, true); // 深色模块
    };
    reserveFormat();
    // 版本信息（版本 ≥7）
    if (version >= 7) {
      const bits = versionInfoBits(version);
      for (let i = 0; i < 18; i++) {
        const dark = ((bits >>> i) & 1) === 1;
        set(size - 11 + (i % 3), Math.floor(i / 3), dark);
        set(Math.floor(i / 3), size - 11 + (i % 3), dark);
      }
    }
    // 数据位（码字 + 余数位 0）
    const dataBits = [];
    for (const b of codewords) for (let i = 7; i >= 0; i--) dataBits.push((b >>> i) & 1);
    for (let i = 0; i < VERSIONS[version][3]; i++) dataBits.push(0);
    let idx = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        for (let j = 0; j < 2; j++) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (!fn[y][x]) {
            mod[y][x] = idx < dataBits.length ? dataBits[idx++] === 1 : false;
          }
        }
      }
    }
    return { mod, fn, size };
  }

  function applyMask(mod, fn, mask) {
    const size = mod.length;
    const out = mod.map((row) => row.slice());
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      if (!fn[y][x] && MASKS[mask](y, x)) out[y][x] = !out[y][x];
    }
    return out;
  }
  function drawFormat(mod, mask) {
    const size = mod.length;
    const bits = formatBits(mask);
    const bit = (i) => ((bits >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) mod[i][8] = bit(i);
    mod[7][8] = bit(6); mod[8][8] = bit(7); mod[8][7] = bit(8);
    for (let i = 9; i < 15; i++) mod[8][14 - i] = bit(i);
    for (let i = 0; i < 8; i++) mod[8][size - 1 - i] = bit(i);
    for (let i = 8; i < 15; i++) mod[size - 15 + i][8] = bit(i);
    mod[size - 8][8] = true;
    return mod;
  }

  function penalty(mod) {
    const size = mod.length;
    let score = 0;
    const runPenalty = (line) => {
      let s = 0, run = 1;
      for (let i = 1; i <= line.length; i++) {
        if (i < line.length && line[i] === line[i - 1]) run++;
        else { if (run >= 5) s += 3 + (run - 5); run = 1; }
      }
      return s;
    };
    for (let y = 0; y < size; y++) {
      score += runPenalty(mod[y]);
      score += runPenalty(mod.map((row) => row[y]));
    }
    for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
      const v = mod[y][x];
      if (v === mod[y][x + 1] && v === mod[y + 1][x] && v === mod[y + 1][x + 1]) score += 3;
    }
    const patA = [true, false, true, true, true, false, true, false, false, false, false];
    const patB = [false, false, false, false, true, false, true, true, true, false, true];
    const matchAt = (line, i, pat) => pat.every((v, k) => line[i + k] === v);
    for (let y = 0; y < size; y++) {
      const row = mod[y], col = mod.map((r) => r[y]);
      for (let i = 0; i + 11 <= size; i++) {
        if (matchAt(row, i, patA) || matchAt(row, i, patB)) score += 40;
        if (matchAt(col, i, patA) || matchAt(col, i, patB)) score += 40;
      }
    }
    let dark = 0;
    for (const row of mod) for (const v of row) if (v) dark++;
    const total = size * size;
    const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
    score += Math.max(0, k) * 10;
    return score;
  }

  /* ---------- 对外 ---------- */
  function encode(text) {
    const bytes = utf8Bytes(String(text || ''));
    let version = 0;
    for (let v = 1; v <= 9; v++) {
      if (4 + 8 + bytes.length * 8 <= dataCapacity(v) * 8) { version = v; break; }
    }
    if (!version) return null;
    const data = encodeDataCodewords(bytes, version);
    const all = interleaveWithEc(data, version);
    const { mod, fn, size } = buildMatrix(version, all);
    let best = null, bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      const cand = drawFormat(applyMask(mod, fn, mask), mask);
      const s = penalty(cand);
      if (s < bestScore) { bestScore = s; best = cand; }
    }
    return { version, size, modules: best };
  }

  function toSvg(text, opts) {
    const o = Object.assign({ cell: 8, margin: 2, dark: '#111827', light: '#ffffff' }, opts || {});
    const qr = encode(text);
    if (!qr) return '';
    const dim = (qr.size + o.margin * 2) * o.cell;
    let rects = '';
    for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) {
      if (qr.modules[y][x]) {
        rects += '<rect x="' + ((x + o.margin) * o.cell) + '" y="' + ((y + o.margin) * o.cell) +
          '" width="' + o.cell + '" height="' + o.cell + '"/>';
      }
    }
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + dim + ' ' + dim +
      '" width="100%" height="100%" role="img" aria-label="下载二维码">' +
      '<rect width="' + dim + '" height="' + dim + '" fill="' + o.light + '"/>' +
      '<g fill="' + o.dark + '">' + rects + '</g></svg>';
  }

  return { encode, toSvg, _internal: { VERSIONS, dataCapacity, gfMul, rsDivisor, rsRemainder, formatBits, versionInfoBits, utf8Bytes } };
});
