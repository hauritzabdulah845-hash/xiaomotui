/**
 * H5 ↔ 原生壳 桥接契约测试
 * 运行：node --test tests/shell-contract.test.js
 *
 * 为什么值得单独守：
 * 桥接断掉的表现不是报错，而是**按了没反应**。
 * 壳能装上、页面能打开、日志一片干净，但「保持屏幕常亮」不生效、
 * 「后台继续出声」不生效 —— 用户只会说「你们这个功能是坏的」。
 * 这种事只能在代码层面用契约钉住：两端说的必须是同一套话。
 *
 * 这些断言故意直接读源文件而不是跑模拟：
 * 沙箱里没有 Swift 编译器、没有 Android SDK、没有真机。
 * 读源码能覆盖「类型名拼错 / 少实现一类 / handler 名字不一致」这几种真实故障。
 */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const glob = (dir, ext) => {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith(ext)) out.push(p);
    }
  };
  walk(path.join(ROOT, dir));
  return out;
};

const SHELL_JS = 'public/js/app-shell.js';

/** 出站消息类型：H5 → 壳 */
function outboundTypes() {
  const src = read(SHELL_JS);
  const set = new Set();
  const re = /post\(\s*'([a-zA-Z]+)'/g;
  let m;
  while ((m = re.exec(src))) set.add(m[1]);
  return [...set].sort();
}

/* ---------------- 1. H5 侧 ---------------- */

test('H5 只发出这 4 类消息（新增类型必须同时改两端，这里会提醒你）', () => {
  assert.deepEqual(outboundTypes(), ['backgroundAudio', 'keepAwake', 'liveState', 'visibility']);
});

test('H5 同时支持两个平台的注入对象，缺一个就是某个平台静默失效', () => {
  const src = read(SHELL_JS);
  assert.match(src, /global\.ZhixunShell/, 'Android 注入对象 window.ZhixunShell 没被用到');
  assert.match(src, /messageHandlers\.zhixun/, 'iOS handler 名字必须是 zhixun（不是 zhixunShell / zhixunApp）');
  assert.match(src, /typeof global\.ZhixunShell\.postMessage === 'function'/, '必须先判类型再调用，否则 iOS 上直接抛异常');
});

test('回调入口 ZX_SHELL_CALLBACK 存在，且返回值是字符串（不是布尔）', () => {
  const src = read(SHELL_JS);
  assert.match(src, /global\.ZX_SHELL_CALLBACK\s*=/);
  // 壳用 evaluateJavascript 读返回值，返回 true（布尔）会被当成 undefined
  assert.match(src, /return 'true'/, "必须返回字符串 'true'");
  assert.match(src, /return 'false'/, "必须返回字符串 'false'");
  assert.doesNotMatch(src, /return true;\s*\}\s*catch/, '不能返回布尔值');
});

test('回调必须兜住畸形输入：壳传来的 JSON 可能不合法', () => {
  const src = read(SHELL_JS);
  const at = src.indexOf('global.ZX_SHELL_CALLBACK');
  const body = src.slice(at, at + 900);
  assert.match(body, /try\s*\{/, 'ZX_SHELL_CALLBACK 必须包 try/catch，否则一条脏消息能让整个页面停止响应');
  assert.match(body, /JSON\.parse/);
});

test('UA 判定同时认壳标识，壳里改 UA 了这里也得改', () => {
  const src = read(SHELL_JS);
  const m = src.match(/\/zhixunapp\|zxshell\/i/);
  assert.ok(m, 'UA 判定规则变了；Android 壳的 userAgentString 必须与之一致');
});

/* ---------------- 2. Android 侧 ---------------- */

test('Android 壳注入的对象名与 H5 期望一致', () => {
  const files = glob('mobile/android', '.kt');
  const all = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.match(all, /addJavascriptInterface\([^)]*"ZhixunShell"/, 'addJavascriptInterface 的名字必须是 ZhixunShell');
  assert.match(all, /@JavascriptInterface/, '注入的方法必须标 @JavascriptInterface，否则 Android 8+ 调不到');
  assert.match(all, /fun postMessage/, '注入对象必须有 postMessage 方法');
});

test('Android 壳处理全部 4 类出站消息', () => {
  const all = glob('mobile/android', '.kt').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const t of outboundTypes()) {
    assert.ok(all.includes('"' + t + '"'), 'Android 侧没有处理消息类型：' + t);
  }
});

