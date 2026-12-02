#!/usr/bin/env node
'use strict';
/**
 * 智讯云播 · 白标客户打包配置与虚拟声卡脚本生成 CLI
 * 用法：
 *   node scripts/package-client.js --base-url=https://live.yourbrand.com --brand=default --out=dist/client-bundle
 */

const fs = require('fs');
const path = require('path');
const pkg = require('../lib/client-packager');
const brandLib = require('../lib/brand');

function parseArgs(argv) {
  const out = {};
  for (const a of argv.slice(2)) {
    const m = /^--([^=]+)=(.*)$/.exec(a);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const args = parseArgs(process.argv);
const baseUrl = pkg.sanitizeBaseUrl(args['base-url'] || process.env.PUBLIC_BASE_URL || 'https://live.example.com');
const outDir = path.resolve(process.cwd(), args.out || path.join('reports', 'client-bundle'));
const brand = brandLib.normalizeBrand({
  code: args.brand || 'default',
  name: args.name || '智讯云播',
});

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'ShellConfig.kt'), pkg.renderAndroidShellConfig({ baseUrl, brand }));
fs.writeFileSync(path.join(outDir, 'ShellConfig.swift'), pkg.renderIosShellConfig({ baseUrl, brand }));
fs.writeFileSync(path.join(outDir, 'Setup-VirtualMic.ps1'), pkg.renderVbCableScript({ baseUrl, brand }));
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(pkg.buildClientManifest({ baseUrl, brand }), null, 2));

console.log('[package-client] 已生成客户端打包配置与虚拟声卡向导：');
console.log('  输出目录 : ' + outDir);
console.log('  站点入口 : ' + baseUrl + '/h5');
console.log('  Android  : 覆盖 mobile/android/app/src/main/java/com/zhixun/livecloud/ShellConfig.kt');
console.log('  iOS      : 覆盖 mobile/ios/ZhixunLiveCloud/ShellConfig.swift');
console.log('  Windows  : 运行 Setup-VirtualMic.ps1 检测并接入 VB-CABLE 虚拟声卡');
