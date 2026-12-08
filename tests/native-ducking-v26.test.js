/**
 * 真人避让改原生电平检测：真机诊断确认系统权限已授权、AppOps 允许，
 * WebView getUserMedia 仍 NotAllowedError（拒绝在 Chromium 内部）。
 * 避让只需要音量等级，改原生 AudioRecord 采集、电平经桥喂 H5，绕开 WebView。
 *
 * 覆盖：
 * 1. manifest：FOREGROUND_SERVICE_MICROPHONE + LiveService 类型 mediaPlayback|microphone。
 * 2. LiveService：AudioRecord VOICE_RECOGNITION/16kHz/单声道/PCM16、约 60ms 算 RMS/dB、
 *    静音/初始化失败/读取错误明确回传、关避让停采集。
 * 3. 桥：startMicLevel/stopMicLevel 消息 + hasNativeMicLevel 能力探测（旧壳降级）。
 * 4. app-shell/ducking（vm）：壳内优先原生源、电平触发压低、错误说清原因、
 *    无原生能力时仍走 getUserMedia 兜底。
 *
 * 未验证（需真机）：新包点避让前台说话电平动/AI 压低；切抖音前台仍避让；
 * 关避让后麦克风指示消失。
 * 运行：node --test tests/native-ducking-v26.test.js
 */
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const manifest = read('mobile/android/app/src/main/AndroidManifest.xml');
const liveService = read('mobile/android/app/src/main/java/com/zhixun/livecloud/LiveService.kt');
const bridge = read('mobile/android/app/src/main/java/com/zhixun/livecloud/ShellBridge.kt');
const main = read('mobile/android/app/src/main/java/com/zhixun/livecloud/MainActivity.kt');
const shellJs = read('public/js/app-shell.js');
const duckingJs = read('public/js/ducking.js');
const h5 = read('public/js/h5.js');

test('manifest：microphone 前台类型与权限齐全（Android 14 要求）', () => {
  assert.ok(manifest.includes('android.permission.FOREGROUND_SERVICE_MICROPHONE'));
  assert.ok(manifest.includes('android:foregroundServiceType="mediaPlayback|microphone"'));
  assert.ok(manifest.includes('android.permission.RECORD_AUDIO'));
});

test('LiveService：AudioRecord 原生采集只算电平，参数与节奏对齐 H5 口径', () => {
  assert.ok(liveService.includes('MediaRecorder.AudioSource.VOICE_RECOGNITION'));
  assert.ok(liveService.includes('val sampleRate = 16000'));
  assert.ok(liveService.includes('AudioFormat.CHANNEL_IN_MONO'));
  assert.ok(liveService.includes('AudioFormat.ENCODING_PCM_16BIT'));
  assert.ok(liveService.includes('sampleRate * 60 / 1000'), '约 60ms 一帧');
  assert.ok(liveService.includes('20 * log10(rms)'), 'dB 口径与 H5 一致');
  assert.ok(liveService.includes('FOREGROUND_SERVICE_TYPE_MICROPHONE'));
  assert.ok(liveService.includes('FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK'));
});

test('LiveService：失败可诊断——无权限/初始化失败/静音/读取错误都明确回传', () => {
  for (const reason of ['"permission"', '"init_failed"', '"read_error"']) {
    assert.ok(liveService.includes(reason), '应回传 reason ' + reason);
  }
  assert.ok(liveService.includes('.put("silent", silent)'), '持续静音应回传 silent');
  assert.ok(liveService.includes('STATE_INITIALIZED'));
  assert.ok(liveService.includes('RECORDSTATE_RECORDING'));
  assert.ok(liveService.includes('ACTION_MIC_STOP'), '关避让应停采集');
  assert.ok(liveService.includes('rec.release()'), '停采集应释放 AudioRecord');
});

test('桥与 MainActivity：start/stopMicLevel + 能力探测 + 未授权先申请再启动', () => {
  assert.ok(bridge.includes('"startMicLevel"'));
  assert.ok(bridge.includes('"stopMicLevel"'));
  assert.ok(bridge.includes('fun hasNativeMicLevel(): Boolean = true'));
  assert.ok(main.includes('fun startMicLevel()'));
  assert.ok(main.includes('fun stopMicLevel()'));
  assert.ok(main.includes('pendingMicStart'), '未授权应申请后自动启动');
  assert.ok(main.includes('LiveService.micEventListener'), '电平事件应转回 H5');
  assert.ok(main.includes('ACTION_MIC_START'));
});

