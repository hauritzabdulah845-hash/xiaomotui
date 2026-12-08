/**
 * 平台后台左侧菜单首次加载修复回归测试（2026-12-08）
 * ─────────────────────────────────────────────────────────────
 * 背景：11 个平台页里 8 个 bind 时不触发 load，永远停在「加载中…」；
 * 审计页 bind 无条件 load，load→render→bind 无限重复请求；
 * 通用 api() 无超时、无竞态保护，旧响应可覆盖当前页。
 *
 * 覆盖：
 *   1. 静态：9 个 platform.js 页面 bind 都走 pdEnsureLoad 首次加载守卫；
 *      app.js bindAudit 改走 bindPlatformAudit（不再只 load 不绑按钮）；
 *      api() 带 AbortController 超时。
 *   2. 行为（VM 真跑 platform.js）：每个页面首次 bind 只发一次主请求，
 *      数据新鲜期内重复 bind 不再发；审计页重复 bind 不重复请求（死循环回归）；
 *      切页后旧响应回来不 render、不覆盖当前页；加载失败显示带重试按钮的错误，
 *      点重试（pdRetryLoad）能重新加载。
 *   3. api()：超时抛「请求超时」，网络失败抛人话错误，正常返回 data。
 *
 * 运行：node --test tests/platform-first-load.test.js
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const APP = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
const PLATFORM = fs.readFileSync(path.join(ROOT, 'public/js/platform.js'), 'utf8');

/* ---------------- 静态断言 ---------------- */

test('静态：9 个平台页 bind 都走首次加载守卫 pdEnsureLoad', () => {
  const pages = [
    ['bindPlatformDash', 'pdash'], ['bindPlatformOrders', 'porders'],
    ['bindPlatformBilling', 'pbilling'], ['bindPlatformAnn', 'announce'],
    ['bindPlatformAudit', 'audit'], ['bindPlatformAdmins', 'padmins'],
    ['bindPlatformSessions', 'psessions'], ['bindPlatformOps', 'pops'],
    ['bindPlatformAnalytics', 'analytics'],
  ];
  for (const [fn, key] of pages) {
    const start = PLATFORM.indexOf('function ' + fn + '()');
    assert.ok(start >= 0, fn + ' 应存在');
    const body = PLATFORM.slice(start, PLATFORM.indexOf('\nfunction ', start + 10));
    assert.match(body, new RegExp("pdEnsureLoad\\('" + key + "'"), fn + ' 应调用 pdEnsureLoad(' + key + ')');
  }
});

test('静态：审计入口不再只 load 不绑按钮（死循环根源）', () => {
  assert.match(APP, /function bindAudit\(\) \{ bindPlatformAudit\(\); \}/);
  assert.doesNotMatch(APP, /function bindAudit\(\) \{ loadPlatformAudit\(\); \}/);
});

test('静态：api() 带 AbortController 超时与人话错误', () => {
  assert.match(APP, /async function api\(url, method, data, opts\)/);
  assert.match(APP, /new AbortController\(\)/);
  assert.match(APP, /请求超时/);
  assert.match(APP, /verb === 'GET' \? 30000 : 120000/);
});

