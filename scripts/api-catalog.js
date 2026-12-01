#!/usr/bin/env node
/**
 * 接口清单提取器 —— 从 server.js 静态读出所有对外接口，输出 Markdown 或机器可读 JSON。
 *
 * 为什么不用手写文档：
 *   手写的接口文档 100% 会跟代码脱节，而且脱节的方式是「文档里有、代码里没有」，
 *   对接方照着写完才发现 404。这个脚本直接读源码，
 *   再加一个 --check 模式：文档里列了但代码里找不到的接口，直接退出码 1。
 *
 * 用法：
 *   node scripts/api-catalog.js                 # 打印 Markdown 清单
 *   node scripts/api-catalog.js --json          # 打印 JSON（给生成 SDK / Postman 用）
 *   node scripts/api-catalog.js --check <file>  # 校验某个 md 文件里的接口都真实存在
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const SERVER = path.join(ROOT, 'server.js');

/** 从源码里抽出所有精确匹配的路由 + 正则路由 + 动作名 */
function extract(src) {
  const routes = [];
  const re = /if \(p === '(\/api\/[^']+)'(?:\s*&&\s*req\.method === '(\w+)')?/g;
  let m;
  while ((m = re.exec(src))) routes.push({ path: m[1], method: m[2] || 'ANY' });

  const regexRoutes = [];
  /**
   * 注意源码里长这样：
   *     const m = p.match(/^\/api\/action\/([^/]+)$/);
   * 也就是字符串层面是 `/^\\/api\\/action\\/([^/]+)$/`。
   * 之前用字符类去凑，把 `[^/]+` 错读成了 `([/]+)` —— 文档读起来完全变形。
   * 这里直接抓 `p.match(/.../)` 的整段，再只还原 `\/` → `/`。
   */
  const rre = /p\.match\(\/(\^.+?)\$\/\)/g;
  while ((m = rre.exec(src))) {
    const raw = m[1].replace(/\\\//g, '/').replace(/\\\./g, '.');
    regexRoutes.push({ pattern: raw + '$' });
  }

  const actionRe = /^    case '([a-zA-Z0-9]+)':/gm;
  const actions = [];
  while ((m = actionRe.exec(src))) actions.push(m[1]);

  // 下线清单：这些动作/集合仍然注册着，但对外返回 404
  const setOf = (name) => {
    const mm = src.match(new RegExp('const ' + name + ' = new Set\\(\\[([\\s\\S]*?)\\]\\)'));
    if (!mm) return [];
    return [...mm[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  };
  const offlineActions = setOf('OFFLINE_ACTIONS');
  const offlineColls = setOf('OFFLINE_COLLS');
  const adminActions = setOf('ADMIN_ONLY_ACTIONS');
  const adminColls = setOf('ADMIN_ONLY_COLLS');

  return { routes, regexRoutes, actions, offlineActions, offlineColls, adminActions, adminColls };
}

/** 每个接口属于哪一块（用来分组，比按路径字母序好读） */
function groupOf(p) {
  if (p === '/api/health') return '探活';
  if (/^\/api\/(login|register|logout|me|change-password|security\/)/.test(p)) return '认证与会话';
  if (/^\/api\/(douyin|platform-caps)/.test(p)) return '平台对接';
  if (/^\/api\/(live|voice|ai)/.test(p)) return '直播与语音';
  if (/^\/api\/(billing|ops|audit)/.test(p)) return '计费与运维';
  if (/^\/api\/platform\//.test(p)) return '平台管理（超管）';
  return '其他';
}

/** 鉴权要求：登录接口不需要，其余都要；平台接口还要超管 */
function authOf(p) {
  if (p === '/api/health' || p === '/api/login' || p === '/api/register' || p === '/api/douyin/callback') return '公开';
  if (/^\/api\/platform\//.test(p)) return '超管';
  return 'Bearer';
}

function markdown(cat) {
  const groups = new Map();
  for (const r of cat.routes) {
    const g = groupOf(r.path);
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  const order = ['探活', '认证与会话', '直播与语音', '平台对接', '计费与运维', '平台管理（超管）', '其他'];

  const lines = [];
  lines.push('# 接口清单（自动生成，勿手改）');
  lines.push('');
  lines.push('> 由 `node scripts/api-catalog.js` 从 `server.js` 直接生成，');
  lines.push('> CI 会用 `--check` 校验本文件里的每个接口都真实存在。');
  lines.push('');
  lines.push('统计：**' + cat.routes.length + '** 个精确路由 / **' + cat.regexRoutes.length + '** 个正则路由 / **'
    + cat.actions.length + '** 个业务动作（其中 **' + cat.offlineActions.length + '** 个已下线）。');
  lines.push('');

  for (const g of order) {
    const list = groups.get(g);
    if (!list || !list.length) continue;
    lines.push('## ' + g);
    lines.push('');
    lines.push('| 方法 | 路径 | 鉴权 |');
    lines.push('|---|---|---|');
    for (const r of list.sort((a, b) => a.path.localeCompare(b.path))) {
      lines.push('| ' + (r.method === 'ANY' ? 'GET/POST' : r.method) + ' | `' + r.path + '` | ' + authOf(r.path) + ' |');
    }
    lines.push('');
  }

  if (cat.regexRoutes.length) {
    lines.push('## 带参数的路由');
    lines.push('');
    // 只剥开头 ^ 和结尾 $：`[^/]` 里面也有 ^，全局替换会把它吃掉，变成读不懂的 `([/]+)`
    for (const r of cat.regexRoutes) lines.push('- `' + String(r.pattern).replace(/^\^/, '').replace(/\$$/, '') + '`');
    lines.push('');
  }

  const live = cat.actions.filter((a) => !cat.offlineActions.includes(a));
  const dead = cat.actions.filter((a) => cat.offlineActions.includes(a));
  lines.push('## 业务动作 `POST /api/action/<name>`');
  lines.push('');
  lines.push('请求体就是该动作需要的字段；响应统一 `{ code: 200, data }`。');
  lines.push('');
  lines.push('**可用（' + live.length + '）**：');
  lines.push('');
  lines.push(live.map((a) => '`' + a + '`' + (cat.adminActions.includes(a) ? '🔒' : '')).join(' · '));
  lines.push('');
  lines.push('> 🔒 = 仅管理员可执行。');
  lines.push('');
  if (dead.length) {
    lines.push('**已下线（' + dead.length + '，调用返回 404「该功能已下线」）**：');
    lines.push('');
    lines.push(dead.map((a) => '`' + a + '`').join(' · '));
    lines.push('');
  }
  return lines.join('\n');
}

function main() {
  const argv = process.argv.slice(2);
  const src = fs.readFileSync(SERVER, 'utf8');
  const cat = extract(src);

  if (argv.includes('--json')) {
    process.stdout.write(JSON.stringify(cat, null, 2) + '\n');
    return;
  }

  const ci = argv.indexOf('--check');
  if (ci >= 0) {
    const file = argv[ci + 1];
    if (!file) { console.error('用法：--check <markdown 文件>'); process.exitCode = 2; return; }
    const md = fs.readFileSync(path.isAbsolute(file) ? file : path.join(ROOT, file), 'utf8');
    const known = new Set(cat.routes.map((r) => r.path));
    const missing = [...md.matchAll(/`(\/api\/[A-Za-z0-9/_.-]+)`/g)]
      .map((m) => m[1])
      .filter((p) => !known.has(p) && !cat.regexRoutes.some((r) => r.pattern.includes(p.replace('/api/', '').split('/')[0])));
    if (missing.length) {
      console.error('✗ 文档里这些接口在 server.js 中不存在：');
      for (const p of [...new Set(missing)]) console.error('   · ' + p);
      process.exitCode = 1;
      return;
    }
    console.log('✓ 文档里的接口全部真实存在（' + cat.routes.length + ' 个精确路由）');
    return;
  }

  process.stdout.write(markdown(cat) + '\n');
}

if (require.main === module) main();

module.exports = { extract, markdown, groupOf, authOf };
