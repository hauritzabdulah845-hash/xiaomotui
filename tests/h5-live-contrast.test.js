/**
 * H5 AI 直播页对比度回归测试（2026-12-08，方案 A：完整浅色覆盖）
 * 背景：审计发现直播中控按深色写死（深色半透明盒 + 白字/浅薄荷字），
 * 浅色覆盖块漏了 .stage-monitor 等，浅色下多数只有 1.0–2.0:1。
 * 方案 B（PR #11）曾把中控锁死深色卡片，虽然可读，但深绿块嵌在浅色
 * 页里不协调；本方案改走完整浅色覆盖：浅色卡片 + 深色文字。
 * 行内浅色字全部改走主题变量（--cut-ink / --danger-ink / --ok-ink，
 * 深色值不变、浅色值加深），深色主题渲染不变。
 * 本文件用 WCAG 对比度公式验算浅色与深色下的前景/背景组合。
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

/* ---------------- 静态：方案 B 的锁死块已删除，方案 A 浅色覆盖存在 ---------------- */

test('方案 B 已移除：不再有锁死深色卡片的规则', () => {
  assert.doesNotMatch(CSS, /直播中控锁死深色卡片/);
  assert.doesNotMatch(CSS, /\.stage-monitor \{\s*\n?\s*background:\s*\n?\s*radial-gradient\([^;]*#0a1f1a;/);
  assert.doesNotMatch(CSS, /\.feed-item \{\s*\n?\s*background: #0a1f1a;/);
  assert.doesNotMatch(CSS, /\.mode-option \{\s*\n?\s*background: #0a1f1a;/);
  assert.doesNotMatch(CSS, /\.stage-monitor \.voice-chip \{ color: #a9dccb; \}/);
});

test('方案 A：直播中控浅色覆盖块存在，且在浅色块之后', () => {
  const block = CSS.slice(CSS.indexOf('直播中控浅色覆盖（方案 A'));
  assert.ok(block.length > 0, '应有方案 A 浅色覆盖注释块');
  assert.ok(CSS.indexOf('直播中控浅色覆盖（方案 A') > CSS.indexOf('Light Theme'), '方案 A 块应在浅色覆盖块之后');
  assert.match(block, /html\[data-theme="light"\] \.wave-row \{ background: #ffffff; \}/);
  assert.match(block, /html\[data-theme="light"\] \.prompter-box \{ background: #ffffff; \}/);
  assert.match(block, /html\[data-theme="light"\] \.prompter-meta,\s*\nhtml\[data-theme="light"\] \.prompter-text\.idle \{ color: #475569; \}/);
  assert.match(block, /html\[data-theme="light"\] \.prompter-text \{ color: var\(--ink\); \}/);
  assert.match(block, /html\[data-theme="light"\] \.eq-bars\.speaking i \{ background: #0f766e; \}/);
  assert.match(block, /html\[data-theme="light"\] \.wait-align-banner \{[^}]*color: #92400e;[^}]*background: #fef3c7;/);
  assert.match(block, /html\[data-theme="light"\] \.feed-item \{ background: #f1f4fa; color: #334155; \}/);
  assert.match(block, /html\[data-theme="light"\] \.feed-item b \{ color: #047857; \}/);
  assert.match(block, /html\[data-theme="light"\] \.mode-option b \{ color: var\(--ink\); \}/);
  assert.match(block, /html\[data-theme="light"\] \.mode-option span \{ color: #475569; \}/);
  assert.match(block, /html\[data-theme="light"\] \.mode-option\.selected \{[^}]*background: rgba\(79, 124, 255, 0\.12\);/);
});

test('主题变量：--cut-ink / --danger-ink / --ok-ink 两主题值都存在', () => {
  assert.match(CSS, /--cut-ink: #ccfbf1;/);
  assert.match(CSS, /--danger-ink: #fda4af;/);
  assert.match(CSS, /--ok-ink: #6ee7b7;/);
  assert.match(CSS, /--cut-ink: #065f46;/);
  assert.match(CSS, /--danger-ink: #b91c1c;/);
  assert.match(CSS, /--ok-ink: #047857;/);
});

test('h5.js：监视器内行内浅色字已改走主题变量', () => {
  assert.match(H5, /color:var\(--ink-2\)">余 \$\{balHours\}h/);
  assert.match(H5, /<b style="color:var\(--ink\)">\$\{esc\(anchorVoice/);
  assert.match(H5, /color:var\(--ink-3\)"> · 主播/);
  assert.match(H5, /color:var\(--cut-ink\);overflow:hidden/);
  assert.match(H5, /class="m-btn danger" id="btnStopLive">关播结算/);
  assert.match(H5, /color:\$\{LIVE_WS\.duckDucked \? 'var\(--danger-ink\)' : 'var\(--ink-2\)'\}/);
  assert.match(H5, /id="h5DuckDb" style="[^"]*color:var\(--ink-2\)/);
  assert.match(H5, /font-size:14px;color:var\(--ink-2\);line-height:1\.6;margin-top:6px">开启真人避让/);
  assert.match(H5, /color:var\(--ink-2\)">\$\{IC\.music\} 氛围底乐/);
  assert.match(H5, /color:var\(--ink-2\);font-size:12px;margin-right:4px">\$\{esc\(f\.ts\)\}/);
  assert.match(H5, /font-size:12\.5px;color:var\(--ink-2\);margin-top:2px">\$\{esc\(cut\(seg\.text, 66\)\)\}/);
  assert.match(H5, /background:var\(--bg-2\);color:var\(--ink\);margin-bottom:6px;font-size:12px/);
  assert.match(H5, /color:var\(--ok-ink\);margin:4px 0/);
  assert.match(H5, /border-radius:10px;background:var\(--bg-2\);border:1px solid var\(--line\);margin-bottom:6px;display:flex/);
  assert.match(H5, /font-size:12px;font-weight:600;color:var\(--ink\)/);
  assert.match(H5, /bd\.style\.color = st\.ducked \? 'var\(--danger-ink\)' : 'var\(--ink-2\)';/);
  // 监视器内不再有硬编码的浅色字
  const monitorStart = H5.indexOf('<div class="stage-monitor');
  const monitorEnd = H5.indexOf('<!-- 实时弹幕互动与播报流水面板 -->');
  const monitorHtml = H5.slice(monitorStart, monitorEnd);
  assert.doesNotMatch(monitorHtml, /#ccfbf1|#fda4af|#6ee7b7|#a9dccb|#84bfa9|#0a1f1a/);
});

test('浅色其余项：胶囊 / 链接 / 占位 / 音色库播放键已加深', () => {
  assert.match(CSS, /html\[data-theme="light"\] \.pill \{\s*\n?\s*background: rgba\(79, 124, 255, 0\.10\);\s*\n?\s*color: #1d4ed8;/);
  assert.match(CSS, /html\[data-theme="light"\] \.pill\.ok \{\s*\n?\s*background: #e6f7ef;\s*\n?\s*color: #047857;/);
  assert.match(CSS, /html\[data-theme="light"\] \.pill\.live \{\s*\n?\s*background: #fee2e2;\s*\n?\s*color: #b91c1c;/);
  assert.match(CSS, /html\[data-theme="light"\] \.pill\.muted \{\s*\n?\s*background: #eef2f7;\s*\n?\s*color: #475569;/);
  assert.match(CSS, /html\[data-theme="light"\] \.pill\.danger \{\s*\n?\s*background: #fee2e2;\s*\n?\s*color: #b91c1c;/);
  assert.match(CSS, /html\[data-theme="light"\] \.m-btn\.danger \{\s*\n?\s*background: rgba\(239, 68, 68, 0\.08\);\s*\n?\s*border-color: rgba\(239, 68, 68, 0\.22\);\s*\n?\s*color: #b91c1c;/);
  assert.match(CSS, /html\[data-theme="light"\] \.tab-btn\.active \{\s*\n?\s*color: #1d4ed8;/);
  assert.match(CSS, /html\[data-theme="light"\] \.card-more \{ color: #1d4ed8; \}/);
  assert.match(CSS, /html\[data-theme="light"\] \.form-input::placeholder,\s*\nhtml\[data-theme="light"\] \.form-textarea::placeholder \{\s*\n?\s*color: #475569;/);
  assert.match(CSS, /html\[data-theme="light"\] \.barrage-bar input::placeholder \{\s*\n?\s*color: #475569;/);
  assert.match(CSS, /html\[data-theme="light"\] \.feed-item\.reply b \{ color: #047857; \}/);
  assert.match(CSS, /html\[data-theme="light"\] \.vc-lib-play \{ color: #1d4ed8; \}/);
  assert.match(CSS, /html\[data-theme="light"\] \.vc-lib-row\.selected \.vc-lib-play \{\s*\n?\s*background: #2f5fe0;/);
  assert.match(CSS, /\.m-btn:disabled \{\s*\n?\s*opacity: 0\.65;/);
});

test('首页蓝卡加深：渐变 / 副文案 / CTA / 直播标签', () => {
  assert.match(CSS, /background: linear-gradient\(135deg, #3b5fd9 0%, #2f54c8 100%\);\s*\n?\s*border: none;\s*\n?\s*box-shadow: 0 12px 28px rgba\(79, 124, 255, 0\.28\);/);
  assert.match(CSS, /\.slim-hero-sub \{\s*\n?\s*font-size: 12\.5px;\s*\n?\s*color: #ffffff;\s*\n?\s*text-shadow: 0 1px 2px rgba\(15, 23, 42, 0\.35\);/);
  assert.match(CSS, /\.slim-hero-cta \{[^}]*color: #1d4ed8;/);
  assert.match(CSS, /background: #dc2626;\s*\n?\s*padding: 2px 9px;/);
});

test('亮渐变白字按钮加深保留（方案 B 的按钮部分不动）', () => {
  assert.match(CSS, /--grad-brand: linear-gradient\(135deg, #3b5fd9 0%, #2f54c8 100%\);/);
  assert.doesNotMatch(CSS, /--grad-brand: linear-gradient\(135deg, #4b78f8 0%, #5b87ff 100%\);/);
  assert.match(CSS, /--grad-live: linear-gradient\(135deg, #dc2626 0%, #be123c 100%\);/);
  assert.match(CSS, /html\[data-theme="light"\] \.seg-btn\.active \{\s*\n?\s*background: #2f5fe0;/);
});

test('不动项：贴链接入口的浅色覆盖与价格口径未动', () => {
  assert.match(CSS, /pasteLinkEntry|#pasteLinkEntry/);
  assert.match(CSS, /html\[data-theme="light"\] #pasteLinkEntry/);
  assert.doesNotMatch(H5, /LIVE_SEAT_PRICE = 50|VOICE_SLOT_PRICE = 500/);
});

/* ---------------- 验算：方案 A 浅色下对比度（审计表 23 项） ---------------- */

test('验算：最差 5 项修复后均 ≥ 4.5:1（浅色）', () => {
  const results = {
    // #8 切品行：#065f46 在薄荷 0.12 叠白底监视器上（原 1.01:1）
    '切品行 #065f46': assertContrast('#065f46', composite('rgba(20, 184, 166, 0.12)', '#ffffff'), '切品行'),
    // #6/#13 播报模式标题与话术段落标题：#0f172a 在浅底卡上（原 1.08:1）
    '模式/段落标题 #0f172a': assertContrast('#0f172a', '#f3f6fb', '模式/段落标题'),
    // #9 等待横幅：#92400e 在 #fef3c7 上（原 1.12:1）
    '等待横幅 #92400e': assertContrast('#92400e', '#fef3c7', '等待横幅'),
    // #1/#2 提词器元信息与空闲文案：#475569 在白底提词器上（原 1.22:1）
    '提词器元信息 #475569': assertContrast('#475569', '#ffffff', '提词器元信息'),
    // #10 关播结算：#b91c1c 在 danger 浅红底上（原 1.72:1）
    '关播结算 #b91c1c': assertContrast('#b91c1c', composite('rgba(239, 68, 68, 0.08)', '#ffffff'), '关播结算'),
  };
  for (const [k, v] of Object.entries(results)) assert.ok(v >= 4.5, k);
});

test('验算：监视器其余对（音色 / 弹幕 / 避让 / 待确认 / 段落）均 ≥ 4.5:1（浅色）', () => {
  assertContrast('#0f172a', '#ffffff', '音色名/提词器正文');
  assertContrast('#64748b', '#ffffff', '主播后缀（白底提词器/音色行）');
  assertContrast('#475569', '#ffffff', '余 Xh / 避让说明 / 底乐标签');
  assertContrast('#334155', '#f1f4fa', '弹幕正文');
  assertContrast('#047857', '#f1f4fa', '弹幕标签');
  assertContrast('#047857', composite('rgba(16, 185, 129, 0.08)', '#ffffff'), '弹幕 reply 标签');
  assertContrast('#475569', '#f1f4fa', '弹幕时间戳 / dB 行');
  assertContrast('#475569', '#f3f6fb', '播报模式说明');
  assertContrast('#0f172a', composite('rgba(79, 124, 255, 0.12)', '#f3f6fb'), '播报模式选中态标题');
  assertContrast('#b91c1c', '#f1f4fa', '避让触发态');
  assertContrast('#047857', '#f1f4fa', '待确认建议回复');
  assertContrast('#0f172a', '#f1f4fa', '待确认昵称行 / 段落标题');
  assertContrast('#475569', '#f1f4fa', '段落正文');
  assertContrast('#3f6b5c', '#ffffff', '声波未发声柱');
  assertContrast('#0f766e', '#ffffff', '声波发声柱');
});

test('验算：浅色其余对（胶囊 / 按钮 / 链接 / 占位 / 首页蓝卡）均 ≥ 4.5:1', () => {
  assertContrast('#1d4ed8', composite('rgba(79, 124, 255, 0.10)', '#ffffff'), '普通胶囊 / Tab 选中态 / 音色库未选中播放键');
  assertContrast('#b91c1c', '#fee2e2', 'pill.live / pill.danger');
  assertContrast('#475569', '#eef2f7', 'pill.muted');
  assertContrast('#047857', '#e6f7ef', 'pill.ok');
  assertContrast('#b45309', '#fef3c7', 'pill.warn');
  assertContrast('#1d4ed8', '#ffffff', 'card-more / slim-hero CTA');
  assertContrast('#475569', '#f1f4fa', '占位文字');
  assertContrast('#fff', '#3b5fd9', '主按钮白字/加深主渐变起点');
  assertContrast('#fff', '#2f54c8', '主按钮白字/加深主渐变终点');
  assertContrast('#fff', '#dc2626', '立即开播白字/加深粉渐变起点');
  assertContrast('#fff', '#be123c', '立即开播白字/加深粉渐变终点');
  assertContrast('#fff', '#2f5fe0', '分段器选中态白字 / 音色库选中播放键');
  assertContrast('#fff', '#3b5fd9', '首页蓝卡副文案/渐变起点');
  assertContrast('#fff', '#2f54c8', '首页蓝卡副文案/渐变终点');
  assertContrast('#fff', '#dc2626', '首页“直播中”标签');
});

/* ---------------- 验算：深色主题不变 ---------------- */

test('验算：深色主题监视器仍达标（基值未动）', () => {
  assert.match(CSS, /\.stage-monitor \{\s*\n?\s*background:\s*\n?\s*radial-gradient\([^;]*var\(--bg-1\);/);
  assert.match(CSS, /\.feed-item b \{\s*\n?\s*color: #6ee7b7;/);
  assert.match(CSS, /\.mode-option b \{\s*\n?\s*display: block;\s*\n?\s*font-size: 12\.5px;\s*\n?\s*color: #fff;/);
  assert.match(CSS, /\.wait-align-banner \{[^}]*color: #fde68a;/);
  assertContrast('#fff', '#0a1f1a', '深色模式/段落标题');
  assertContrast('#a9dccb', '#0a1f1a', '深色音色行/弹幕正文');
  assertContrast('#84bfa9', '#0a1f1a', '深色提词器元信息');
  assertContrast('#ccfbf1', composite('rgba(20, 184, 166, 0.12)', '#0a1f1a'), '深色切品行');
  assertContrast('#fde68a', composite('rgba(245, 158, 11, 0.14)', '#0a1f1a'), '深色等待横幅');
  assertContrast('#fda4af', '#0e2a23', '深色关播结算（danger 基值）');
});

test('回归 guard：修复前的浅底组合确实不达标（证明测试能抓到问题）', () => {
  assert.ok(ratio('#ccfbf1', '#e2f6f4') < 4.5, '修复前切品行 1.01:1 应被判定不达标');
  assert.ok(ratio('#fff', '#f3f6fb') < 4.5, '修复前模式标题 1.08:1 应被判定不达标');
  assert.ok(ratio('#fde68a', '#fdf1dc') < 4.5, '修复前等待横幅 1.12:1 应被判定不达标');
  assert.ok(ratio('#fda4af', '#f1f4fa') < 4.5, '修复前关播结算 1.72:1 应被判定不达标');
  assert.ok(ratio('#64748b', '#5d6765') < 4.5, '修复前提词器元信息 1.22:1 应被判定不达标');
  assert.ok(ratio('#6ee7b7', '#7e8584') < 4.5, '修复前弹幕标签 2.45:1 应被判定不达标');
});
