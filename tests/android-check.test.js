/**
 * Android 静态自检脚本 的回归测试
 * 运行：node --test tests/android-check.test.js
 *
 * 一个自检脚本最大的风险不是「漏查」，而是「假绿」：
 * 明明工程是坏的，它却报 ✔。所以这里不测「真工程能过」，
 * 而是**故意造坏**几种典型故障，确认脚本真的能抓到。
 *
 * 造坏的方式：把工程复制到临时目录，改坏一处，跑脚本，看退出码。
 * 复制成本很低（几十 KB，不含构建产物），换来的是「自检本身可信」。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts/check-android.js');

/** 复制一份最小工程到临时目录（只带自检需要的文件） */
function sandbox(mutate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-android-'));
  // 自检脚本要 require ../lib/version 和 ./sync-version
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'lib'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'lib/version.js'), path.join(dir, 'lib/version.js'));
  fs.copyFileSync(SCRIPT, path.join(dir, 'scripts/check-android.js'));
  fs.copyFileSync(path.join(ROOT, 'scripts/sync-version.js'), path.join(dir, 'scripts/sync-version.js'));
  fs.copyFileSync(path.join(ROOT, '.gitignore'), path.join(dir, '.gitignore'));

  const src = path.join(ROOT, 'mobile/android');
  const dst = path.join(dir, 'mobile/android');
  // 只复制源码，跳过构建产物
  fs.cpSync(src, dst, {
    recursive: true,
    filter: (p) => !/[\\/](build|\.gradle|\.idea)$/.test(p),
  });

  if (mutate) mutate(dst);
  return { dir, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

function run(dir) {
  try {
    const out = execFileSync(process.execPath, [path.join(dir, 'scripts/check-android.js')], {
      cwd: dir, encoding: 'utf8', stdio: 'pipe', timeout: 30000,
    });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status == null ? -1 : e.status, out: String(e.stdout || '') + String(e.stderr || '') };
  }
}

test('真实工程：静态检查通过', () => {
  const r = run(ROOT);
  assert.equal(r.code, 0, '真实工程应该通过：\n' + r.out);
  assert.match(r.out, /静态检查通过/);
});

test('未改动的副本也通过（排除「只在原目录能跑」的假象）', () => {
  const { dir, cleanup } = sandbox();
  try {
    const r = run(dir);
    assert.equal(r.code, 0, '副本应该也通过，失败说明脚本依赖了原目录的某些状态：\n' + r.out);
  } finally { cleanup(); }
});

test('能抓到：Manifest 引用了不存在的类（装机闪退的典型原因）', () => {
  const { dir, cleanup } = sandbox((d) => {
    const mf = path.join(d, 'app/src/main/AndroidManifest.xml');
    const x = fs.readFileSync(mf, 'utf8');
    // 加一个根本不存在的 Activity
    fs.writeFileSync(mf, x.replace('</application>', '  <activity android:name=".GhostActivity" />\n    </application>'));
  });
  try {
    const r = run(dir);
    assert.equal(r.code, 1, '应该报错但通过了：\n' + r.out);
    assert.match(r.out, /GhostActivity/);
  } finally { cleanup(); }
});

test('能抓到：versionName 落后于 lib/version.js', () => {
  const { dir, cleanup } = sandbox((d) => {
    const g = path.join(d, 'app/build.gradle');
    fs.writeFileSync(g, fs.readFileSync(g, 'utf8').replace(/versionName\s+"[^"]+"/, 'versionName "1.0.0"'));
  });
  try {
    const r = run(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /versionName/);
  } finally { cleanup(); }
});

test('能抓到：versionCode 与版本号不匹配（商店拒绝上传的原因）', () => {
  const { dir, cleanup } = sandbox((d) => {
    const g = path.join(d, 'app/build.gradle');
    fs.writeFileSync(g, fs.readFileSync(g, 'utf8').replace(/versionCode\s+\d+/, 'versionCode 1'));
  });
  try {
    const r = run(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /versionCode/);
  } finally { cleanup(); }
});

test('能抓到：distributionSha256Sum 缺失', () => {
  const { dir, cleanup } = sandbox((d) => {
    const p = path.join(d, 'gradle/wrapper/gradle-wrapper.properties');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^distributionSha256Sum=.*$/m, ''));
  });
  try {
    const r = run(dir);
    // 只是警告，不该让构建失败
    assert.equal(r.code, 0, '缺 sha256 应该只是提醒：\n' + r.out);
    assert.match(r.out, /distributionSha256Sum/);
  } finally { cleanup(); }
});

test('能抓到：wrapper 的 Gradle 版本低于 AGP 要求', () => {
  // AGP 8.5 要求 Gradle >= 8.7（AGP 发行说明），把 wrapper 降到 8.0 就该被抓到
  const { dir, cleanup } = sandbox((d) => {
    const p = path.join(d, 'gradle/wrapper/gradle-wrapper.properties');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8')
      .replace(/gradle-8\.7-bin\.zip/, 'gradle-8.0-bin.zip'));
  });
  try {
    const r = run(dir);
    assert.equal(r.code, 1, 'Gradle 版本过低应该被抓到：\n' + r.out);
    assert.match(r.out, /AGP 8\.5\.2 要求 Gradle >= 8\.7/);
  } finally { cleanup(); }
});

test('对照表里没有的 AGP 版本：明确报「未校验」，不许静默通过', () => {
  const { dir, cleanup } = sandbox((d) => {
    fs.writeFileSync(path.join(d, 'build.gradle'),
      "plugins {\n    id 'com.android.application' version '9.9.9' apply false\n}\n");
  });
  try {
    const r = run(dir);
    // 不是致命错误（不能因为表没更新就挡住构建），但必须有明确提醒
    assert.equal(r.code, 0);
    assert.match(r.out, /未登记 AGP 9\.9\.9/);
  } finally { cleanup(); }
});

test('能抓到：包名与源码目录不一致', () => {
  const { dir, cleanup } = sandbox((d) => {
    const kt = path.join(d, 'app/src/main/java/com/zhixun/livecloud/MainActivity.kt');
    fs.writeFileSync(kt, fs.readFileSync(kt, 'utf8').replace(/^package .*$/m, 'package com.other.place'));
  });
  try {
    const r = run(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /package/);
  } finally { cleanup(); }
});

test('能抓到：构建脚本里写了明文签名口令', () => {
  const { dir, cleanup } = sandbox((d) => {
    // 锚点要选一个改签名配置时不会跟着变的：原来用的注释块已经被正式配置替换掉了
    const g = path.join(d, 'app/build.gradle');
    const src = fs.readFileSync(g, 'utf8');
    assert.ok(/buildTypes\s*\{/.test(src), '找不到 buildTypes，测试锚点失效');
    fs.writeFileSync(g, src.replace(/buildTypes\s*\{/,
      'signingConfigs {\n        release { storePassword "hunter2" }\n    }\n    buildTypes {'));
  });
  try {
    const r = run(dir);
    assert.equal(r.code, 1, '明文口令应该被抓到：\n' + r.out);
    assert.match(r.out, /明文密钥/);
  } finally { cleanup(); }
});

test('能抓到：gradle-wrapper.jar 是坏的（下载失败存成了 HTML）', () => {
  const { dir, cleanup } = sandbox((d) => {
    fs.writeFileSync(path.join(d, 'gradle/wrapper/gradle-wrapper.jar'), '<!DOCTYPE html><html>404</html>');
  });
  try {
    const r = run(dir);
    assert.equal(r.code, 1);
    assert.match(r.out, /不是 ZIP/);
  } finally { cleanup(); }
});
