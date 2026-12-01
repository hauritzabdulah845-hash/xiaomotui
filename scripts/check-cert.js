#!/usr/bin/env node
'use strict';
/**
 * 证书体检 / 续期（可放进 crontab 或 Windows 计划任务）
 *
 *   node scripts/check-cert.js                  # 只看状态
 *   node scripts/check-cert.js --json           # 机器可读，便于接监控
 *   node scripts/check-cert.js --renew          # 剩余天数 < 阈值就尝试续期
 *   node scripts/check-cert.js --renew --force  # 无条件续期
 *
 * 退出码（给监控/告警用，不要随意改）：
 *   0  正常
 *   1  需要关注（30 天内到期 / 证书链不完整 / 域名不匹配）
 *   2  严重（已过期 / 自签 / 找不到证书 / 解析失败）
 *   3  续期失败
 *
 * 续期怎么执行：
 *   优先用环境变量 CERT_RENEW_CMD 指定的命令（最灵活，云厂商 CLI 也能接），
 *   没有就依次尝试 certbot 与 acme.sh。
 *   续期成功后不需要重启：lib/https-proxy.js 每 10 分钟检查证书文件 mtime，
 *   变更即热重载（PROXY_CERT_RELOAD_MS 可调，设为 0 可关闭）。
 */

const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');
const certs = require('../lib/certs');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const out = { json: false, renew: false, force: false, domain: '', threshold: certs.THRESHOLDS.warn, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') out.json = true;
    else if (a === '--renew') out.renew = true;
    else if (a === '--force' || a === '-f') out.force = true;
    else if (a === '--domain' || a === '-d') out.domain = String(argv[++i] || '');
    else if (a === '--threshold') out.threshold = Math.max(0, Number(argv[++i]) || certs.THRESHOLDS.warn);
    else if (a === '--help' || a === '-h') out.help = true;
  }
  return out;
}

const EXIT = { ok: 0, warn: 1, fail: 2, renewFailed: 3 };

function certPaths() {
  return {
    certPath: process.env.HTTPS_CERT || path.join(ROOT, 'deploy', 'cert', 'fullchain.pem'),
    keyPath: process.env.HTTPS_KEY || path.join(ROOT, 'deploy', 'cert', 'privkey.pem'),
    acmeDir: process.env.ACME_DIR || path.join(ROOT, 'deploy', 'acme')
  };
}

/** 找一个能用的续期命令 */
function pickRenewCommand(domain) {
  const custom = String(process.env.CERT_RENEW_CMD || '').trim();
  if (custom) return { cmd: custom, shell: true, source: 'CERT_RENEW_CMD' };

  const has = (bin) => {
    const r = spawnSync(bin, ['--version'], { encoding: 'utf8' });
    return r.status === 0 || r.status === 1;
  };
  if (has('certbot')) {
    return { cmd: 'certbot renew --quiet --deploy-hook "echo renewed"', shell: true, source: 'certbot' };
  }
  if (has('acme.sh') || has('~/.acme.sh/acme.sh')) {
    const bin = has('acme.sh') ? 'acme.sh' : (process.env.HOME || '') + '/.acme.sh/acme.sh';
    return { cmd: bin + ' --renew -d ' + (domain || 'YOUR_DOMAIN') + ' --force', shell: true, source: 'acme.sh' };
  }
  return null;
}

function printHuman(r) {
  const icon = { ok: '✓', warn: '⚠', fail: '✗' };
  const head = r.status === 'ok' ? '证书正常' : (r.status === 'warn' || r.status === 'selfSigned' ? '证书需要处理' : '证书不可用');
  console.log('');
  console.log((icon[r.status === 'ok' ? 'ok' : (r.status === 'warn' || r.status === 'selfSigned' ? 'warn' : 'fail')] || '·') + ' ' + head);
  console.log('  证书文件：' + r.certPath);
  if (r.exists) {
    console.log('  主体  CN：' + (r.cn || '-'));
    console.log('  颁发者  ：' + String(r.issuer || '').replace(/\n/g, ' '));
    console.log('  有效期  ：' + r.validFrom + ' → ' + r.validTo);
    console.log('  剩余天数：' + (r.daysLeft >= 0 ? r.daysLeft + ' 天' : '已过期 ' + Math.abs(r.daysLeft) + ' 天'));
    console.log('  覆盖域名：' + (r.san.dns.join(', ') || '（无）') + (r.san.ips.length ? ' | IP ' + r.san.ips.join(', ') : ''));
    console.log('  自签/公CA：' + (r.selfSigned ? '自签' : (r.publicCa ? '公有 CA' : '未知 CA')));
    console.log('  证书链  ：' + r.chainLength + ' 张' + (r.keyMatches === false ? '（私钥不匹配！）' : ''));
  }
  if (r.problems.length) {
    console.log('  问题  ：');
    r.problems.forEach(p => console.log('    - ' + p));
  }
  if (r.advice.length) {
    console.log('  建议  ：');
    r.advice.forEach(p => console.log('    · ' + p));
  }
  console.log('');
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`用法：node scripts/check-cert.js [选项]

  --json              输出 JSON（便于接监控）
  --renew             剩余天数低于阈值时自动续期
  --force             配合 --renew：无条件续期
  --domain, -d        指定域名（acme.sh 续期需要）
  --threshold         到期告警阈值天数，默认 ${certs.THRESHOLDS.warn}
  --help, -h          显示帮助

退出码：0 正常 / 1 需关注 / 2 严重 / 3 续期失败`);
    return EXIT.ok;
  }

  const p = certPaths();
  const r = certs.inspect({ certPath: p.certPath, keyPath: p.keyPath, domain: args.domain || undefined });
  const severe = ['expired', 'selfSigned', 'missing', 'error'].includes(r.status);
  const baseCode = r.status === 'ok' ? EXIT.ok : (severe ? EXIT.fail : EXIT.warn);

  if (args.json) {
    console.log(JSON.stringify({ ok: r.status === 'ok', exitCode: baseCode, cert: r }, null, 2));
  } else {
    printHuman(r);
  }

  const needRenew = args.renew && (args.force || (r.exists && !r.selfSigned && r.daysLeft >= 0 && r.daysLeft <= args.threshold));
  if (!needRenew) return baseCode;

  const picked = pickRenewCommand(args.domain);
  if (!picked) {
    console.error('没有可用的续期命令：请设置 CERT_RENEW_CMD，或安装 certbot / acme.sh。');
    return EXIT.renewFailed;
  }
  console.log('开始续期（' + picked.source + '）：' + picked.cmd);
  const out = spawnSync(picked.cmd, { shell: true, encoding: 'utf8', timeout: 300000 });
  if (out.stdout) process.stdout.write(out.stdout);
  if (out.stderr) process.stderr.write(out.stderr);
  if (out.status !== 0) {
    console.error('续期命令执行失败，退出码 ' + out.status);
    return EXIT.renewFailed;
  }
  // 续期后再体检一次，确认真的是新证书
  const after = certs.inspect({ certPath: p.certPath, keyPath: p.keyPath, domain: args.domain || undefined });
  if (args.json) console.log(JSON.stringify({ renewed: true, cert: after }, null, 2));
  else printHuman(after);
  if (!fs.existsSync(p.certPath)) return EXIT.renewFailed;
  return after.status === 'ok' ? EXIT.ok : EXIT.warn;
}

process.exit(main());