test('静态：load 完成 render/报错前都过 pdIsCurrent 竞态守卫', () => {
  const loaders = ['loadPlatformDash', 'loadPlatformOrders', 'loadPlatformBilling',
    'loadPlatformAnn', 'loadPlatformAudit', 'loadPlatformAdmins',
    'loadPlatformSessions', 'loadPlatformOps', 'loadPlatformAnalytics'];
  for (const fn of loaders) {
    const start = PLATFORM.indexOf('async function ' + fn + '(');
    assert.ok(start >= 0, fn + ' 应存在');
    const body = PLATFORM.slice(start, PLATFORM.indexOf('\nasync function ', start + 10) > 0
      ? PLATFORM.indexOf('\nasync function ', start + 10) : PLATFORM.indexOf('\nfunction ', start + 10));
    assert.match(body, /pdTrackLoad\(/, fn + ' 应登记在途请求');
    assert.match(body, /pdIsCurrent\(/, fn + ' render 前应过竞态守卫');
    assert.match(body, /pdLoadErrorHTML\(/, fn + ' 失败应显示带重试的错误');
  }
});

/* ---------------- VM 行为测试 ---------------- */

function makeSandbox(apiImpl) {
  const calls = [];
  const content = { innerHTML: '' };
  const sandbox = {
    console, URLSearchParams, Date, Math, JSON, Promise, setTimeout, clearTimeout,
    CURRENT: 'pdash',
    CTX: { authz: { isOwner: true, perms: [] } },
    USER: null,
    PLATFORM: { tenants: [] },
    TOKEN: 'test-token',
    isPlatform: () => true,
    navigate: () => {},
    esc: (v) => String(v == null ? '' : v),
    cut: (v, n) => String(v || '').slice(0, n),
    toast: () => {},
    confirm: () => true,
    openForm: () => {}, openModal: () => {}, closeModal: () => {},
    F: (k, l, t, o, full) => ({ k, l, t, o, full }),
    enterTenant: () => {},
    $: (s) => (s === '#content' ? content : null),
    document: {
      querySelectorAll: () => [],
      addEventListener: () => {},
      createElement: () => ({ click() {}, remove() {} }),
      body: { appendChild() {} },
    },
    api: async (url, method, data) => { calls.push(url); return apiImpl(url, method, data); },
    __renderCalls: 0,
    __content: content,
    __calls: calls,
  };
  sandbox.render = () => { sandbox.__renderCalls += 1; };
  vm.createContext(sandbox);
  vm.runInContext(PLATFORM + `
    ;globalThis.__x = { PD, pdEnsureLoad, pdRetryLoad, pdLoadState,
      bindPlatformDash, bindPlatformOrders, bindPlatformBilling, bindPlatformAnn,
      bindPlatformAudit, bindPlatformAdmins, bindPlatformSessions, bindPlatformOps,
      bindPlatformAnalytics, loadPlatformOrders };`, sandbox, { filename: 'platform.js' });
  return sandbox;
}

const flush = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const countCalls = (sb, prefix) => sb.__calls.filter((u) => u.startsWith(prefix)).length;

const PAGES = [
  // [页面 id, bind 名, 主接口前缀]
  ['pdash', 'bindPlatformDash', '/api/platform/dashboard'],
  ['porders', 'bindPlatformOrders', '/api/platform/orders'],
  ['pbilling', 'bindPlatformBilling', '/api/platform/billing'],
  ['announce', 'bindPlatformAnn', '/api/platform/announcements'],
  ['audit', 'bindPlatformAudit', '/api/audit'],
  ['padmins', 'bindPlatformAdmins', '/api/platform/admins'],
  ['psessions', 'bindPlatformSessions', '/api/platform/sessions'],
  ['pops', 'bindPlatformOps', '/api/platform/ops'],
  ['analytics', 'bindPlatformAnalytics', '/api/platform/analytics'],
];

for (const [page, bind, prefix] of PAGES) {
  test(`行为：${page} 首次 bind 只发一次请求，重复 bind 不重复发`, async () => {
    const sb = makeSandbox(async (url) => {
      if (url.startsWith('/api/platform/overview')) return { tenants: [] };
      if (url.startsWith('/api/platform/register-switch')) return {};
      return { items: [], totals: {} };
    });
    sb.CURRENT = page;
    sb.__x[bind]();
    sb.__x[bind](); // 在途期间重复 bind（render→bind 场景）不能再发
    await flush();
    assert.equal(countCalls(sb, prefix), 1, page + ' 主接口应只请求一次，实际 calls=' + sb.__calls.join(','));
    sb.__x[bind](); // 数据新鲜期内再 bind 也不发
    await flush();
    assert.equal(countCalls(sb, prefix), 1, page + ' 新鲜期内重复 bind 不应再请求');
    assert.ok(sb.__renderCalls >= 1, page + ' 加载完成应 render');
  });
}

test('行为：切页后旧响应回来不 render、不覆盖当前页（竞态）', async () => {
  let resolveOrders;
  const sb = makeSandbox(async (url) => {
    if (url.startsWith('/api/platform/overview')) return { tenants: [] };
    if (url.startsWith('/api/platform/orders')) return new Promise((r) => { resolveOrders = r; });
    return {};
  });
  sb.CURRENT = 'porders';
  sb.__x.bindPlatformOrders();
  await flush();
  assert.equal(countCalls(sb, '/api/platform/orders'), 1);
  sb.CURRENT = 'pbilling'; // 用户已切走
  resolveOrders({ items: [], summary: {} });
  await flush();
  assert.equal(sb.__renderCalls, 0, '旧页面响应不应触发 render 覆盖当前页');
  assert.ok(sb.__x.PD.orders.data, '数据仍应进缓存，切回来能直接看');
});

test('行为：加载失败显示带重试按钮的错误，重试能重新加载', async () => {
  let fail = true;
  const sb = makeSandbox(async () => {
    if (fail) throw new Error('请求超时（30 秒无响应）');
    return { items: [], roles: [], allPerms: [], permLabels: {} };
  });
  sb.CURRENT = 'padmins';
  sb.__x.bindPlatformAdmins();
  await flush();
  assert.match(sb.__content.innerHTML, /加载失败/);
  assert.match(sb.__content.innerHTML, /data-pd-retry="padmins"/);
  fail = false;
  await sb.__x.pdRetryLoad('padmins');
  await flush();
  assert.equal(countCalls(sb, '/api/platform/admins'), 2, '重试应再发一次请求');
  assert.ok(sb.__x.PD.admins.data, '重试成功后数据应进缓存');
});

/* ---------------- api() 超时/错误 ---------------- */

function extractFn(src, name) {
  const start = src.indexOf('async function ' + name + '(');
  assert.ok(start >= 0, name + ' 应存在');
  let depth = 0;
  for (let i = src.indexOf('{', start); i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}' && --depth === 0) return src.slice(start, i + 1);
  }
  throw new Error('extract failed: ' + name);
}

function makeApi(fetchImpl) {
  const code = extractFn(APP, 'api');
  return new Function('fetch', 'TOKEN', 'localStorage', 'renderLogin', 'renderForceChange', 'maybeQuotaGuide',
    code + '; return api;')(
    fetchImpl, 'tok',
    { removeItem() {} }, () => {}, () => {}, () => {});
}

test('api()：超时抛「请求超时」而不是无限挂起', async () => {
  const api = makeApi((url, opts) => new Promise((_, rej) => {
    opts.signal.addEventListener('abort', () => {
      const e = new Error('aborted'); e.name = 'AbortError'; rej(e);
    });
  }));
  await assert.rejects(() => api('/api/platform/ops', 'GET', null, { timeoutMs: 20 }), /请求超时/);
});

test('api()：网络失败抛人话错误；正常返回 data', async () => {
  const bad = makeApi(async () => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(() => bad('/api/platform/ops'), /网络请求失败/);
  const ok = makeApi(async () => ({ json: async () => ({ code: 200, data: { hello: 1 } }) }));
  assert.deepEqual(await ok('/api/platform/ops'), { hello: 1 });
});