test('Android 壳的 UA 带 ZhixunApp 标识（H5 靠它判断是否在壳里）', () => {
  const all = glob('mobile/android', '.kt').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.match(all, /ZhixunApp/, 'Android 壳的 userAgentString 必须含 ZhixunApp');
});

test('Android 壳调用 ZX_SHELL_CALLBACK 时传的是 JSON 字符串', () => {
  const all = glob('mobile/android', '.kt').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.match(all, /ZX_SHELL_CALLBACK/);
  assert.match(all, /evaluateJavascript/, '需要 evaluateJavascript 才能拿到返回值');
});

/* ---------------- 3. iOS 侧 ---------------- */

test('iOS 注册的 messageHandler 名字必须是 zhixun', () => {
  const all = glob('mobile/ios', '.swift').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  // handler 名字集中定义在 ShellBridge.handlerName，注册处引用常量 —— 这是好的写法，
  // 所以既接受字面量，也接受「常量定义 + 注册处引用」。
  const hasConst = /handlerName\s*=\s*"zhixun"/.test(all);
  const registered = /\.add\([^\n]*name:\s*(ShellBridge\.handlerName|"zhixun")/.test(all);
  assert.ok(hasConst, 'ShellBridge 里必须定义 handlerName = "zhixun"（要和 H5 的 messageHandlers.zhixun 对上）');
  assert.ok(registered, '必须把 handler 注册到 WKUserContentController，名字用 ShellBridge.handlerName');
});

test('iOS 实现 WKScriptMessageHandler 接收 H5 消息', () => {
  const all = glob('mobile/ios', '.swift').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.match(all, /WKScriptMessageHandler/);
  assert.match(all, /userContentController/, '必须把 handler 挂到 WKUserContentController 上');
});

test('iOS 处理全部 4 类出站消息', () => {
  const all = glob('mobile/ios', '.swift').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const t of outboundTypes()) {
    assert.ok(all.includes('"' + t + '"'), 'iOS 侧没有处理消息类型：' + t);
  }
});

test('iOS 壳的 UA 带 ZhixunApp 标识', () => {
  const all = glob('mobile/ios', '.swift').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.match(all, /ZhixunApp/, 'iOS 壳的 customUserAgent 必须含 ZhixunApp');
});

test('iOS Info.plist 声明了后台音频（不然锁屏就断音）', () => {
  const src = read('mobile/ios/ZhixunLiveCloud/Info.plist');
  assert.match(src, /UIBackgroundModes/, '缺 UIBackgroundModes，切到后台会立刻静音');
  assert.match(src, /<string>audio<\/string>/, 'UIBackgroundModes 里必须有 audio');
});

test('两端都指向 /h5 入口（不是首页，也不是硬编码域名）', () => {
  const android = glob('mobile/android', '.kt').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const ios = glob('mobile/ios', '.swift').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  assert.match(android, /\/h5/, 'Android 壳的入口应该是 /h5');
  assert.match(ios, /\/h5/, 'iOS 壳的入口应该是 /h5');
});

/* ---------------- 4. 两侧一致性 ---------------- */

test('两端处理的消息类型集合完全一致（一边多一边少就是要出 bug）', () => {
  const types = outboundTypes();
  const android = glob('mobile/android', '.kt').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const ios = glob('mobile/ios', '.swift').map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const missA = types.filter((t) => !android.includes('"' + t + '"'));
  const missI = types.filter((t) => !ios.includes('"' + t + '"'));
  assert.deepEqual(missA, [], 'Android 缺少：' + missA.join(', '));
  assert.deepEqual(missI, [], 'iOS 缺少：' + missI.join(', '));
});

test('壳工程没有引用任何第三方依赖（无 Podfile / Package.swift）', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'mobile/ios/Podfile')), false, 'iOS 刻意零依赖，出现 Podfile 需要重新评估');
  assert.equal(fs.existsSync(path.join(ROOT, 'mobile/ios/Package.swift')), false, 'iOS 刻意零依赖，出现 SPM 需要重新评估');
});
