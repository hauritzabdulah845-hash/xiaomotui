/**
 * H5 AI 直播页对比度回归测试（2026-12-07，方案 B：浅色下锁死深色卡片）
 * 背景：审计发现直播中控按深色写死（深色半透明盒 + 白字/浅薄荷字），
 * 浅色覆盖块漏了 .stage-monitor 等，浅色下多数只有 1.0–2.0:1。
 * 修复：监视器本体、弹幕流、播报模式卡、话术段落卡在两主题下都保持
 * 深底浅字；亮渐变白字按钮加深。本文件用 WCAG 对比度公式验算锁定后的
 * 前景/背景组合，并断言浅色下漏网的浅字不再出现在浅底上。
 * 运行：node --test tests/h5-live-contrast.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const CSS = fs.readFileSync(path.join(ROOT, 'public/css/h5.css'), 'utf8');
const H5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');

/* ---------------- WCAG 对比度工具 ---------------- */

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
/** 半透明 rgba(r,g,b,a) 叠在实色底上的等效颜色（返回 hex） */
function composite(rgba, bgHex) {
  const m = rgba.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
  const a = m[4] === undefined ? 1 : Number(m[4]);
  const [br, bg, bb] = hexToRgb(bgHex);
  const mix = (fg, b) => Math.round(a * fg + (1 - a) * b);
  const toHex = (n) => n.toString(16).padStart(2, '0');
  return '#' + toHex(mix(Number(m[1]), br)) + toHex(mix(Number(m[2]), bg)) + toHex(mix(Number(m[3]), bb));
}
function assertContrast(fg, bg, label) {
  const r = ratio(fg, bg);
  assert.ok(r >= 4.5, `${label}：${fg} 在 ${bg} 上只有 ${r.toFixed(2)}:1，低于 4.5:1`);
  return r;
}

/* ---------------- 静态：锁死深色卡片的规则存在 ---------------- */

