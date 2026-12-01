#!/usr/bin/env node
/**
 * 版本号同步：lib/version.js 是唯一来源，这里把版本推到原生壳工程里。
 *
 * 为什么需要这个：
 *   server.js 用 PRODUCT_VERSION，Android 的 versionName 写死在 app/build.gradle，
 *   iOS 的 MARKETING_VERSION 写死在 project.pbxproj。
 *   三处各自为政的必然结果是「服务端 2.4.1 / 安装包 2.4.0 / App Store 1.0.0」，
 *   客户截图一对比就会发现，售后解释起来很尴尬。
 *
 * 用法：
 *   node scripts/sync-version.js           # 写入
 *   node scripts/sync-version.js --dry-run # 只看会改什么
 *   node scripts/sync-version.js --check   # CI 用：不一致就退出码 1
 *
 * Android versionCode 用 semverToCode()：2.4.1 → 20401。
 * 平台要求 versionCode 单调递增，所以位数分段：主版本 ×10000。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { VERSION } = require('../lib/version');

const ROOT = path.join(__dirname, '..');
const ANDROID_GRADLE = path.join(ROOT, 'mobile/android/app/build.gradle');
const IOS_PBXPROJ = path.join(ROOT, 'mobile/ios/ZhixunLiveCloud.xcodeproj/project.pbxproj');

/**
 * 2.4.1 → 20401。major<100, minor<100, patch<100，够用几十年。
 * @param {string} v 形如 2.4.1 的语义版本
 * @returns {number}
 */
function semverToCode(v) {
  const m = String(v).trim().match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!m) throw new Error('版本号格式不对（要 x.y.z）：' + v);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (major > 99 || minor > 99 || patch > 99) throw new Error('版本号某一段超过 99：' + v);
  return major * 10000 + minor * 100 + patch;
}

/**
 * 把 Android build.gradle 里的 versionName / versionCode 换掉。
 * 只改目标行，保留注释与排版 —— 整文件重写会把别人的注释吃掉。
 * @returns {{text:string, changed:boolean}}
 */
function patchAndroid(src, version) {
  const code = semverToCode(version);
  let changed = false;
  let text = String(src).replace(/^(\s*)versionCode\s+\d+.*$/m, (line, indent) => {
    const next = indent + 'versionCode ' + code;
    if (next !== line) changed = true;
    return next;
  });
  text = text.replace(/^(\s*)versionName\s+"[^"]*".*$/m, (line, indent) => {
    const next = indent + 'versionName "' + version + '"';
    if (next !== line) changed = true;
    return next;
  });
  return { text, changed };
}

/**
 * 把 iOS project.pbxproj 里所有 MARKETING_VERSION / CURRENT_PROJECT_VERSION 统一。
 * Debug 和 Release 各一份，必须两处都改，否则归档出来的版本号对不上。
 * @returns {{text:string, changed:boolean}}
 */
function patchIos(src, version) {
  const code = semverToCode(version);
  let changed = false;
  let text = String(src).replace(/(MARKETING_VERSION\s*=\s*)([^;]+)(;)/g, (all, a, old, b) => {
    const next = a + version + b;
    if (next !== all) changed = true;
    return next;
  });
  text = text.replace(/(CURRENT_PROJECT_VERSION\s*=\s*)([^;]+)(;)/g, (all, a, old, b) => {
    const next = a + code + b;
    if (next !== all) changed = true;
    return next;
  });
  return { text, changed };
}

/** 读出两边当前版本，供 --check 和输出用 */
function readVersions() {
  const g = fs.readFileSync(ANDROID_GRADLE, 'utf8');
  const p = fs.readFileSync(IOS_PBXPROJ, 'utf8');
  const gn = (g.match(/versionName\s+"([^"]+)"/) || [])[1] || '';
  const gc = Number((g.match(/versionCode\s+(\d+)/) || [])[1] || 0);
  const im = [...p.matchAll(/MARKETING_VERSION\s*=\s*([^;]+);/g)].map((m) => m[1].trim());
  const ic = [...p.matchAll(/CURRENT_PROJECT_VERSION\s*=\s*([^;]+);/g)].map((m) => m[1].trim());
  return { android: { versionName: gn, versionCode: gc }, ios: { marketing: im, code: ic } };
}

function main() {
  const args = process.argv.slice(2);
  const dry = args.includes('--dry-run');
  const check = args.includes('--check');
  const wantCode = semverToCode(VERSION);

  if (check) {
    const v = readVersions();
    const problems = [];
    if (v.android.versionName !== VERSION) problems.push('Android versionName = ' + v.android.versionName + '（应为 ' + VERSION + '）');
    if (v.android.versionCode !== wantCode) problems.push('Android versionCode = ' + v.android.versionCode + '（应为 ' + wantCode + '）');
    for (const m of v.ios.marketing) if (m !== VERSION) problems.push('iOS MARKETING_VERSION = ' + m + '（应为 ' + VERSION + '）');
    for (const c of v.ios.code) if (Number(c) !== wantCode) problems.push('iOS CURRENT_PROJECT_VERSION = ' + c + '（应为 ' + wantCode + '）');
    if (!v.ios.marketing.length) problems.push('iOS 里找不到 MARKETING_VERSION');
    if (problems.length) {
      console.error('✗ 版本号不一致（真相源 lib/version.js = ' + VERSION + '）：');
      for (const x of problems) console.error('   · ' + x);
      console.error('\n  修：node scripts/sync-version.js');
      process.exitCode = 1;
      return;
    }
    console.log('✓ 版本号一致：' + VERSION + '（versionCode ' + wantCode + '）');
    return;
  }

  const a = patchAndroid(fs.readFileSync(ANDROID_GRADLE, 'utf8'), VERSION);
  const i = patchIos(fs.readFileSync(IOS_PBXPROJ, 'utf8'), VERSION);

  console.log('真相源 lib/version.js → ' + VERSION + '（versionCode ' + wantCode + '）');
  console.log('  Android  ' + (a.changed ? '更新' : '已一致'));
  console.log('  iOS      ' + (i.changed ? '更新' : '已一致'));

  if (dry) {
    console.log('\n[dry-run] 未写盘');
    return;
  }
  if (a.changed) fs.writeFileSync(ANDROID_GRADLE, a.text);
  if (i.changed) fs.writeFileSync(IOS_PBXPROJ, i.text);
  if (a.changed || i.changed) console.log('\n✓ 已写入（记得把这两个文件一起提交）');
}

if (require.main === module) main();

module.exports = { semverToCode, patchAndroid, patchIos, readVersions };
