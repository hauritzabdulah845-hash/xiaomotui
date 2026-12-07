/**
 * H5 v2.6 P2-4：悬浮球 —— 先在 Android 壳里真正跑通，再留文案
 *
 * 本 PR 的 H5/壳侧改动（可测部分）：
 * 1. app-shell.js 新增 supportsFloatingBall()：仅 Android 原生壳（window.ZhixunShell +
 *    postMessage）返回 true；iOS 壳 / PWA / 普通浏览器一律 false。toggleFloating 先过此门。
 * 2. h5.js 新增 floatingBallAvailable()：优先用 supportsFloatingBall()，否则回落到
 *    ENV.android 判断；首页 hero 文案“切后台可用悬浮球实时监控”只在可用时出现，
 *    设置页“悬浮控场球”入口只在可用时渲染（旧逻辑用 inShell，iOS 也会露出打不开的入口）。
 * 3. MainActivity.kt：悬浮窗权限授权回来后自动补开悬浮球（onActivityResult 处理
 *    REQ_OVERLAY，之前授权完回来球也没出现，用户须再点一次）。
 *
 * 未验证（见 PR 描述，需真机）：Android 壳内实际跑通——回到播控页 / 一键暂停 /
 * 实时监控；本机无 Android SDK、无真机，不宣称已验证。
 *
 * 运行：node --test tests/floating-ball-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const h5 = fs.readFileSync(path.join(ROOT, 'public/js/h5.js'), 'utf8');
const shell = fs.readFileSync(path.join(ROOT, 'public/js/app-shell.js'), 'utf8');
const mainActivity = fs.readFileSync(
  path.join(ROOT, 'mobile/android/app/src/main/java/com/zhixun/livecloud/MainActivity.kt'), 'utf8');
const bridge = fs.readFileSync(
  path.join(ROOT, 'mobile/android/app/src/main/java/com/zhixun/livecloud/ShellBridge.kt'), 'utf8');
const floatService = fs.readFileSync(
  path.join(ROOT, 'mobile/android/app/src/main/java/com/zhixun/livecloud/FloatingControlService.kt'), 'utf8');

/* -------------------- 1. app-shell.js：能力判定 -------------------- */

test('P2-4 app-shell：supportsFloatingBall 只认 Android 原生壳，toggleFloating 先过此门', () => {
  assert.ok(shell.includes('function supportsFloatingBall()'), '应定义 supportsFloatingBall');
  assert.ok(shell.includes('ENV.android'), '判定应以 ENV.android 为准');
  assert.ok(shell.includes("typeof global.ZhixunShell.postMessage === 'function'"), '判定应要求 ZhixunShell.postMessage 可用');
  const toggle = shell.slice(shell.indexOf('function toggleFloating'));
  assert.ok(toggle.startsWith('function toggleFloating(on, text) {\n    if (!supportsFloatingBall()) return false;'),
    'toggleFloating 应先过 supportsFloatingBall 门，不可用时返回 false');
  assert.ok(shell.includes('supportsFloatingBall,'), 'api 应导出 supportsFloatingBall');
});

