#!/usr/bin/env node
/**
 * 生成自签名开发证书（内网 / 本机测试用）
 *   node scripts/gen-dev-cert.js
 *   node scripts/gen-dev-cert.js --domains app.example.com,192.168.1.10 --days 825
 *   node scripts/gen-dev-cert.js --force
 *
 * 说明：
 *   - 内部调用 openssl（Git for Windows、Linux、macOS 一般自带），Windows 会自动找常见安装路径。
 *   - 自签证书浏览器会提示"不安全"，仅适合内网/测试。
 *   - 正式对外（尤其微信/抖音回调）请用 Let's Encrypt 或云厂商签发的证书。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

const OPENSSL_CANDIDATES = [
  'openssl',
  'C:/Program Files/Git/usr/bin/openssl.exe',
  'C:/Program Files/Git/mingw64/bin/openssl.exe',
  'C:/Program Files/OpenSSL-Win64/bin/openssl.exe',
  'C:/Program Files (x86)/OpenSSL-Win32/bin/openssl.exe',
  '/usr/bin/openssl',
  '/usr/local/bin/openssl',
  '/opt/homebrew/bin/openssl'
];

function findOpenssl() {
  for (const bin of OPENSSL_CANDIDATES) {
    try {
      const r = spawnSync(bin, ['version'], { encoding: 'utf8' });
      if (r.status === 0 && /OpenSSL/i.test(r.stdout || '')) return { bin, version: r.stdout.trim() };
    } catch (e) { /* next */ }
  }
  return null;
}

function parseArgs(argv) {
  const out = {
    domains: ['localhost', '127.0.0.1'],
    out: path.join(ROOT, 'deploy', 'cert'),
    days: 825,
    cn: '',
    force: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--domains' || a === '-d') out.domains = String(argv[++i] || '').split(',').map(s => s.trim()).filter(Boolean);
    else if (a === '--out' || a === '-o') out.out = path.resolve(argv[++i]);
    else if (a === '--days') out.days = Math.max(1, Number(argv[++i]) || 825);
    else if (a === '--cn') out.cn = String(argv[++i] || '');
    else if (a === '--force' || a === '-f') out.force = true;
    else if (a === '--help' || a === '-h') { out.help = true; }
  }
  if (!out.domains.length) out.domains = ['localhost'];
  return out;
}

const isIp = (s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s) || /^[0-9a-f:]+$/i.test(s) && s.includes(':');

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`用法：node scripts/gen-dev-cert.js [选项]

  --domains, -d   逗号分隔的域名/IP，默认 localhost,127.0.0.1
  --out, -o       输出目录，默认 deploy/cert
  --days          有效期天数，默认 825（浏览器对自签上限较宽松）
  --cn            证书 CN，默认取第一个域名
  --force, -f     覆盖已存在的证书
  --help, -h      显示帮助`);
    return;
  }

  const certPath = path.join(args.out, 'fullchain.pem');
  const keyPath = path.join(args.out, 'privkey.pem');

  if (!args.force && (fs.existsSync(certPath) || fs.existsSync(keyPath))) {
    console.error('证书已存在：' + args.out);
    console.error('如需重新生成请加 --force（旧的会被覆盖）。');
    process.exit(1);
  }

  const ossl = findOpenssl();
  if (!ossl) {
    console.error('未找到 openssl。请先安装 OpenSSL，或直接用云厂商/Let\'s Encrypt 签发的证书。');
    console.error('Windows 用户：安装 Git for Windows 即自带 openssl（C:\\Program Files\\Git\\usr\\bin\\openssl.exe）。');
    process.exit(1);
  }

  const cn = args.cn || args.domains[0];
  const san = args.domains.map(d => (isIp(d) ? 'IP:' + d : 'DNS:' + d)).join(',');

  fs.mkdirSync(args.out, { recursive: true });

  const argv = [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256',
    '-days', String(args.days), '-nodes',
    '-keyout', keyPath,
    '-out', certPath,
    '-subj', '/C=CN/O=Zhixun Network Technology Dev/CN=' + cn,
    '-addext', 'basicConstraints=critical,CA:FALSE',
    '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment',
    '-addext', 'extendedKeyUsage=serverAuth',
    '-addext', 'subjectAltName=' + san
  ];

  console.log('使用 openssl：' + ossl.bin + '（' + ossl.version + '）');
  console.log('正在生成证书：CN=' + cn);
  console.log('  域名/IP：' + args.domains.join(', '));

  const r = spawnSync(ossl.bin, argv, { encoding: 'utf8' });
  if (r.status !== 0) {
    console.error('\n生成失败：');
    console.error((r.stderr || r.stdout || '').trim());
    process.exit(1);
  }

  // 打印结果
  const info = spawnSync(ossl.bin, ['x509', '-in', certPath, '-noout', '-subject', '-dates', '-fingerprint', '-sha256'], { encoding: 'utf8' });
  console.log('\n✓ 证书已生成');
  console.log('  证书：' + certPath);
  console.log('  私钥：' + keyPath);
  if (info.stdout) console.log(info.stdout.trim().split('\n').map(l => '  ' + l).join('\n'));

  console.log(`
下一步：
  1) 直接起 HTTPS（本机测试）：
       HTTPS_PORT=8443 HTTP_PORT=8080 node scripts/https-proxy.js
  2) 生产端口（需管理员/root）：
       node scripts/https-proxy.js
  3) 让浏览器/系统信任这张自签证书（可选，仅内网）：
       Windows：certutil -addstore -user Root "${certPath}"
       macOS  ：sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain "${certPath}"

注意：自签证书只能用于内网测试。抖音/微信的授权回调要求公网可信证书，
      上线请换成 Let's Encrypt 或云厂商签发的证书（替换这两个文件即可，反代会自动热重载）。
`);
}

main();
