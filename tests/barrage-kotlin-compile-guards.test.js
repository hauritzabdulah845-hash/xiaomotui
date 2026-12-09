/**
 * 抖音弹幕壳内采集 Kotlin 编译防回归（静态检查）：
 * 2026-12-09 Build Android APK run #34 在 compileReleaseKotlin 挂了两处
 * （均出自 7dba8f9 壳内采集代码，本地无 Android 编译环境时靠这类检查兜底）：
 * 1. BarrageIngestClient.kt:86 `}        if (flushing) {` 同行缺语句分隔，
 *    Kotlin 报 Unexpected tokens；
 * 2. MainActivity.kt:609 `deviceBarrage.isActive` 把 fun 当属性用，
 *    DeviceBarrageCollector 里定义的是 fun isActive()，须写 isActive()。
 *
 * 运行：node --test tests/barrage-kotlin-compile-guards.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const KT_DIR = 'mobile/android/app/src/main/java/com/zhixun/livecloud';
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('Kotlin 源码没有 `}` 后同行跟新语句（else/catch/finally/while 除外）', () => {
  const offenders = [];
  for (const name of fs.readdirSync(path.join(ROOT, KT_DIR))) {
    if (!name.endsWith('.kt')) continue;
    const lines = read(path.join(KT_DIR, name)).split('\n');
    lines.forEach((line, i) => {
      const m = line.match(/\}\s{2,}([A-Za-z_]\w*)/);
      if (m && !['else', 'catch', 'finally', 'while'].includes(m[1])) {
        offenders.push(`${name}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.deepEqual(offenders, [], `同行缺分隔:\n${offenders.join('\n')}`);
});

test('deviceBarrage.isActive 按 fun 调用（与 DeviceBarrageCollector 定义一致）', () => {
  const collector = read(path.join(KT_DIR, 'DeviceBarrageCollector.kt'));
  assert.match(collector, /fun isActive\(\)\s*:\s*Boolean/,
    'DeviceBarrageCollector 应定义 fun isActive()');
  const main = read(path.join(KT_DIR, 'MainActivity.kt'));
  assert.ok(!/deviceBarrage\.isActive(?!\()/.test(main),
    'MainActivity 里 isActive 是函数，必须写 deviceBarrage.isActive()');
  assert.match(main, /deviceBarrage\.isActive\(\)/,
    'MainActivity 应调用 deviceBarrage.isActive() 判断采集状态');
});