test('锁死深色卡片：.stage-monitor 本体与 .is-live 变体用实色深底', () => {
  const block = CSS.slice(CSS.indexOf('直播中控锁死深色卡片'));
  assert.ok(block.length > 0, '应有锁死深色卡片的注释块');
  assert.match(block, /\.stage-monitor \{\s*\n?\s*background:\s*\n?\s*radial-gradient\([^;]*#0a1f1a;/, 'stage-monitor 应以 #0a1f1a 实色收底');
  assert.match(block, /\.stage-monitor\.is-live \{\s*\n?\s*background:\s*\n?\s*radial-gradient\([^;]*#0a1f1a;/, 'is-live 变体也应以 #0a1f1a 实色收底');
  // 锁死块必须在浅色覆盖块之后，靠后出现顺序取胜
  assert.ok(CSS.indexOf('直播中控锁死深色卡片') > CSS.indexOf('Light Theme'), '锁死块必须在浅色覆盖块之后');
});

test('锁死深色卡片：监视器内主题变量字锁死深色值', () => {
  const block = CSS.slice(CSS.indexOf('直播中控锁死深色卡片'));
  assert.match(block, /\.stage-monitor \.voice-chip \{ color: #a9dccb; \}/);
  assert.match(block, /\.stage-monitor \.prompter-meta,\s*\n\.stage-monitor \.prompter-text\.idle \{ color: #84bfa9; \}/);
  assert.match(block, /html\[data-theme="light"\] \.stage-monitor \.pill:not\(\.live\):not\(\.warn\):not\(\.muted\):not\(\.ok\):not\(\.danger\)/);
});

test('锁死深色卡片：弹幕流与播报模式卡实色深底', () => {
  const block = CSS.slice(CSS.indexOf('直播中控锁死深色卡片'));
  assert.match(block, /\.feed-item \{\s*\n?\s*background: #0a1f1a;/);
  assert.match(block, /\.feed-item \{[^}]*color: #a9dccb;/);
  assert.match(block, /\.feed-item\.reply \{\s*\n?\s*background: #0a1f1a;/);
  assert.match(block, /\.feed-item\.bullet \{\s*\n?\s*background: #0a1f1a;/);
  // 浅色块里 .feed-item.reply b 的 #059669 覆盖必须被压过（同等特异度、后出现）
  assert.match(block, /html\[data-theme="light"\] \.feed-item\.reply b \{ color: #6ee7b7; \}/);
  assert.match(block, /\.mode-option \{\s*\n?\s*background: #0a1f1a;/);
  assert.match(block, /\.mode-option span \{ color: #84bfa9; \}/);
  assert.match(block, /\.mode-option b \{ color: #fff; \}/);
});

test('h5.js：监视器内行内浅色字已锁死深色值，浅字不再直接落在浅底上', () => {
  // 余 Xh / 主播 / 避让文案 / 底乐标签：行内 var(--ink-2/3) 改为深色值
  assert.match(H5, /color:#a9dccb">余 \$\{balHours\}h/);
  assert.match(H5, /color:#84bfa9"> · 主播/);
  assert.match(H5, /color:\$\{LIVE_WS\.duckDucked \? '#fda4af' : '#a9dccb'\}/);
  assert.match(H5, /id="h5DuckDb" style="[^"]*color:#84bfa9/);
  assert.match(H5, /font-size:14px;color:#a9dccb;line-height:1\.6;margin-top:6px">开启真人避让/);
  assert.match(H5, /color:#a9dccb">\$\{IC\.music\} 氛围底乐/);
  // 弹幕时间戳与话术段落正文
  assert.match(H5, /color:#84bfa9;font-size:12px;margin-right:4px">\$\{esc\(f\.ts\)\}/);
  assert.match(H5, /font-size:12\.5px;color:#a9dccb;margin-top:2px">\$\{esc\(cut\(seg\.text, 66\)\)\}/);
});

test('h5.js：监视器外两张卡锁死深底，关播结算按钮有深底', () => {
  // 待确认半自动回复行：深底 + 浅字（建议回复 #6ee7b7 才能读）
  assert.match(H5, /background:#0a1f1a;color:#eafff6;margin-bottom:6px;font-size:12px/);
  // 话术段落卡：深底（标题 #fff 才能读）
  assert.match(H5, /border-radius:10px;background:#0a1f1a;border:1px solid var\(--line\);margin-bottom:6px;display:flex/);
  // 关播结算：浅粉字配深底（原来 .m-btn 在浅色下是浅底 #f1f4fa）
  assert.match(H5, /background:#0e2a23;color:#fda4af" id="btnStopLive">关播结算/);
});

test('h5.js：切品行与等待横幅的浅字仍在监视器内（靠监视器深底才可读）', () => {
  const monitorStart = H5.indexOf('<div class="stage-monitor');
  const cutIdx = H5.indexOf('color:#ccfbf1');
  const transportIdx = H5.indexOf('transport-grid');
  assert.ok(monitorStart > 0 && cutIdx > monitorStart && cutIdx < transportIdx, '切品行 #ccfbf1 应在 .stage-monitor 内');
  assert.match(H5, /class="wait-align-banner"/);
  assert.match(CSS, /\.wait-align-banner \{[^}]*color: #fde68a;/);
});

test('亮渐变白字按钮加深：主渐变 / 开播渐变 / 分段器选中态', () => {
  // 浅色主渐变 #4b78f8→#5b87ff（白字 3.30–3.93:1）改为 #3b5fd9→#2f54c8
  assert.match(CSS, /--grad-brand: linear-gradient\(135deg, #3b5fd9 0%, #2f54c8 100%\);/);
  assert.doesNotMatch(CSS, /--grad-brand: linear-gradient\(135deg, #4b78f8 0%, #5b87ff 100%\);/);
  // 开播粉渐变两主题都只有 3.53:1，改为深红
  assert.match(CSS, /--grad-live: linear-gradient\(135deg, #dc2626 0%, #be123c 100%\);/);
  // 分段器选中态浅色 #4f7cff（3.71:1）改为 #2f5fe0
  assert.match(CSS, /html\[data-theme="light"\] \.seg-btn\.active \{\s*\n?\s*background: #2f5fe0;/);
});

test('不动项：贴链接入口的浅色覆盖与价格口径未动', () => {
  assert.match(CSS, /pasteLinkEntry|#pasteLinkEntry/);
  assert.match(CSS, /html\[data-theme="light"\] #pasteLinkEntry/);
  assert.doesNotMatch(H5, /LIVE_SEAT_PRICE = 50|VOICE_SLOT_PRICE = 500/);
});

/* ---------------- 验算：锁定后的对比度（前 5 项最差 + 其余关键对） ---------------- */

test('验算：最差 5 项修复后均 ≥ 4.5:1', () => {
  const results = {
    // #8 切品行：#ccfbf1 在薄荷 0.12 叠深底监视器上（原 1.01:1）
    '切品行 #ccfbf1': assertContrast('#ccfbf1', composite('rgba(20, 184, 166, 0.12)', '#0a1f1a'), '切品行'),
    // #6/#13 播报模式标题与话术段落标题：#fff 在深底卡上（原 1.08:1）
    '模式/段落标题 #fff': assertContrast('#fff', '#0a1f1a', '模式/段落标题'),
    // #9 等待横幅：#fde68a 在琥珀 0.14 叠深底监视器上（原 1.12:1）
    '等待横幅 #fde68a': assertContrast('#fde68a', composite('rgba(245, 158, 11, 0.14)', '#0a1f1a'), '等待横幅'),
    // #1/#2 提词器元信息与空闲文案：#84bfa9 在深底提词器上（原 1.22:1）
    '提词器元信息 #84bfa9': assertContrast('#84bfa9', '#0a1f1a', '提词器元信息'),
    // #10 关播结算：#fda4af 在 #0e2a23 深底按钮上（原 1.72:1）
    '关播结算 #fda4af': assertContrast('#fda4af', '#0e2a23', '关播结算'),
  };
  for (const [k, v] of Object.entries(results)) assert.ok(v >= 4.5, k);
});

test('验算：其余锁定对（弹幕流 / 避让 / 待确认回复 / 胶囊）均 ≥ 4.5:1', () => {
  assertContrast('#a9dccb', '#0a1f1a', '音色行/弹幕正文/段落正文');
  assertContrast('#6ee7b7', '#0a1f1a', '弹幕标签/待确认建议回复');
  assertContrast('#eafff6', '#0a1f1a', '待确认回复昵称行');
  assertContrast('#5eead4', composite('rgba(20, 184, 166, 0.16)', '#0a1f1a'), '监视器/模式卡普通胶囊');
  assertContrast('#fff', '#3b5fd9', '主按钮白字/加深主渐变起点');
  assertContrast('#fff', '#2f54c8', '主按钮白字/加深主渐变终点');
  assertContrast('#fff', '#dc2626', '立即开播白字/加深粉渐变起点');
  assertContrast('#fff', '#be123c', '立即开播白字/加深粉渐变终点');
  assertContrast('#fff', '#2f5fe0', '分段器选中态白字');
});

test('回归 guard：修复前的浅底组合确实不达标（证明测试能抓到问题）', () => {
  assert.ok(ratio('#ccfbf1', '#e2f6f4') < 4.5, '修复前切品行 1.01:1 应被判定不达标');
  assert.ok(ratio('#fff', '#f3f6fb') < 4.5, '修复前模式标题 1.08:1 应被判定不达标');
  assert.ok(ratio('#fde68a', '#fdf1dc') < 4.5, '修复前等待横幅 1.12:1 应被判定不达标');
  assert.ok(ratio('#fda4af', '#f1f4fa') < 4.5, '修复前关播结算 1.72:1 应被判定不达标');
});
