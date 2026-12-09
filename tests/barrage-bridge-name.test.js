/**
 * 抖音弹幕壳内采集桥名一致性（防回归）：
 * barrage-hook.js 在直播间页面里回调 window.<桥名>.onFrame/onStatus，
 * 桥名必须与 DeviceBarrageCollector.kt 里 addJavascriptInterface 注册的名字
 * 完全一致，否则帧和状态回不到壳里，商家看到的一直是等待/0 条
 * （2026-12-08 main 7dba8f9 曾 hook 用 __ZX_BARRAGE__、Kotlin 注册 ZX_BARRAGE）。
 *
 * 运行：node --test tests/barrage-bridge-name.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const hook = read('mobile/android/app/src/main/assets/barrage-hook.js');
const collector = read('mobile/android/app/src/main/java/com/zhixun/livecloud/DeviceBarrageCollector.kt');

function kotlinBridgeName() {
  // FrameBridge 的注册：val b = FrameBridge(); w.addJavascriptInterface(b, "<名字>")
  const m = collector.match(/addJavascriptInterface\(\s*b\s*,\s*"([^"]+)"\s*\)/);
  assert.ok(m, 'DeviceBarrageCollector.kt 应注册 FrameBridge 桥');
  return m[1];
}

test('hook 回调的桥名与 Kotlin 注册名一致', () => {
  const registered = kotlinBridgeName();
  const used = new Set();
  for (const m of hook.matchAll(/window\.([A-Za-z_$][\w$]*)\.(?:onFrame|onStatus)\b/g)) {
    used.add(m[1]);
  }
  assert.ok(used.size > 0, 'hook 应回调 onFrame/onStatus');
  assert.deepEqual([...used], [registered],
    `hook 用的桥名 ${[...used].join(',')} 应与 Kotlin 注册名 ${registered} 一致`);
});

test('hook 不再残留旧桥名 __ZX_BARRAGE__', () => {
  assert.ok(!hook.includes('window.__ZX_BARRAGE__.'),
    '旧桥名 __ZX_BARRAGE__ 未在 Kotlin 注册，回调会静默丢失');
});

test('FrameBridge 暴露 onFrame/onStatus 两个 JavascriptInterface 方法', () => {
  const frameBridge = collector.slice(collector.indexOf('class FrameBridge'));
  assert.ok(frameBridge.includes('@JavascriptInterface'));
  assert.ok(/fun onFrame\(/.test(frameBridge), 'FrameBridge 应有 onFrame');
  assert.ok(/fun onStatus\(/.test(frameBridge), 'FrameBridge 应有 onStatus');
});
