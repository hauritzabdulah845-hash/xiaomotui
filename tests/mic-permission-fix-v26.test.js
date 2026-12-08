/**
 * 麦克风权限修复：APP versionCode 130、系统设置显示允许，点「开启避让」仍 NotAllowedError。
 * 用户补充：手机上只有一个智讯云播（排除双开/双包），其他类似软件麦克风正常
 * （排除 ROM 全局封锁），问题更像 WebView getUserMedia 链路特有。
 *
 * 本 PR（可测部分）：
 * 1. 壳诊断：ShellBridge.getMicDiagnostics 暴露包名/versionCode/checkSelfPermission/
 *    AppOps/WebView 内核版本，H5 失败提示带诊断（只显示，不上报）。
 * 2. manifest 补 MODIFY_AUDIO_SETTINGS。
 * 3. onPermissionRequest grant 全部资源（部分 ROM 对子集 grant 处理异常）。
 * 4. 进直播页经桥在原生层主动申请 RECORD_AUDIO，永久拒绝引导设置页。
 * 5. pendingAudioPermission 单槽位改队列，快速连点不互相覆盖。
 *
 * 未验证（需真机）：装新包点避让——要么直接可用，要么提示带诊断定位卡层。
 * 运行：node --test tests/mic-permission-fix-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const h5 = read('public/js/h5.js');
const shell = read('public/js/app-shell.js');
const main = read('mobile/android/app/src/main/java/com/zhixun/livecloud/MainActivity.kt');
const bridge = read('mobile/android/app/src/main/java/com/zhixun/livecloud/ShellBridge.kt');
const manifest = read('mobile/android/app/src/main/AndroidManifest.xml');

test('manifest：补 MODIFY_AUDIO_SETTINGS（部分 ROM WebView 音频采集必需）', () => {
  assert.ok(manifest.includes('android.permission.RECORD_AUDIO'));
  assert.ok(manifest.includes('android.permission.MODIFY_AUDIO_SETTINGS'));
});

test('壳：onPermissionRequest grant 全部资源，不再只 grant 音频子集', () => {
  assert.ok(main.includes('request.grant(request.resources)'), '已授权时应 grant 全部资源');
  assert.ok(main.includes('req.grant(req.resources)'), '申请回来后应 grant 全部资源');
  assert.ok(!main.includes('grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))'),
    '不应再只 grant 音频子集');
});

test('壳：pending 改队列，快速连点不覆盖；取消时出队；结果一起结算', () => {
  assert.ok(main.includes('pendingAudioPermissions = mutableListOf<PermissionRequest>()'));
  assert.ok(!main.includes('private var pendingAudioPermission: PermissionRequest?'),
    '单槽位应删除');
  assert.ok(main.includes('pendingAudioPermissions.remove(request)'), '取消应出队');
  assert.ok(main.includes('audioPermissionRequestInFlight'), '应防重复弹系统申请框');
  const result = main.slice(main.indexOf('override fun onRequestPermissionsResult'));
  assert.ok(result.includes('pending.forEach'), '队列请求应一起 grant/deny');
});

test('壳：诊断含包名/versionCode/运行时权限/AppOps/WebView 内核版本', () => {
  assert.ok(main.includes('fun micDiagnosticsJson()'));
  for (const k of ['packageName', 'versionCode', 'recordAudioGranted', 'appOpsMode',
    'shouldShowRationale', 'webViewPackage', 'webViewVersion']) {
    assert.ok(main.includes('"' + k + '"'), '诊断应含 ' + k);
  }
  assert.ok(main.includes('OPSTR_RECORD_AUDIO'), '应查 AppOps 麦克风状态');
  assert.ok(main.includes('getCurrentWebViewPackage()'), '应拿 WebView 内核版本');
  assert.ok(bridge.includes('fun getMicDiagnostics()'), '桥应暴露 getMicDiagnostics');
});

test('壳：原生层主动申请 + 永久拒绝引导设置页（只自动跳一次）', () => {
  assert.ok(main.includes('fun ensureMicPermission()'));
  assert.ok(main.includes('REQ_AUDIO_PROACTIVE'));
  assert.ok(bridge.includes('"ensureMicPermission"'), '桥应处理 ensureMicPermission 消息');
  assert.ok(main.includes('guideToMicSettings()'));
  assert.ok(main.includes('micSettingsGuided'), '引导设置页应防反复自动跳');
  assert.ok(main.includes('设置→应用→智讯云播→权限'), '引导文案应明确路径');
});

function loadShell(zhixunShell) {
  const messages = [];
  const sandbox = {
    console,
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) ZhixunApp/2.4.1' },
    document: { addEventListener() {}, visibilityState: 'visible' },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    setTimeout, clearTimeout,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (zhixunShell) {
    sandbox.ZhixunShell = Object.assign({
      postMessage: (s) => { messages.push(JSON.parse(s)); },
      getVersion: () => '2.4.1',
      getVersionCode: () => 130,
    }, zhixunShell);
  }
  vm.createContext(sandbox);
  vm.runInContext(shell, sandbox, { filename: 'app-shell.js' });
  return { api: sandbox.ZX_SHELL, messages };
}

test('app-shell（vm）：诊断文案含系统权限/AppOps/包名/版本/WebView', () => {
  const { api } = loadShell({
    getMicDiagnostics: () => JSON.stringify({
      packageName: 'com.zhixun.livecloud', versionName: '2.4.1', versionCode: 131,
      recordAudioGranted: true, appOpsMode: 'ignored', webViewVersion: '120.0.6099.43',
    }),
  });
  const t = api.micDiagText();
  assert.ok(t.includes('系统权限已授权'), t);
  assert.ok(t.includes('AppOps 忽略'), t);
  assert.ok(t.includes('com.zhixun.livecloud'), t);
  assert.ok(t.includes('2.4.1(131)'), t);
  assert.ok(t.includes('WebView 120.0.6099.43'), t);
});

test('app-shell（vm）：旧壳无诊断降级为空；ensureMicPermission 发桥消息', () => {
  const old = loadShell(null);
  assert.equal(old.api.getMicDiagnostics(), null);
  assert.equal(old.api.micDiagText(), '');
  assert.equal(old.api.ensureMicPermission(), false, '无壳不应谎称已申请');

  const cur = loadShell({ getMicDiagnostics: () => '{}' });
  assert.equal(cur.api.ensureMicPermission(), true);
  assert.equal(cur.messages[0].type, 'ensureMicPermission');
});

test('H5：权限被拒提示带诊断；进直播页主动申请一次；长提示停留更久', () => {
  assert.ok(h5.includes('window.ZX_SHELL.micDiagText()'), 'micErrText 应带壳诊断');
  assert.ok(h5.includes("e.name === 'NotAllowedError'"), '只在权限被拒时带诊断');
  assert.ok(h5.includes('window.ZX_SHELL.ensureMicPermission()'), '进直播页应主动申请');
  assert.ok(h5.includes('micEnsureAsked'), '主动申请应每会话只问一次');
  assert.ok(h5.includes('6000 : 2600'), '长提示应停留更久供看清/截图');
});