/* 在 vm 里加载 app-shell.js（只解析执行该壳适配层，不跑业务代码），验证三种环境 */
function loadShell({ userAgent, zhixunShell, webkit } = {}) {
  const messages = [];
  const sandbox = {
    console,
    navigator: { userAgent: userAgent || 'Mozilla/5.0 (Linux; Android 13)' },
    document: { addEventListener() {}, visibilityState: 'visible' },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    setTimeout, clearTimeout,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (zhixunShell) {
    sandbox.ZhixunShell = {
      postMessage: (s) => { messages.push(JSON.parse(s)); },
      getVersion: () => '1.0.0',
      getVersionCode: () => 1,
    };
  }
  if (webkit) sandbox.webkit = { messageHandlers: { zhixun: { postMessage: () => {} } } };
  vm.createContext(sandbox);
  vm.runInContext(shell, sandbox, { filename: 'app-shell.js' });
  return { api: sandbox.ZX_SHELL, messages };
}

test('P2-4 app-shell（vm）：Android 壳可用；iOS 壳 / 浏览器不可用', () => {
  const android = loadShell({ userAgent: 'Mozilla/5.0 ZhixunApp/1.0.0', zhixunShell: true });
  assert.equal(android.api.ENV.inShell, true);
  assert.equal(android.api.supportsFloatingBall(), true, 'Android 壳应支持悬浮球');
  assert.equal(android.api.toggleFloating(true, '直播中'), true);
  assert.equal(android.messages[0].type, 'floatingBall');

  const ios = loadShell({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)', webkit: true });
  assert.equal(ios.api.ENV.inShell, true, 'iOS 仍算在壳里');
  assert.equal(ios.api.supportsFloatingBall(), false, 'iOS 没有 FloatingControlService，不应谎称支持');
  assert.equal(ios.api.toggleFloating(true, '直播中'), false);

  const browser = loadShell({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' });
  assert.equal(browser.api.ENV.inShell, false);
  assert.equal(browser.api.supportsFloatingBall(), false, '普通浏览器不应支持');
  assert.equal(browser.api.toggleFloating(true, '直播中'), false);
});

/* -------------------- 2. h5.js：入口判断与文案 -------------------- */

test('P2-4 H5：floatingBallAvailable 优先用 supportsFloatingBall，回落 ENV.android', () => {
  assert.ok(h5.includes('function floatingBallAvailable()'), '应定义 floatingBallAvailable');
  assert.ok(h5.includes("typeof window.ZX_SHELL.supportsFloatingBall === 'function'"), '应优先用壳的能力判定');
  assert.ok(h5.includes('window.ZX_SHELL.ENV.android'), '回落判定应用 ENV.android（不是 inShell）');
});

test('P2-4 H5：首页 hero 悬浮球文案只在可用时出现，浏览器不承诺', () => {
  assert.ok(
    h5.includes("floatingBallAvailable() ? '<br>切后台可用悬浮球实时监控' : ''"),
    'hero 文案应以 floatingBallAvailable() 为条件'
  );
  const heroLine = h5.split('\n').find((l) => l.includes('slim-hero-sub'));
  assert.ok(heroLine && heroLine.includes('floatingBallAvailable()'), 'hero 行应含条件判断');
});

test('P2-4 H5：设置页悬浮球入口只在 Android 壳内渲染；不可用时 toast 不谎称已请求', () => {
  assert.ok(h5.includes('${floatingBallAvailable() ? `<button class="m-btn sm" id="mineFloatBtn">悬浮控场球</button>` : \'\'}'),
    '入口渲染条件应为 floatingBallAvailable()');
  assert.ok(!h5.includes("${inShell ? `<button class=\"m-btn sm\" id=\"mineFloatBtn\">"),
    '旧 inShell 入口条件应删除（iOS 也会露出打不开的入口）');
  assert.ok(h5.includes('悬浮球需 Android 壳环境，当前环境不支持'), '不可用时应明确说当前环境不支持');
});

test('P2-4 H5：悬浮球动作回传链路仍在（暂停/下一句/叮咚）', () => {
  assert.ok(h5.includes("action === 'toggle'"), '悬浮球 ⏸/▶ 应接暂停/恢复');
  assert.ok(h5.includes("action === 'next'"), '悬浮球下一句应接待续');
  assert.ok(h5.includes("action === 'ding'"), '悬浮球叮咚应接提示音');
});

/* -------------------- 3. Android 壳：链路与授权回补 -------------------- */

test('P2-4 壳：ShellBridge floatingBall → MainActivity.setFloatingBall → FloatingControlService', () => {
  assert.ok(bridge.includes('"floatingBall"'), 'ShellBridge 应处理 floatingBall 消息');
  assert.ok(bridge.includes('context.setFloatingBall(on, txt)'), '桥应调 MainActivity.setFloatingBall');
  assert.ok(mainActivity.includes('fun setFloatingBall(on: Boolean, text: String)'), 'MainActivity 应有 setFloatingBall');
  assert.ok(mainActivity.includes('FloatingControlService.ACTION_SHOW'), '应能启动悬浮服务');
  assert.ok(floatService.includes('ACTION_SHOW') && floatService.includes('ACTION_HIDE'), '悬浮服务应有显示/隐藏');
  assert.ok(floatService.includes('"toggle"') && floatService.includes('"next"') && floatService.includes('"ding"'),
    '悬浮球应有暂停/下一句/叮咚三个动作');
});

test('P2-4 壳：悬浮窗权限授权回来后自动补开悬浮球（之前授权完球也没出现）', () => {
  assert.ok(mainActivity.includes('override fun onActivityResult'), '应处理授权返回');
  assert.ok(mainActivity.includes('REQ_OVERLAY'), '应处理 REQ_OVERLAY 返回');
  assert.ok(mainActivity.includes('pendingFloatText'), '应暂存授权前用户点的悬浮球文案');
  assert.ok(mainActivity.includes('Settings.canDrawOverlays(this)'), '授权回来后应复查悬浮窗权限');
  const ret = mainActivity.slice(mainActivity.indexOf('override fun onActivityResult'));
  assert.ok(ret.includes('FloatingControlService.ACTION_SHOW'), '授权通过后应自动启动悬浮球');
});
