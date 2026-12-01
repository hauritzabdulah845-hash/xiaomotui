'use strict';
/**
 * 智讯云播 · 证书体检（零依赖）
 * ------------------------------------------------------------
 * 上线前必须回答的三个问题，这个模块只负责「读证书 + 给出判断」：
 *   1. 这张证书是不是自签的？（自签 = 浏览器红叉、抖音/微信回调验不过）
 *   2. 还有多少天到期？（Let's Encrypt 只有 90 天，忘记续期是最高频事故）
 *   3. 证书覆盖的域名和我实际用的域名一致吗？（SAN 不含域名同样报错）
 *
 * 只读文件、不联网、不签发。真正的签发交给 certbot / acme.sh / 云厂商，
 * 本模块给出「该跑什么命令」的建议，避免上线时临时翻文档。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DAY = 86400000;
/** 到期告警阈值（天） */
const THRESHOLDS = { warn: 30, critical: 7 };

/** 常见公有 CA 的 issuer 关键字，用于判定「不是自签」 */
const PUBLIC_CA_HINTS = [
  "let's encrypt", 'digicert', 'globalsign', 'sectigo', 'comodo', 'geotrust',
  'thawte', 'verisign', 'godaddy', 'entrust', 'amazon', 'google trust',
  'microsoft', 'alidns', 'aliyun', 'tencent', 'qiniu', 'trustasia', 'certum',
  'buypass', 'zerossl', 'actalis', 'secom', 'ssl.com', 'rapidssl'
];

/** 读 PEM 里的第一张证书（fullchain.pem 就是叶子在前） */
function firstCertPem(pem) {
  const m = String(pem || '').match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/);
  return m ? m[0] : '';
}

/** 数一下链里有几张证书 */
function chainLength(pem) {
  const m = String(pem || '').match(/-----BEGIN CERTIFICATE-----/g);
  return m ? m.length : 0;
}

/** 解析 SAN 里的 DNS 名与 IP */
function parseAltNames(san) {
  const dns = [], ips = [];
  String(san || '').split(/,\s*/).forEach((part) => {
    const s = part.trim();
    if (!s) return;
    const i = s.indexOf(':');
    if (i < 0) return;
    const type = s.slice(0, i).toUpperCase();
    const value = s.slice(i + 1).trim();
    if (!value) return;
    if (type === 'DNS') dns.push(value.toLowerCase());
    else if (type === 'IP ADDRESS' || type === 'IP') ips.push(value);
  });
  return { dns, ips };
}

/** subject / issuer 字符串形如 "CN=example.com\nO=Foo"，取 CN 便于显示 */
function pickCN(name) {
  const s = String(name || '');
  const m = s.match(/CN=([^\n,]+)/i);
  return m ? m[1].trim() : s.replace(/\n/g, ' ').slice(0, 80);
}

/**
 * 体检一张证书。
 * @param {{certPath?:string, keyPath?:string, domain?:string, now?:number}} opts
 * @returns {object} 结果对象，永不抛错
 */
