/**
 * H5 提示气泡与开播按钮浅色回归测试（2026-12-08）
 * 背景：PR #21（方案 A）合进 main 后，用户在真机截图里发现两处仍不协调：
 *  1) 提示气泡 .app-toast 仍是深蓝底白字，深色圆角气泡嵌在浅色页里像一块补丁
 *     —— PR #21 的浅色覆盖漏了它，全仓无任何浅色覆盖。
 *  2) “立即开播”按钮浅得几乎看不清：浅色下通用规则
 *     `html[data-theme="light"] .m-btn`（优先级 (0,2,1)）的 background:
 *     var(--bg-2) 压过了 `.m-btn.live-btn`（优先级 (0,2,0)）的红渐变，
 *     而 3046 行的浅色规则只补了 color: #fff，没补 background，
 *     结果是白字落在 #f1f4fa 浅灰底上，只有约 1.08:1。
 *     同一个坑也影响 .m-btn.ok-btn（绿渐变被吞，只剩白字）。
 * 本文件验算修复后的组合，并用回归 guard 证明旧组合确实不达标。
 * 运行：node --test tests/h5-toast-light.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'public/css/h5.css'), 'utf8');

/* ---------------- WCAG 对比度工具（与 h5-live-contrast.test.js 同款） ---------------- */

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}
function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(fg, bg) {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 >= l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}
function assertContrast(fg, bg, label) {
  const r = ratio(fg, bg);
  assert.ok(r >= 4.5, `${label}：${fg} 在 ${bg} 上只有 ${r.toFixed(2)}:1，低于 4.5:1`);
  return r;
}

/* ---------------- 静态：修复规则存在 ---------------- */

test('浅色：立即开播按钮恢复红渐变（优先级高于通用 .m-btn 浅色规则）', () => {
  // 通用浅色规则仍在（普通按钮用浅灰底是对的），但开播按钮要有自己的高优先级覆盖
  assert.match(CSS, /html\[data-theme="light"\] \.m-btn \{\s*\n?\s*background: var\(--bg-2\);/);
  const rule = /html\[data-theme="light"\] \.m-btn\.live-btn \{\s*\n?\s*background: var\(--grad-live\);\s*\n?\s*border-color: transparent;\s*\n?\s*color: #fff;/;
  assert.match(CSS, rule);
  // 覆盖规则必须在通用规则之后（同文件内后出现，且优先级 (0,3,1) > (0,2,1)）
  assert.ok(
    CSS.indexOf('html[data-theme="light"] .m-btn.live-btn {') > CSS.indexOf('html[data-theme="light"] .m-btn {'),
    '开播按钮浅色覆盖规则应在通用 .m-btn 浅色规则之后'
  );
});

test('浅色：ok-btn 同样恢复绿渐变（与深色一致，不再白字落浅灰底）', () => {
  assert.match(
    CSS,
    /html\[data-theme="light"\] \.m-btn\.ok-btn \{\s*\n?\s*background: linear-gradient\(135deg, var\(--ok\), #16a34a\);\s*\n?\s*border-color: transparent;\s*\n?\s*color: #fff;/
  );
});

test('浅色：Toast 气泡改走白底深字', () => {
  assert.match(
    CSS,
    /html\[data-theme="light"\] \.app-toast \{\s*\n?\s*background: #ffffff;\s*\n?\s*border-color: rgba\(15, 23, 42, 0\.14\);\s*\n?\s*color: #0f172a;/
  );
});

test('深色主题不动：Toast 仍是深蓝底白字，开播按钮仍是红渐变', () => {
  assert.match(CSS, /\.app-toast \{\s*\n?\s*position: absolute;\s*\n?\s*left: 50%;\s*\n?\s*top: 58px;[\s\S]*?background: rgba\(22, 29, 51, 0\.95\);[\s\S]*?color: #fff;/);
  assert.match(CSS, /\.m-btn\.live-btn \{\s*\n?\s*background: var\(--grad-live\);/);
});

/* ---------------- 验算：修复后对比度 ---------------- */

test('验算：立即开播白字在红渐变两端均 ≥ 4.5:1（浅色）', () => {
  assertContrast('#fff', '#dc2626', '立即开播白字/红渐变起点');
  assertContrast('#fff', '#be123c', '立即开播白字/红渐变终点');
});

test('验算：Toast 深字在白底上 ≥ 4.5:1（浅色）', () => {
  assertContrast('#0f172a', '#ffffff', 'Toast 文字/白底');
});

/* ---------------- 回归 guard：旧组合确实不达标 ---------------- */

test('回归 guard：白字在浅灰底 #f1f4fa 上只有约 1.08:1（旧 bug 的组合）', () => {
  const r = ratio('#fff', '#f1f4fa');
  assert.ok(r < 4.5, `白字在 #f1f4fa 上应不达标，实际 ${r.toFixed(2)}:1`);
});
