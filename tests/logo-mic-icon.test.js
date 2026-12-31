'use strict';
/* LOGO 定稿：麦克风 + 播放三角 + 右上红直播点（scripts/generate-icons.js 内嵌源图）
 * 覆盖：
 *  1. 生成器源图确为该图标（像素采样：红点、麦克风主体、播放三角暗部）且 SHA 未变
 *  2. 仓库里的 iOS AppIcon 已经是该图（1024、红点在右上），不是旧蓝云图
 *  3. PC 侧边栏不再用旧条纹内嵌 SVG，改用 /img/logo.png 图片；品牌 slogan 选择器不再误选图标 span
 *  4. PC 登录页带 LOGO 图（login-logo），样式存在
 * 运行：node --test tests/logo-mic-icon.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const gen = require(path.join(ROOT, 'scripts/generate-icons.js'));

function px(img, x, y) {
  const d = (y * img.width + x) * 4;
  return [img.data[d], img.data[d + 1], img.data[d + 2], img.data[d + 3]];
}
function assertMicPixels(img, label) {
  assert.deepEqual([img.width, img.height], [1024, 1024], label + ' 应为 1024x1024');
  // 右上红直播点（源图约 x=880,y=135）
  const red = px(img, 880, 135);
  assert.ok(red[0] > 200 && red[1] < 120 && red[2] < 120, label + ' 右上红点采样应为红色，实际 ' + red.join(','));
  // 麦克风主体（中心偏下，蓝紫渐变，蓝通道最高）
  const mic = px(img, 512, 512);
  assert.ok(mic[2] > mic[0] && mic[2] > mic[1], label + ' 麦克风主体采样应为蓝紫色，实际 ' + mic.join(','));
  // 播放三角暗部（麦克风中心三角内）
  const tri = px(img, 512, 420);
  assert.ok(tri[0] < 80 && tri[1] < 80 && tri[2] < 120, label + ' 播放三角采样应为暗色，实际 ' + tri.join(','));
  // 满版不透明（iOS 要求），四角 alpha=255
  assert.equal(px(img, 0, 0)[3], 255, label + ' 左上角应不透明');
  assert.equal(px(img, 1023, 0)[3], 255, label + ' 右上角应不透明');
}

test('生成器源图就是麦克风+播放三角+红直播点，SHA256 未漂移', () => {
  assert.equal(gen.SOURCE_SHA256, 'b7a9b9c5cf64b48b2bf76fe65b52be33bcc4d4c24fea91cbf1e13e2f44de911e');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zx-logo-src-'));
  gen.ensureIcons(root, 'public');
  const img = gen.decodePng(fs.readFileSync(path.join(root, 'public/icon.png')));
  assertMicPixels(img, '生成器源图');
});

test('仓库 iOS AppIcon 已替换为麦克风新图（不是旧蓝云图）', () => {
  const iosPath = path.join(ROOT, 'mobile/ios/ZhixunLiveCloud/Assets.xcassets/AppIcon.appiconset/icon-1024.png');
  assert.ok(fs.existsSync(iosPath), 'iOS icon-1024.png 应存在');
  const img = gen.decodePng(fs.readFileSync(iosPath));
  assertMicPixels(img, '仓库 iOS 图标');
});

test('生成器包含 ios 范围且指向正确路径', () => {
  assert.ok(gen.SCOPES.ios, 'SCOPES 应包含 ios');
  const rels = gen.SCOPES.ios.targets().map(([rel]) => rel);
  assert.deepEqual(rels, ['mobile/ios/ZhixunLiveCloud/Assets.xcassets/AppIcon.appiconset/icon-1024.png']);
});

test('PC 侧边栏 LOGO 改为图片，不再是旧条纹 SVG；slogan 选择器不误选图标', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  assert.ok(html.includes('class="logo-img"') && html.includes('src="/img/logo.png"'), '侧边栏应使用 /img/logo.png 新 LOGO');
  assert.ok(!html.includes('M10 13.5v7'), '不应再残留旧条纹 SVG 路径');
  assert.ok(!html.includes('lgGradSide'), '不应再残留旧条纹 SVG 渐变');
  const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
  assert.ok(appJs.includes("querySelector('.sidebar .logo-text > span')"), 'slogan 应更新到 .logo-text 内的 span');
  assert.ok(!appJs.includes("querySelector('.sidebar .logo span')"), '不应再误选 .logo 的第一个 span（图标）');
  assert.ok(appJs.includes("querySelector('.sidebar .logo-img')"), '应支持品牌 logoUrl 更新 LOGO 图');
  assert.ok(appJs.includes('login-logo'), 'PC 登录页应带 LOGO 图');
  const css = fs.readFileSync(path.join(ROOT, 'public/css/style.css'), 'utf8');
  assert.ok(css.includes('.logo-img') && css.includes('.login-logo'), 'LOGO 图片样式应存在');
});
