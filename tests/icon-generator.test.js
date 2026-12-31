'use strict';
/**
 * 新图标生成器回归测试（B 方案：文本内嵌 base64，运行时/构建时生成）
 * 覆盖：public/Android/iOS 全部目标生成、尺寸正确、round 圆角透明、
 * favicon.ico 结构、标记防重复覆盖、删文件后自动补生成。
 * 运行：node --test tests/icon-generator.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const gen = require('../scripts/generate-icons');

function pngSize(buf) {
  assert.equal(buf.readUInt32BE(0), 0x89504e47, 'PNG 签名');
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}
function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'zx-icon-')); }

test('public 范围生成全部 10 个目标且尺寸正确', () => {
  const root = tmpRoot();
  const r = gen.ensureIcons(root, 'public');
  assert.equal(r.written, 10);
  const expect = {
    'public/icon.png': 1024, 'public/icon-512.png': 512, 'public/icon-192.png': 192,
    'public/icon-maskable-512.png': 512, 'public/apple-touch-icon.png': 180,
    'public/favicon-64.png': 64, 'public/img/logo.png': 512,
  };
  for (const [rel, size] of Object.entries(expect)) {
    assert.deepEqual(pngSize(fs.readFileSync(path.join(root, rel))), [size, size], rel);
  }
  const ico = fs.readFileSync(path.join(root, 'public/favicon.ico'));
  assert.equal(ico.readUInt16LE(2), 1, 'ICO type');
  assert.equal(ico.readUInt16LE(4), 3, 'ICO 含 16/32/48 三个尺寸');
  for (const rel of ['public/icon.svg', 'public/icon-maskable.svg']) {
    const svg = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(svg.startsWith('<svg') && svg.includes('data:image/png;base64,'), rel);
  }
});

test('Android 范围生成五密度 launcher/round + foreground，round 四角透明', () => {
  const root = tmpRoot();
  const r = gen.ensureIcons(root, 'android');
  assert.equal(r.written, 11);
  const base = 'mobile/android/app/src/main/res';
  for (const [density, size] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
    assert.deepEqual(pngSize(fs.readFileSync(path.join(root, base, `mipmap-${density}/ic_launcher.png`))), [size, size]);
    const round = gen.decodePng(fs.readFileSync(path.join(root, base, `mipmap-${density}/ic_launcher_round.png`)));
    assert.equal(round.data[3], 0, `${density} round 左上角透明`);
    const center = ((size >> 1) * size + (size >> 1)) * 4;
    assert.equal(round.data[center + 3], 255, `${density} round 中心不透明`);
  }
  assert.deepEqual(pngSize(fs.readFileSync(path.join(root, base, 'mipmap-xxxhdpi/ic_launcher_foreground.png'))), [432, 432]);
});

test('标记一致时跳过不覆盖，删文件后自动补生成', () => {
  const root = tmpRoot();
  gen.ensureIcons(root, 'public');
  const iconPath = path.join(root, 'public/icon-512.png');
  const before = fs.statSync(iconPath).mtimeMs;
  const r2 = gen.ensureIcons(root, 'public');
  assert.equal(r2.skipped, true);
  assert.equal(r2.written, 0);
  assert.equal(fs.statSync(iconPath).mtimeMs, before, '跳过时不写盘');
  fs.rmSync(iconPath);
  const r3 = gen.ensureIcons(root, 'public');
  assert.equal(r3.skipped, false, '文件缺失时重新生成');
  assert.ok(fs.existsSync(iconPath));
});

test('文件被 git reset 还原成旧图（内容变化）时标记不能跳过，必须重新生成', () => {
  const root = tmpRoot();
  gen.ensureIcons(root, 'public');
  const iconPath = path.join(root, 'public/icon-512.png');
  const fresh = fs.readFileSync(iconPath);
  fs.writeFileSync(iconPath, Buffer.from('旧版图标占位内容'));
  const r = gen.ensureIcons(root, 'public');
  assert.equal(r.skipped, false, '内容与标记哈希不符时应重新生成');
  assert.equal(r.written, 10);
  assert.deepEqual(fs.readFileSync(iconPath), fresh, '应恢复为新版图标');
  // 旧格式（files 为数组、无哈希）标记也必须触发重新生成
  const markerPath = path.join(root, 'public/.icon-generated.json');
  const m = JSON.parse(fs.readFileSync(markerPath, 'utf8'));
  m.files = Object.keys(m.files);
  fs.writeFileSync(markerPath, JSON.stringify(m));
  assert.equal(gen.ensureIcons(root, 'public').skipped, false, '旧格式标记不再信任');
});

test('iOS 范围生成 AppIcon 1024：源图原尺寸，且与 public/icon.png 同图', () => {
  const root = tmpRoot();
  const r = gen.ensureIcons(root, 'ios');
  assert.equal(r.written, 1);
  const iosPath = path.join(root, 'mobile/ios/ZhixunLiveCloud/Assets.xcassets/AppIcon.appiconset/icon-1024.png');
  assert.deepEqual(pngSize(fs.readFileSync(iosPath)), [1024, 1024]);
  // 与 public icon.png（同为 1024 生成）字节一致：证明三端用的是同一张定稿图标
  const r2 = gen.ensureIcons(root, 'public');
  assert.equal(r2.written, 10);
  assert.deepEqual(fs.readFileSync(iosPath), fs.readFileSync(path.join(root, 'public/icon.png')));
});

test('未知范围抛错（服务端启动处靠 try/catch 兜底）', () => {
  assert.throws(() => gen.ensureIcons(tmpRoot(), 'nope-unknown-scope'), /未知图标范围/);
});
