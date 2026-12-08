/**
 * 克隆录音改原生 + WebView 文件选择器：真机实测（APP 132）克隆「直接麦克风录音」
 * 仍被 WebView getUserMedia 拒绝（与避让同根因，系统已授权、AppOps 允许）；
 * 「点击上传素材」无反应——壳 WebChromeClient 没实现 onShowFileChooser。
 *
 * 覆盖：
 * 1. CloneRecorder：AudioRecord VOICE_RECOGNITION/16kHz/单声道/PCM16 录 WAV，
 *    base64 分片回传，电平/时长事件，无权限/占用/初始化失败明确回传。
 * 2. MainActivity：onShowFileChooser 按 accept 拉系统选择、取消回 null、多选；
 *    克隆录音未授权先申请、授权回来自动录；与权限回调共存不覆盖。
 * 3. 桥：start/stop/cancelCloneRecord 消息 + hasNativeCloneRecord 能力探测。
 * 4. app-shell（vm）：能力探测区分新旧壳；recordSample 分片拼回 dataUrl；
 *    错误/取消 reject 说清原因。
 * 5. H5：三处录音入口共用 attachSampleRecorder（原生优先、getUserMedia 兜底）。
 *
 * 未验证（需真机）：新包克隆页直接录音能录能克隆；点上传能选音频文件；
 * 营业执照/商品图/碎音频等其他 file input 一并可用。
 * 运行：node --test tests/native-clone-record-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const KT = 'mobile/android/app/src/main/java/com/zhixun/livecloud/';
const cloneRecorder = read(KT + 'CloneRecorder.kt');
const bridge = read(KT + 'ShellBridge.kt');
const main = read(KT + 'MainActivity.kt');
const shellJs = read('public/js/app-shell.js');
const h5 = read('public/js/h5.js');

test('CloneRecorder：AudioRecord 录 WAV，参数对齐克隆口径，分片回传', () => {
  assert.ok(cloneRecorder.includes('MediaRecorder.AudioSource.VOICE_RECOGNITION'));
  assert.ok(cloneRecorder.includes('SAMPLE_RATE = 16000'));
  assert.ok(cloneRecorder.includes('AudioFormat.CHANNEL_IN_MONO'));
  assert.ok(cloneRecorder.includes('AudioFormat.ENCODING_PCM_16BIT'));
  assert.ok(cloneRecorder.includes('buildWav'), 'PCM 应打包 WAV（服务端克隆接受 wav）');
  assert.ok(cloneRecorder.includes('"cloneRecordChunk"'), 'base64 应分片回传');
  assert.ok(cloneRecorder.includes('"cloneRecordDone"'));
  assert.ok(cloneRecorder.includes('"cloneRecordLevel"'), '录制中电平/时长应回传');
  assert.ok(cloneRecorder.includes('Base64.NO_WRAP'));
});

test('CloneRecorder：失败可诊断——无权限/避让占用/初始化失败/太短都明确回传', () => {
  for (const reason of ['"permission"', '"busy"', '"init_failed"', '"read_error"', '"too_short"']) {
    assert.ok(cloneRecorder.includes(reason), '应回传 reason ' + reason);
  }
  assert.ok(cloneRecorder.includes('LiveService.micRunning'), '避让占用时应明确拒绝');
  assert.ok(cloneRecorder.includes('STATE_INITIALIZED'));
  assert.ok(cloneRecorder.includes('"cancelled"'), '取消应回传 cancelled');
});

test('MainActivity：onShowFileChooser 实现——accept 过滤、多选、取消回 null', () => {
  assert.ok(main.includes('override fun onShowFileChooser'), '必须实现文件选择器，否则点上传无反应');
  assert.ok(main.includes('Intent.ACTION_OPEN_DOCUMENT'));
  assert.ok(main.includes('Intent.CATEGORY_OPENABLE'));
  assert.ok(main.includes('fileChooserParams.acceptTypes'), '应按 accept 类型过滤（audio/*/image/*）');
  assert.ok(main.includes('Intent.EXTRA_MIME_TYPES'));
  assert.ok(main.includes('MODE_OPEN_MULTIPLE'), '商品图等多选入口应支持');
  assert.ok(main.includes('FileChooserParams.parseResult'), '结果应 parseResult 回填');
  assert.ok(main.includes('filePathCallback?.onReceiveValue(null)'), '取消/覆盖时应回 null 防卡死');
  // 与既有 WebChromeClient 逻辑共存：权限转发不被覆盖
  assert.ok(main.includes('override fun onPermissionRequest'));
  assert.ok(main.includes('request.grant(request.resources)'));
});

test('桥与 MainActivity：克隆录音消息 + 能力探测 + 未授权先申请再录', () => {
  for (const t of ['"startCloneRecord"', '"stopCloneRecord"', '"cancelCloneRecord"']) {
    assert.ok(bridge.includes(t), '桥应处理 ' + t);
  }
  assert.ok(bridge.includes('fun hasNativeCloneRecord(): Boolean = true'));
  assert.ok(main.includes('fun startCloneRecord('));
  assert.ok(main.includes('pendingCloneRecord'), '未授权应申请后自动开始录');
  assert.ok(main.includes('cloneRecorder.start(pendingCloneMaxSeconds)'));
});

function loadShell(zhixunShell) {
  const messages = [];
  const sandbox = {
    console,
    navigator: { userAgent: 'Mozilla/5.0 (Linux; Android 14) ZhixunApp/2.4.1' },
    document: { addEventListener() {}, visibilityState: 'visible' },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  if (zhixunShell) {
    sandbox.ZhixunShell = Object.assign({
      postMessage: (s) => { messages.push(JSON.parse(s)); },
      getVersion: () => '2.4.1',
      getVersionCode: () => 133,
    }, zhixunShell);
  }
  vm.createContext(sandbox);
  vm.runInContext(shellJs, sandbox, { filename: 'app-shell.js' });
  return { sandbox, messages };
}

test('app-shell（vm）：能力探测区分新旧壳；旧壳 recordSample 直接 reject', async () => {
  const old = loadShell({});
  assert.equal(old.sandbox.ZX_SHELL.supportsNativeRecord(), false);
  await assert.rejects(old.sandbox.ZX_SHELL.recordSample({}),
    (e) => e.name === 'NativeMicError');

  const cur = loadShell({ hasNativeCloneRecord: () => true });
  assert.equal(cur.sandbox.ZX_SHELL.supportsNativeRecord(), true);
});

test('app-shell（vm）：recordSample 分片拼回 dataUrl，电平回调，stop 发桥消息', async () => {
  const { sandbox, messages } = loadShell({ hasNativeCloneRecord: () => true });
  const ticks = [];
  const p = sandbox.ZX_SHELL.recordSample({
    maxSeconds: 45,
    onTick: (ms, pct) => ticks.push([ms, pct]),
  });
  assert.equal(messages[0].type, 'startCloneRecord');
  assert.equal(messages[0].maxSeconds, 45);

  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({ type: 'cloneRecordState', state: 'started', source: 'native' }));
  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({ type: 'cloneRecordLevel', db: -20, pct: 74, elapsedMs: 12000 }));
  assert.deepEqual(ticks, [[12000, 74]]);

  assert.equal(sandbox.ZX_SHELL.stopRecordSample(), true);
  assert.equal(messages[1].type, 'stopCloneRecord');

  // 分片乱序到达也应按 seq 拼回
  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({ type: 'cloneRecordChunk', seq: 1, total: 2, data: 'V09S' }));
  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({ type: 'cloneRecordChunk', seq: 0, total: 2, data: 'UklGRg==' }));
  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({
    type: 'cloneRecordDone', ext: 'wav', mime: 'audio/wav', seconds: 12, bytes: 384044,
  }));
  const sample = await p;
  assert.equal(sample.dataUrl, 'data:audio/wav;base64,UklGRg==V09S');
  assert.equal(sample.ext, 'wav');
  assert.equal(sample.seconds, 12);
});

test('app-shell（vm）：录音错误/取消 reject 说清原因；重复录音拒绝', async () => {
  const { sandbox } = loadShell({ hasNativeCloneRecord: () => true });
  const p = sandbox.ZX_SHELL.recordSample({});
  await assert.rejects(sandbox.ZX_SHELL.recordSample({}),
    (e) => e.name === 'NativeMicError' && /正在录音/.test(e.message));
  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({
    type: 'cloneRecordState', state: 'error', reason: 'permission',
    message: '麦克风权限未授权，请到系统设置开启后重试',
  }));
  await assert.rejects(p, (e) => e.name === 'NativeMicError' && e.reason === 'permission' && /未授权/.test(e.message));

  const p2 = sandbox.ZX_SHELL.recordSample({});
  sandbox.ZX_SHELL.cancelRecordSample();
  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({ type: 'cloneRecordState', state: 'cancelled' }));
  await assert.rejects(p2, (e) => e.reason === 'cancelled');
});

test('H5：三处录音入口共用原生优先控制器，getUserMedia 仅作兜底', () => {
  assert.ok(h5.includes('function attachSampleRecorder('));
  assert.equal((h5.match(/(?<!function )attachSampleRecorder\(\{/g) || []).length, 3,
    '克隆新声音/替换已有/克隆弹窗三处都应接入');
  assert.ok(h5.includes('supportsNativeRecord()'), '壳内应优先原生录音');
  assert.ok(h5.includes('recordSample({'), '应经桥原生录音');
  // 兜底仍在：浏览器/旧壳 getUserMedia
  assert.ok(h5.includes('navigator.mediaDevices.getUserMedia'));
  // 上传入口仍是标准 file input，靠壳文件选择器响应
  for (const id of ['vciFile', 'repFile', 'vcFile', 'rtFileH5', 'fragFile', 'rnLicenseH5', 'spImgs']) {
    assert.ok(h5.includes(`id="${id}"`), 'file input 应保留：' + id);
  }
});
