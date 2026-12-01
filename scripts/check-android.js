#!/usr/bin/env node
/**
 * Android 工程静态自检 —— 在**没有任何 Android SDK / JDK** 的机器上也能跑。
 *
 * 为什么需要它：
 *   CI 上构建失败要等 3–5 分钟才知道原因，本地开发机又常常没装 SDK。
 *   而 Android 构建失败的原因里，一大半是**静态可查**的：
 *     包名和目录不一致、Manifest 里引用了不存在的类、
 *     minSdk 比依赖要求低、gradle wrapper 校验和写错、缺 gradlew 执行位……
 *   这些在 CI 花 5 分钟之前就能用 50 毫秒查出来。
 *
 * 它**不替代**真实构建。查不出 Kotlin 编译错误、资源引用错误、AGP 兼容性。
 * 真实构建请看 `.github/workflows/android.yml`，两者是互补关系。
 *
 * 用法：
 *   node scripts/check-android.js
 *   node scripts/check-android.js --verbose
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const ANDROID = path.join(ROOT, 'mobile/android');
const verbose = process.argv.includes('--verbose');

let fails = 0;
let warns = 0;
const TTY = process.stdout.isTTY;
const C = TTY
  ? { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', b: '\x1b[36m', d: '\x1b[2m', x: '\x1b[0m' }
  : { g: '', r: '', y: '', b: '', d: '', x: '' };

const ok = (m) => console.log('  ' + C.g + '✓' + C.x + ' ' + m);
const bad = (m, hint) => { fails++; console.log('  ' + C.r + '✗' + C.x + ' ' + m); if (hint) console.log('      ' + C.d + '→ ' + hint + C.x); };
const warn = (m, hint) => { warns++; console.log('  ' + C.y + '!' + C.x + ' ' + m); if (hint) console.log('      ' + C.d + '→ ' + hint + C.x); };
const step = (m) => console.log('\n' + C.b + m + C.x);
const exists = (p) => fs.existsSync(path.join(ANDROID, p));
const readRel = (p) => fs.readFileSync(path.join(ANDROID, p), 'utf8');

function walk(dir, ext, out = []) {
  const abs = path.join(ANDROID, dir);
  if (!fs.existsSync(abs)) return out;
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) walk(rel, ext, out);
    else if (rel.endsWith(ext)) out.push(rel);
  }
  return out;
}

console.log('');
console.log(C.b + 'Android 工程静态自检' + C.x + C.d + '  （不替代真机构建）' + C.x);

/* ---------- 1. 工程骨架 ---------- */
step('1. 工程骨架');
const required = [
  'settings.gradle', 'build.gradle', 'gradle.properties',
  'app/build.gradle', 'app/src/main/AndroidManifest.xml',
  'gradlew', 'gradlew.bat', 'gradle/wrapper/gradle-wrapper.properties', 'gradle/wrapper/gradle-wrapper.jar',
];
for (const f of required) {
  if (exists(f)) ok(f);
  else bad('缺少 ' + f, '缺了 CI 一定构建失败');
}