function inspect(opts = {}) {
  const certPath = opts.certPath || path.join(__dirname, '..', 'deploy', 'cert', 'fullchain.pem');
  const keyPath = opts.keyPath || path.join(__dirname, '..', 'deploy', 'cert', 'privkey.pem');
  const now = Number(opts.now || Date.now());
  const out = {
    certPath, keyPath, exists: false, hasKey: false,
    subject: '', issuer: '', cn: '', san: { dns: [], ips: [] },
    validFrom: '', validTo: '', daysLeft: null, chainLength: 0,
    selfSigned: null, publicCa: false, keyMatches: null, fingerprint: '',
    status: 'missing', problems: [], advice: []
  };

  if (!fs.existsSync(certPath)) {
    out.problems.push('证书文件不存在：' + certPath);
    out.advice.push('本机调试可先跑 node scripts/gen-dev-cert.js 生成自签证书');
    out.advice.push('正式上线请用 Let\'s Encrypt（certbot）或云厂商签发的证书，放到 ' + certPath);
    return out;
  }

  out.exists = true;
  out.hasKey = fs.existsSync(keyPath);

  let x;
  try {
    const pem = fs.readFileSync(certPath, 'utf8');
    out.chainLength = chainLength(pem);
    x = new crypto.X509Certificate(firstCertPem(pem) || pem);
  } catch (e) {
    out.status = 'error';
    out.problems.push('证书解析失败：' + e.message);
    return out;
  }

  out.subject = x.subject;
  out.issuer = x.issuer;
  out.cn = pickCN(x.subject);
  out.fingerprint = x.fingerprint256;
  out.validFrom = new Date(x.validFrom).toISOString();
  out.validTo = new Date(x.validTo).toISOString();
  out.san = parseAltNames(x.subjectAltName);

  const validToMs = new Date(x.validTo).getTime();
  out.daysLeft = Math.floor((validToMs - now) / DAY);

  // 自签判定：issuer 与 subject 完全一致，或用自身公钥验不过自己的签名
  const sameName = String(x.subject) === String(x.issuer);
  let selfIssued = sameName;
  if (!sameName) {
    try { selfIssued = x.checkIssued(x) === true; } catch (e) { selfIssued = false; }
  }
  out.selfSigned = !!selfIssued;

  const issuerLc = String(x.issuer).toLowerCase();
  out.publicCa = PUBLIC_CA_HINTS.some(h => issuerLc.includes(h));

  // 私钥与证书是否配套（换了证书忘了换私钥是第二高频事故）
  if (out.hasKey) {
    try {
      const keyPem = fs.readFileSync(keyPath, 'utf8');
      const pubFromKey = crypto.createPublicKey(keyPem).export({ type: 'spki', format: 'pem' });
      out.keyMatches = String(pubFromKey) === String(x.publicKey.export({ type: 'spki', format: 'pem' }));
      if (!out.keyMatches) out.problems.push('私钥与证书不匹配（换了证书没换私钥？）');
    } catch (e) {
      out.keyMatches = null;
      out.problems.push('私钥读取失败：' + e.message);
    }
  } else {
    out.problems.push('私钥文件不存在：' + keyPath);
  }

  // 域名覆盖检查
  const want = String(opts.domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
  if (want) {
    const isIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(want);
    const covered = isIp
      ? out.san.ips.includes(want)
      : out.san.dns.some(d => d === want || (d.startsWith('*.') && want.endsWith(d.slice(1))));
    out.domain = want;
    out.domainCovered = covered;
    if (!covered) out.problems.push('证书不覆盖域名 ' + want + '（SAN：' + (out.san.dns.join(', ') || '无') + '）');
  }

  // 结论
  if (out.daysLeft < 0) {
    out.status = 'expired';
    out.problems.push('证书已过期 ' + Math.abs(out.daysLeft) + ' 天');
  } else if (out.selfSigned) {
    out.status = 'selfSigned';
    out.problems.push('这是自签证书，浏览器会报「不安全」，抖音/微信授权回调也会验签失败');
  } else if (out.daysLeft <= THRESHOLDS.critical) {
    out.status = 'critical';
    out.problems.push('证书 ' + out.daysLeft + ' 天后到期，需要立即续期');
  } else if (out.daysLeft <= THRESHOLDS.warn) {
    out.status = 'warn';
    out.problems.push('证书 ' + out.daysLeft + ' 天后到期，建议尽快续期');
  } else if (out.problems.length) {
    out.status = 'warn';
  } else {
    out.status = 'ok';
  }

  if (out.chainLength === 1 && !out.selfSigned) {
    out.problems.push('证书链只有 1 张，部分客户端（尤其安卓/微信）可能报「证书链不完整」');
  }

  out.advice = advice(opts, out);
  return out;
}

/** 给出续期/换证的具体命令，避免上线时现场查文档 */
function advice(opts, r) {
  const list = [];
  const domain = String(opts.domain || r.san.dns[0] || 'your-domain.com').replace(/^\*\./, '');
  const certDir = path.dirname(r.certPath);

  if (!r.exists) {
    list.push('先签发证书，任选其一：');
    list.push('  · certbot：certbot certonly --webroot -w deploy/acme -d ' + domain + '，再把 fullchain.pem / privkey.pem 拷到 ' + certDir);
    list.push('  · acme.sh：acme.sh --issue -d ' + domain + ' -w deploy/acme，安装时指定 --cert-file / --key-file');
    list.push('  · 云厂商：在控制台申请免费 DV 证书，下载 Nginx 格式后覆盖同名文件');
    return list;
  }

  if (r.selfSigned) {
    list.push('自签换成正式证书：把 CA 签发的 fullchain.pem / privkey.pem 覆盖到 ' + certDir + '，反代 10 分钟内自动热重载');
    list.push('只做内网测试时可让客户端信任它：certutil -addstore -user Root fullchain.pem');
  }
  if (r.status === 'expired' || r.status === 'critical' || r.status === 'warn') {
    list.push('续期命令：');
    list.push('  · certbot：certbot renew --deploy-hook "echo renewed"，或 node scripts/check-cert.js --renew');
    list.push('  · acme.sh：acme.sh --renew -d ' + domain + ' --force');
    list.push('续期后无需重启：反代每 10 分钟检查一次文件 mtime，变更即热重载');
  }
  if (r.keyMatches === false) {
    list.push('私钥与证书不配套：必须同时替换 privkey.pem，否则 TLS 握手失败');
  }
  if (r.daysLeft >= 0 && r.daysLeft <= THRESHOLDS.warn) {
    list.push('可加到定时任务每天检查：node scripts/check-cert.js（剩余 < 30 天会以非 0 退出码告警）');
  }
  if (!list.length) list.push('证书状态正常，保持当前续期方式即可');
  return list;
}

/**
 * 批量体检（多个域名/多套证书）
 * @param {Array<{certPath:string,keyPath:string,domain?:string}>} list
 */
function inspectAll(list = []) {
  return list.map(item => inspect(item));
}

/** 只要一句话结论，用于启动日志 / 首页告警条 */
function brief(r) {
  const map = {
    ok: '✓ 证书正常',
    warn: '⚠ 证书需要关注',
    critical: '⚠ 证书即将到期',
    expired: '✗ 证书已过期',
    selfSigned: '⚠ 使用的是自签证书',
    missing: '✗ 未找到证书',
    error: '✗ 证书解析失败'
  };
  const head = map[r.status] || r.status;
  const tail = r.exists
    ? '（' + (r.cn || '未命名') + '，' + (r.daysLeft >= 0 ? '剩余 ' + r.daysLeft + ' 天' : '已过期 ' + Math.abs(r.daysLeft) + ' 天') + '）'
    : '';
  return head + tail + (r.problems.length ? '：' + r.problems[0] : '');
}

module.exports = {
  inspect, inspectAll, brief, advice,
  parseAltNames, firstCertPem, chainLength, pickCN,
  THRESHOLDS
};