function loadShellAndDucking(zhixunShell, extra) {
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
      getVersionCode: () => 132,
    }, zhixunShell);
  }
  Object.assign(sandbox, extra || {});
  vm.createContext(sandbox);
  vm.runInContext(shellJs, sandbox, { filename: 'app-shell.js' });
  vm.runInContext(duckingJs, sandbox, { filename: 'ducking.js' });
  return { sandbox, messages };
}

test('app-shell（vm）：能力探测区分新旧壳；start/stop 发桥消息；事件分发', () => {
  const old = loadShellAndDucking({});
  assert.equal(old.sandbox.ZX_SHELL.supportsNativeMicLevel(), false, '旧壳无能力方法应降级');
  assert.equal(old.sandbox.ZX_SHELL.startMicLevel(), false);

  const cur = loadShellAndDucking({ hasNativeMicLevel: () => true });
  assert.equal(cur.sandbox.ZX_SHELL.supportsNativeMicLevel(), true);
  assert.equal(cur.sandbox.ZX_SHELL.startMicLevel(), true);
  assert.equal(cur.sandbox.ZX_SHELL.stopMicLevel(), true);
  assert.deepEqual(cur.messages.map((m) => m.type), ['startMicLevel', 'stopMicLevel']);

  let got = null;
  cur.sandbox.ZX_SHELL.onMicLevel((ev) => { got = ev; });
  cur.sandbox.ZX_SHELL_CALLBACK(JSON.stringify({ type: 'micLevel', db: -20, pct: 74 }));
  assert.equal(got.db, -20);
});

test('ducking（vm）：壳内优先原生源，电平过阈值压低，stop 停采集', async () => {
  const { sandbox, messages } = loadShellAndDucking({ hasNativeMicLevel: () => true });
  const levels = [];
  const ctrl = sandbox.LiveDucking.createController({
    audioEl: { volume: 1 },
    thresholdDb: -34,
    onLevel: (lv) => levels.push(lv),
  });
  const started = ctrl.start();
  assert.equal(messages[0].type, 'startMicLevel');
  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({ type: 'micLevelState', state: 'started', source: 'native' }));
  const r = await started;
  assert.equal(r.source, 'native');
  assert.equal(ctrl.getState().source, 'native');

  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({ type: 'micLevel', db: -20, rms: 0.1, pct: 74, silent: false }));
  assert.equal(ctrl.isDucked(), true, '电平过阈值应压低');
  assert.equal(levels[levels.length - 1].source, 'native');

  ctrl.stop();
  assert.equal(messages[messages.length - 1].type, 'stopMicLevel');
  assert.equal(ctrl.isEnabled(), false);
});

test('ducking（vm）：原生启动失败把原因抛给调用方，不黑盒', async () => {
  const { sandbox } = loadShellAndDucking({ hasNativeMicLevel: () => true });
  const ctrl = sandbox.LiveDucking.createController({ audioEl: { volume: 1 } });
  const started = ctrl.start();
  sandbox.ZX_SHELL_CALLBACK(JSON.stringify({
    type: 'micLevelState', state: 'error', reason: 'permission',
    message: '麦克风权限未授权，请到系统设置开启后重试',
  }));
  await assert.rejects(started, (e) => e.name === 'NativeMicError' && /未授权/.test(e.message));
  assert.equal(ctrl.isEnabled(), false);
});

test('ducking（vm）：无原生能力仍走 getUserMedia 兜底（浏览器/旧壳）', async () => {
  let gumCalled = false;
  const { sandbox } = loadShellAndDucking({}, {
    navigator: {
      userAgent: 'Mozilla/5.0',
      mediaDevices: {
        getUserMedia: async () => {
          gumCalled = true;
          return { getTracks: () => [{ stop() {} }] };
        },
      },
    },
    AudioContext: class {
      constructor() { this.state = 'running'; }
      createMediaStreamSource() { return { connect() {} }; }
      createAnalyser() {
        return { fftSize: 1024, getByteTimeDomainData(a) { a.fill(128); } };
      }
      close() {}
    },
  });
  const ctrl = sandbox.LiveDucking.createController({ audioEl: { volume: 1 } });
  await ctrl.start();
  assert.equal(gumCalled, true);
  assert.equal(ctrl.getState().source, 'web');
  ctrl.stop();
});

test('H5：原生错误透传原因；关播停避让采集；静音有提示', () => {
  assert.ok(h5.includes("e.name === 'NativeMicError'"), 'micErrText 应透传原生错误原因');
  assert.ok(h5.includes('LIVE_WS.duckCtrl.stop()'), '关播应停避让');
  assert.ok(h5.includes('未收到声音'), '持续静音应提示');
  assert.ok(h5.includes('onError:'), '运行中中断应提示用户');
});
