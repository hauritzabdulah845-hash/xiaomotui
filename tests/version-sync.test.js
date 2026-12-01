/**
 * 版本号同步回归测试
 * 运行：node --test tests/version-sync.test.js
 *
 * 版本号不一致不会让任何功能坏掉，所以它永远不会被「测试」发现 ——
 * 只会在客户对比官网、安装包、App Store 三处版本号时被发现。
 * 这类问题必须靠机器守。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { semverToCode, patchAndroid, patchIos, readVersions } = require('../scripts/sync-version');
const { VERSION } = require('../lib/version');

test('semverToCode：主次修分段编码，单调递增', () => {
  assert.equal(semverToCode('2.4.1'), 20401);
  assert.equal(semverToCode('2.4.0'), 20400);
  assert.equal(semverToCode('1.0.0'), 10000);
  assert.equal(semverToCode('2.5.0'), 20500);
  assert.ok(semverToCode('2.4.10') > semverToCode('2.4.9'), '2.4.10 必须大于 2.4.9（字符串比较会错）');
  assert.ok(semverToCode('2.5.0') > semverToCode('2.4.99'), '次版本进位必须大于任何修订号');
});

test('semverToCode 拒绝非法版本号，不静默产出 0', () => {
  assert.throws(() => semverToCode('2.4'), /格式不对/);
  assert.throws(() => semverToCode('v2.4.1'), /格式不对/);
  assert.throws(() => semverToCode(''), /格式不对/);
  assert.throws(() => semverToCode('100.0.0'), /超过 99/);
});

test('patchAndroid 只改目标行，保留注释与缩进', () => {
  const src = [
    '    defaultConfig {',
    '        applicationId "com.zhixun.livecloud"',
    '        versionCode 1',
    '        versionName "2.4.0"',
    '        minSdk 24          // Android 7.0：覆盖国内约 98% 活跃设备',
    '    }',
  ].join('\n');
  const r = patchAndroid(src, '2.4.1');
  assert.equal(r.changed, true);
  assert.match(r.text, /versionCode 20401/);
  assert.match(r.text, /versionName "2\.4\.1"/);
  assert.match(r.text, /Android 7\.0：覆盖国内约 98% 活跃设备/, '行尾注释不能被吃掉');
  assert.equal(r.text.split('\n').length, src.split('\n').length, '行数不能变');
});

test('patchAndroid 幂等：同版本再跑一次不改内容', () => {
  const src = 'versionCode 20401\nversionName "2.4.1"\n';
  const r = patchAndroid(src, '2.4.1');
  assert.equal(r.changed, false);
  assert.equal(r.text, src);
});

test('patchIos 同时改 Debug 与 Release 两处（只改一处会导致归档版本号对不上）', () => {
  const src = [
    '\t\t\t\tCURRENT_PROJECT_VERSION = 1;',
    '\t\t\t\tMARKETING_VERSION = 1.0.0;',
    '\t\t\t\tINFOPLIST_KEY_CFBundleDisplayName = "智讯云播";',
    '\t\t\t\tCURRENT_PROJECT_VERSION = 1;',
    '\t\t\t\tMARKETING_VERSION = 1.0.0;',
  ].join('\n');
  const r = patchIos(src, '2.4.1');
  assert.equal(r.changed, true);
  assert.equal((r.text.match(/MARKETING_VERSION = 2\.4\.1;/g) || []).length, 2);
  assert.equal((r.text.match(/CURRENT_PROJECT_VERSION = 20401;/g) || []).length, 2);
  assert.match(r.text, /智讯云播/, '其他行不能被误伤');
});

test('patchIos 幂等', () => {
  const src = 'MARKETING_VERSION = 2.4.1;\nCURRENT_PROJECT_VERSION = 20401;\n';
  assert.equal(patchIos(src, '2.4.1').changed, false);
});

test('仓库里的原生壳版本号与 lib/version.js 一致', () => {
  const v = readVersions();
  assert.equal(v.android.versionName, VERSION, 'Android versionName 落后于服务端版本');
  assert.equal(v.android.versionCode, semverToCode(VERSION), 'Android versionCode 与版本号不符');
  assert.ok(v.ios.marketing.length > 0, 'iOS 工程里找不到 MARKETING_VERSION');
  for (const m of v.ios.marketing) assert.equal(m, VERSION, 'iOS MARKETING_VERSION 与版本号不符');
  for (const c of v.ios.code) assert.equal(Number(c), semverToCode(VERSION), 'iOS CURRENT_PROJECT_VERSION 与版本号不符');
});

test('两个工程文件都真实存在（防止重构挪了目录而测试假装通过）', () => {
  const root = path.join(__dirname, '..');
  assert.ok(fs.existsSync(path.join(root, 'mobile/android/app/build.gradle')));
  assert.ok(fs.existsSync(path.join(root, 'mobile/ios/ZhixunLiveCloud.xcodeproj/project.pbxproj')));
});