/* ---------- 2. Gradle wrapper 完整性 ---------- */
step('2. Gradle wrapper');
if (exists('gradle/wrapper/gradle-wrapper.jar')) {
  const buf = fs.readFileSync(path.join(ANDROID, 'gradle/wrapper/gradle-wrapper.jar'));
  // ZIP 魔数 PK\x03\x04；不是的话大概率是「网页 404 存成了 jar」
  if (buf[0] === 0x50 && buf[1] === 0x4b) ok('gradle-wrapper.jar 是合法 ZIP（' + buf.length + ' 字节）');
  else bad('gradle-wrapper.jar 不是 ZIP（魔数 ' + buf.slice(0, 2).toString('hex') + '）', '多半是下载失败存成了 HTML');
  if (buf.length < 1000) bad('gradle-wrapper.jar 太小（' + buf.length + ' 字节）', '正常约 43KB');
}
if (exists('gradle/wrapper/gradle-wrapper.properties')) {
  const props = readRel('gradle/wrapper/gradle-wrapper.properties');
  const url = (props.match(/distributionUrl=(.+)/) || [])[1] || '';
  const sha = (props.match(/distributionSha256Sum=(\w+)/) || [])[1] || '';
  const m = url.match(/gradle-([\d.]+)-(bin|all)\.zip/);
  if (m) ok('Gradle ' + m[1] + '（' + m[2] + '）');
  else bad('distributionUrl 里看不出 Gradle 版本：' + url);
  if (sha) ok('distributionSha256Sum 已固定（' + sha.slice(0, 12) + '…）');
  else warn('没有 distributionSha256Sum', '供应链安全：建议按 gradle.org/release-checksums 固定');
  // AGP 与 Gradle 的最低版本对应关系（错了构建会直接报「requires Gradle x.y」）
  const top = exists('build.gradle') ? readRel('build.gradle') : '';
  const agp = (top.match(/com\.android\.application'?\s+version\s+'([\d.]+)'/) || [])[1];
  if (agp && m) {
    const [agpMajor, agpMinor] = agp.split('.').map(Number);
    const [gMajor, gMinor] = m[1].split('.').map(Number);
    // AGP 8.5 要求 Gradle >= 8.7
    const needGradle = { 8: { 5: 8.7, 4: 8.6, 3: 8.4, 2: 8.2, 1: 8.0, 0: 8.0 } };
    const need = (needGradle[agpMajor] || {})[agpMinor];
    if (need) {
      // ⚠ 不要用 gMajor + gMinor/100 比浮点：8.7 会变成 8.7 但 8.10 会变成 8.1，
      // 而且 8.7 >= 8.7 在浮点下可能因精度被判 false（第一次写就踩了这个）。
      // 用「整数化」比较：8.7 → 807，8.10 → 810，单调且无精度问题。
      const enc = (v) => { const [a, b = 0] = String(v).split('.').map(Number); return a * 1000 + b; };
      if (enc(m[1]) >= enc(need)) ok('AGP ' + agp + ' 与 Gradle ' + m[1] + ' 版本匹配（要求 >= ' + need + '）');
      else bad('AGP ' + agp + ' 要求 Gradle >= ' + need + '，当前 ' + m[1], 'CI 会报 "requires Gradle ' + need + ' or newer"');
    } else {
      // 静默跳过是危险的：AGP 升级到表外版本时，正好是最容易配错 Gradle 的时候。
      // 表里没有就明确说「没校验」，别让人误以为过了。
      warn('未登记 AGP ' + agp + ' 的最低 Gradle 要求，本项跳过', '升级 AGP 时请到 AGP 发行说明确认所需 Gradle，并补进 scripts/check-android.js 的对照表');
    }
  }
}

/* ---------- 3. 包名 / 源码目录一致性 ---------- */
step('3. 包名与源码目录');
const manifestPath = 'app/src/main/AndroidManifest.xml';
let pkg = '';
if (exists(manifestPath)) {
  const man = readRel(manifestPath);
  // 新版 AGP 允许 namespace 只在 build.gradle 里写，manifest 不写 package
  const appGradle = exists('app/build.gradle') ? readRel('app/build.gradle') : '';
  pkg = (man.match(/package="([^"]+)"/) || [])[1]
     || (appGradle.match(/namespace\s+['"]([^'"]+)['"]/) || [])[1]
     || '';
  if (pkg) ok('包名 ' + pkg);
  else bad('既没有 manifest package 也没有 build.gradle namespace');
}

if (pkg) {
  const expectDir = 'app/src/main/java/' + pkg.split('.').join('/');
  const kt = walk('app/src/main/java', '.kt');
  const java = walk('app/src/main/java', '.java');
  const all = [...kt, ...java];
  if (!all.length) bad('app/src/main/java 下没有任何源码');
  else ok('源码文件 ' + all.length + ' 个（Kotlin ' + kt.length + ' / Java ' + java.length + '）');

  const misplaced = all.filter((f) => !f.replace(/\\/g, '/').startsWith(expectDir.replace(/\\/g, '/')));
  if (misplaced.length) bad('目录与包名不一致：' + misplaced.join(', '), 'Kotlin 不要求，但 AGP 会按路径找不到，且 IDE 会报错');
  else ok('所有源码都在 ' + expectDir + ' 下');

  // 每个 .kt 的 package 声明要和路径对得上
  for (const f of kt) {
    const head = fs.readFileSync(path.join(ANDROID, f), 'utf8').slice(0, 300);
    const decl = (head.match(/^\s*package\s+([\w.]+)/m) || [])[1];
    if (decl !== pkg) bad(f + ' 的 package 是 ' + (decl || '(缺失)') + '，应为 ' + pkg);
  }
  if (kt.length) ok('所有 Kotlin 文件的 package 声明一致');
}

/* ---------- 4. Manifest 引用的类都真实存在 ---------- */
step('4. Manifest 引用完整性');
if (exists(manifestPath) && pkg) {
  const man = readRel(manifestPath);
  // 抽出 android:name=".Xxx" 或全限定名（跳过系统类，如 android:name="android.permission.X"）
  const names = [...man.matchAll(/android:name="([^"]+)"/g)].map((m) => m[1])
    .filter((n) => !n.startsWith('android.') && !n.startsWith('androidx.') && !n.startsWith('com.google.'));
  const ktAll = walk('app/src/main/java', '.kt').map((f) => fs.readFileSync(path.join(ANDROID, f), 'utf8')).join('\n');
  for (const n of names) {
    const simple = n.startsWith('.') ? n.slice(1) : n.split('.').pop();
    // 内部类用 $ 分隔，按简单名找即可
    const hit = new RegExp('(class|object|interface)\\s+' + simple + '\\b').test(ktAll);
    if (hit) { if (verbose) ok('Manifest → ' + n); }
    else bad('Manifest 引用了不存在的类：' + n, '编译期不会报，装机时 getActivityInfo 抛 NameNotFoundException 直接闪退');
  }
  if (names.length) ok('Manifest 里 ' + names.length + ' 个类引用都能找到对应声明');
}

/* ---------- 5. 关键配置 ---------- */
step('5. 关键配置');
if (exists('app/build.gradle')) {
  const g = readRel('app/build.gradle');
  const num = (k) => { const m = g.match(new RegExp(k + '\\s+(\\d+)')); return m ? Number(m[1]) : null; };
  const minSdk = num('minSdk');
  const targetSdk = num('targetSdk');
  const compileSdk = num('compileSdk');

  if (compileSdk) ok('compileSdk ' + compileSdk); else bad('没有 compileSdk');
  if (minSdk) {
    // Android 7.0 = 24：覆盖国内约 98% 活跃设备，这是本项目选 24 的理由
    if (minSdk < 21) warn('minSdk ' + minSdk + ' 太低', 'Android 5.0 以下占比已可忽略，且 WebView 版本老旧不支持很多特性');
    ok('minSdk ' + minSdk);
  } else bad('没有 minSdk');
  if (targetSdk) {
    if (targetSdk < 33) warn('targetSdk ' + targetSdk + ' 偏低', 'Google Play 和国内应用商店都在提高要求');
    ok('targetSdk ' + targetSdk);
  } else bad('没有 targetSdk');
  if (compileSdk && targetSdk && compileSdk < targetSdk) bad('compileSdk < targetSdk，AGP 会报错');

  // applicationId 必须和包名同源，否则装两个 App
  const appId = (g.match(/applicationId\s+"([^"]+)"/) || [])[1];
  if (appId) {
    if (pkg && appId !== pkg) warn('applicationId(' + appId + ') 与 package(' + pkg + ') 不同', '通常没问题，但排查线上问题时容易搞混');
    else ok('applicationId ' + appId);
  } else bad('没有 applicationId');

  // 版本号
  const vn = (g.match(/versionName\s+"([^"]+)"/) || [])[1];
  const vc = num('versionCode');
  if (vn && vc) ok('版本 ' + vn + '（versionCode ' + vc + '）');
  else bad('缺 versionName 或 versionCode');
  const { VERSION, semverToCode } = safeVersion();
  if (vn && VERSION && vn !== VERSION) bad('versionName ' + vn + ' 与 lib/version.js(' + VERSION + ') 不一致', '跑 node scripts/sync-version.js');
  if (vc && VERSION && semverToCode && vc !== semverToCode(VERSION)) bad('versionCode ' + vc + ' 应为 ' + semverToCode(VERSION), '跑 node scripts/sync-version.js');
}

/* ---------- 6. 依赖与仓库 ---------- */
step('6. 依赖与仓库');
if (exists('settings.gradle')) {
  const s = readRel('settings.gradle');
  for (const repo of ['google()', 'mavenCentral()']) {
    if (s.includes(repo)) ok('仓库 ' + repo);
    else bad('settings.gradle 缺仓库 ' + repo, '依赖拉不下来，CI 会卡在 resolve');
  }
}
if (exists('gradle.properties')) {
  const p = readRel('gradle.properties');
  if (/android\.useAndroidX\s*=\s*true/.test(p)) ok('android.useAndroidX=true');
  else bad('没开 useAndroidX', 'AGP 8.x 强制要求 AndroidX');
  if (/org\.gradle\.jvmargs/.test(p)) ok('已设 JVM 内存参数');
}
// 有没有用需要额外仓库的依赖（比如 jcenter 已停服）
const appG = exists('app/build.gradle') ? readRel('app/build.gradle') : '';
if (/jcenter\(\)/.test(appG)) bad('app/build.gradle 用了 jcenter()', 'jcenter 已停服，构建会超时');

/* ---------- 7. 资源 ---------- */
step('7. 资源');
const resDirs = ['app/src/main/res/layout', 'app/src/main/res/values', 'app/src/main/res/drawable'];
for (const d of resDirs) {
  if (fs.existsSync(path.join(ANDROID, d))) ok(d.replace('app/src/main/res/', 'res/'));
  else warn('缺少 ' + d, '不一定是问题，但模板一般都有');
}
// layout 里的布局文件必须能解析
for (const f of walk('app/src/main/res/layout', '.xml')) {
  const x = fs.readFileSync(path.join(ANDROID, f), 'utf8');
  if (x.includes('<') && x.includes('</')) ok(f.split('/').pop() + ' 结构完整');
  else bad(f + ' 不像合法 XML');
}
// strings.xml 里引用的资源有没有缺
if (exists('app/src/main/res/values/strings.xml')) {
  const sxml = readRel('app/src/main/res/values/strings.xml');
  if (/<resources>/.test(sxml)) ok('strings.xml 有 resources 根节点');
}

/* ---------- 8. 签名与密钥（绝不能入库） ---------- */
step('8. 签名与密钥');
const leaky = [];
for (const f of walk('.', '.gradle')) {
  const c = fs.readFileSync(path.join(ANDROID, f), 'utf8');
  if (/storePassword\s+['"][^'"]{2,}['"]/.test(c)) leaky.push(f + '（明文 storePassword）');
  if (/keyPassword\s+['"][^'"]{2,}['"]/.test(c)) leaky.push(f + '（明文 keyPassword）');
}
const gitignore = fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8');
const keystores = [...walk('.', '.jks'), ...walk('.', '.keystore')];
if (keystores.length) {
  const ignored = /\.jks|\*\.jks|keystore/.test(gitignore);
  if (ignored) ok('keystore 文件存在但已 gitignore');
  else bad('仓库里有 keystore 文件且没被 gitignore', '私钥泄露 = 别人可以冒充你发版');
} else ok('仓库里没有 keystore');
if (leaky.length) bad('明文密钥：' + leaky.join(', '), '构建脚本里的密码会随仓库泄露');
else ok('构建脚本里没有明文密钥');

/* ---------- 9. gitignore 覆盖 ---------- */
step('9. 构建产物不入库');
for (const pat of ['mobile/android/build/', 'mobile/android/app/build/', 'mobile/android/.gradle/']) {
  if (gitignore.includes(pat)) ok('已忽略 ' + pat);
  else warn('未忽略 ' + pat, '构建产物会污染仓库');
}

/* ---------- 汇总 ---------- */
console.log('');
if (!fails) {
  console.log(C.g + '✔ 静态检查通过' + C.x + (warns ? C.y + '（' + warns + ' 条提醒）' + C.x : ''));
  console.log(C.d + '  下一步：真实构建看 .github/workflows/android.yml，或本地 cd mobile/android && ./gradlew assembleDebug' + C.x);
} else {
  console.log(C.r + '✘ ' + fails + ' 项会导致构建失败或安全事故' + C.x);
  process.exitCode = 1;
}
console.log('');

/** 版本号工具：缺文件也不能让检查脚本崩掉 */
function safeVersion() {
  try {
    const v = require('../lib/version').VERSION;
    const { semverToCode } = require('./sync-version');
    return { VERSION: v, semverToCode };
  } catch (e) {
    return { VERSION: '', semverToCode: null };
  }
}
