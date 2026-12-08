'use strict';
/**
 * 智讯云播 · 原生壳注入层（P1）
 *
 * 背景：H5 最大的短板不是功能，是「锁屏就断播」「没有桌面图标」「客户觉得这是网页」。
 * 我们不重写原生，而是在 H5 里加一层**壳适配层**：
 *
 *   1. 检测是否运行在原生壳（Android WebView / iOS WKWebView / PWA 独立窗口）
 *   2. 与壳通信（Android: window.ZhixunShell；iOS: window.webkit.messageHandlers.zhixun）
 *   3. 申请「屏幕常亮」+「后台音频保活」
 *   4. 音频播完自动续期 Wakelock（浏览器标签页失焦时 wakelock 会被回收）
 *   5. 后台播放降级：锁屏时用静音音频维持音频会话，回到前台自动恢复
 *
 * 没有壳时全部降级为浏览器能力（Wakelock API / 可见性 API），不报错。
 *
 * 移动端工程侧的接入说明见 docs/原生壳接入说明.md。
 */

(function (global) {
  const NS = 'ZX_SHELL';

  const ENV = {
    android: false,
    ios: false,
    pwa: false,
    inShell: false,
    shellVersion: '',
    shellVersionCode: 0,
  };

  let wakeLock = null;
  let keepAliveAudio = null;
  let wantAwake = false;
  let wantBackground = false;
  let lastReport = 0;

  function detect() {
    const ua = String((global.navigator && navigator.userAgent) || '');
    ENV.android = /zhixunapp|zxshell/i.test(ua) || !!global.ZhixunShell;
    ENV.ios = !!(global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.zhixun);
    ENV.inShell = ENV.android || ENV.ios;
    try {
      ENV.pwa = !!(global.matchMedia && global.matchMedia('(display-mode: standalone)').matches)
        || (global.navigator && navigator.standalone === true);
    } catch (e) { ENV.pwa = false; }
    try {
      if (global.ZhixunShell && typeof global.ZhixunShell.getVersion === 'function') {
        ENV.shellVersion = String(global.ZhixunShell.getVersion() || '');
      } else if (global.ZhixunShell && global.ZhixunShell.version) {
        ENV.shellVersion = String(global.ZhixunShell.version);
      }
      if (global.ZhixunShell && typeof global.ZhixunShell.getVersionCode === 'function') {
        const vc = Number(global.ZhixunShell.getVersionCode());
        ENV.shellVersionCode = Number.isFinite(vc) && vc > 0 ? Math.trunc(vc) : 0;
      } else if (global.ZhixunShell && global.ZhixunShell.versionCode != null) {
        const vc = Number(global.ZhixunShell.versionCode);
        ENV.shellVersionCode = Number.isFinite(vc) && vc > 0 ? Math.trunc(vc) : 0;
      }
    } catch (e) { /* 壳未就绪 */ }
    return ENV;
  }

  /** 给壳发消息；没壳返回 false，调用方据此降级 */
  function post(type, payload) {
    const body = Object.assign({ type, ts: Date.now() }, payload || {});
    try {
      if (global.ZhixunShell && typeof global.ZhixunShell.postMessage === 'function') {
        global.ZhixunShell.postMessage(JSON.stringify(body));
        return true;
      }
      if (global.webkit && global.webkit.messageHandlers && global.webkit.messageHandlers.zhixun) {
        global.webkit.messageHandlers.zhixun.postMessage(body);
        return true;
      }
    } catch (e) { /* 壳调用失败不阻断页面 */ }
    return false;
  }

  /* ---------------- 屏幕常亮 ---------------- */

  async function acquireWakeLock() {
    wantAwake = true;
    if (!global.navigator || !navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') {
      // 没有 Wakelock API：交给壳（Android 用 FLAG_KEEP_SCREEN_ON）
      post('keepAwake', { on: true });
      return { ok: false, via: 'shell', reason: '浏览器不支持 Screen Wake Lock，已请求壳保持常亮' };
    }
    if (wakeLock && !wakeLock.released) return { ok: true, via: 'wakelock', reused: true };
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
      post('keepAwake', { on: true });
      return { ok: true, via: 'wakelock' };
    } catch (e) {
      post('keepAwake', { on: true });
      return { ok: false, via: 'shell', reason: '申请常亮失败：' + e.message };
    }
  }

  function releaseWakeLock() {
    wantAwake = false;
    try { if (wakeLock && !wakeLock.released) wakeLock.release(); } catch (e) { /* ignore */ }
    wakeLock = null;
    post('keepAwake', { on: false });
  }

  /* ---------------- 后台音频保活 ---------------- */

  /**
   * 用一段极低音量的循环音频占住音频会话。
   * 原理：移动浏览器在有活跃 <audio> 时不会立刻冻结页面，
   * 锁屏后仍能继续播下一段 TTS —— 这是「锁屏不断播」的低成本解法。
   */
  function startKeepAlive() {
    wantBackground = true;
    post('backgroundAudio', { on: true });
    if (keepAliveAudio) return { ok: true, reused: true };
    try {
      // 4 秒静音 WAV（44 字节头 + 静音数据，内联生成，不额外发请求）
      const rate = 8000;
      const samples = rate * 4;
      const buf = new ArrayBuffer(44 + samples * 2);
      const dv = new DataView(buf);
      const w = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
      w(0, 'RIFF'); dv.setUint32(4, 36 + samples * 2, true); w(8, 'WAVE');
      w(12, 'fmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
      dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
      w(36, 'data'); dv.setUint32(40, samples * 2, true);
      const blob = new Blob([buf], { type: 'audio/wav' });
      const a = new Audio(URL.createObjectURL(blob));
      a.loop = true;
      a.volume = 0.001;
      a.setAttribute('playsinline', '');
      keepAliveAudio = a;
      const p = a.play();
      if (p && p.catch) p.catch(() => { /* 需要用户手势，等首播时再试 */ });
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: '后台保活启动失败：' + e.message };
    }
  }

  function stopKeepAlive() {
    wantBackground = false;
    post('backgroundAudio', { on: false });
    try { if (keepAliveAudio) { keepAliveAudio.pause(); keepAliveAudio.src = ''; } } catch (e) { /* ignore */ }
    keepAliveAudio = null;
  }

  /* ---------------- 生命周期 ---------------- */

  function bindLifecycle() {
    if (!global.document || !document.addEventListener) return;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        if (wantAwake && !wakeLock) acquireWakeLock();
        if (wantBackground && keepAliveAudio && keepAliveAudio.paused) {
          const p = keepAliveAudio.play();
          if (p && p.catch) p.catch(() => {});
        }
      }
      post('visibility', { state: document.visibilityState || '' });
    });
    global.addEventListener('pagehide', () => { if (keepAliveAudio) { try { keepAliveAudio.pause(); } catch (e) {} } });
  }

  /* ---------------- 播控状态上报（壳可以据此显示通知栏 / 浮窗） ---------------- */

  function reportLive(state) {
    const now = Date.now();
    if (now - lastReport < 800) return false;
    lastReport = now;
    return post('liveState', state || {});
  }

  let actionHandler = null;
  let resumeHandler = null;
  let micHandler = null;
  let micLevelHandler = null;
  /** 悬浮球是否真的可用：仅 Android 原生壳（window.ZhixunShell + postMessage）。
   * iOS 壳 / PWA / 普通浏览器都没有 FloatingControlService，入口不得出现。 */
  function supportsFloatingBall() {
    return !!(ENV.android && global.ZhixunShell && typeof global.ZhixunShell.postMessage === 'function');
  }

  function toggleFloating(on, text) {
    if (!supportsFloatingBall()) return false;
    return post('floatingBall', { on: !!on, text: String(text || '').slice(0, 60) });
  }

  /** 是否为支持原生桥接升级的新 Android 壳（带 getVersionCode 接口，旧壳静默忽略 startUpdate 需降级浏览器下载） */
  function canNativeUpdate() {
    return !!(ENV.android && global.ZhixunShell && typeof global.ZhixunShell.getVersionCode === 'function');
  }

  /** 触发 Android 壳原生检查更新弹窗；不支持时返回 false */
  function checkUpdate() {
    if (!canNativeUpdate()) return false;
    return post('checkUpdate', {});
  }

  /** 交由 Android 壳 DownloadManager 后台下载并调起安装；不支持时返回 false（前端降级为外链下载） */
  function startUpdate(info) {
    if (!canNativeUpdate()) return false;
    const o = info || {};
    const url = String(o.apkUrl || '').trim();
    if (!/^https?:\/\//i.test(url)) return false;
    return post('startUpdate', {
      versionCode: Math.max(0, Math.trunc(Number(o.versionCode) || 0)),
      versionName: String(o.versionName || '').trim(),
      changelog: String(o.changelog || '').trim(),
      apkUrl: url,
      forceUpdate: o.forceUpdate === true,
    });
  }

  /* ---------------- 麦克风权限诊断与主动申请 ---------------- */

  /**
   * 读壳的麦克风诊断（包名/版本/运行时权限/AppOps 状态）。
   * 只用于失败时显示给用户定位卡在哪一层，不上报服务器。
   * 旧壳没有 getMicDiagnostics 时返回 null，调用方降级为原提示。
   */
  function getMicDiagnostics() {
    try {
      if (global.ZhixunShell && typeof global.ZhixunShell.getMicDiagnostics === 'function') {
        const raw = global.ZhixunShell.getMicDiagnostics();
        const o = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return o && typeof o === 'object' ? o : null;
      }
    } catch (e) { /* 壳未就绪 */ }
    return null;
  }

  /** 诊断转一行中文，如「系统权限：已授权；AppOps：忽略；包名 com.x；版本 2.4.1(130)」 */
  function micDiagText() {
    const d = getMicDiagnostics();
    if (!d || !d.packageName) return '';
    const appOps = { allowed: '允许', ignored: '忽略', errored: '报错', default: '默认' }[d.appOpsMode] || '未知';
    return '诊断：系统权限' + (d.recordAudioGranted ? '已授权' : '未授权')
      + '，AppOps ' + appOps
      + '，包名 ' + d.packageName
      + '，版本 ' + (d.versionName || '?') + '(' + (d.versionCode || '?') + ')'
      + (d.webViewVersion ? '，WebView ' + d.webViewVersion : '');
  }

  /**
   * 进直播页时让壳在原生层主动申请一次麦克风：
   * 已授权静默，未授权弹系统框，永久拒绝由壳引导去应用设置页。
   * 没壳（浏览器/iOS）返回 false，靠 getUserMedia 自身触发。
   */
  function ensureMicPermission() {
    if (!supportsFloatingBall()) return false;
    return post('ensureMicPermission', {});
  }

  /* ---------------- 真人避让原生电平检测 ---------------- */

  /**
   * 壳是否支持原生 AudioRecord 电平检测（绕开 WebView getUserMedia）。
   * 必须探测 hasNativeMicLevel 能力方法：旧壳会静默忽略未知 postMessage，
   * 只看桥存在就发 startMicLevel 会假装已开启、实际没监听。
   */
  function supportsNativeMicLevel() {
    try {
      return !!(ENV.android && global.ZhixunShell
        && typeof global.ZhixunShell.postMessage === 'function'
        && typeof global.ZhixunShell.hasNativeMicLevel === 'function'
        && global.ZhixunShell.hasNativeMicLevel());
    } catch (e) { return false; }
  }

  /** 启动原生电平采集；电平/状态经 onMicLevel 回调（micLevel / micLevelState 事件） */
  function startMicLevel() {
    if (!supportsNativeMicLevel()) return false;
    return post('startMicLevel', {});
  }

  function stopMicLevel() {
    if (!supportsNativeMicLevel()) return false;
    return post('stopMicLevel', {});
  }

  /* ---------------- 对外 API ---------------- */

  const api = {
    ENV,
    detect,
    post,
    acquireWakeLock,
    releaseWakeLock,
    startKeepAlive,
    stopKeepAlive,
    reportLive,
    toggleFloating,
    supportsFloatingBall,
    canNativeUpdate,
    checkUpdate,
    startUpdate,
    getMicDiagnostics,
    micDiagText,
    ensureMicPermission,
    supportsNativeMicLevel,
    startMicLevel,
    stopMicLevel,
    onAction(fn) { actionHandler = typeof fn === 'function' ? fn : null; },
    onResume(fn) { resumeHandler = typeof fn === 'function' ? fn : null; },
    onMicPermission(fn) { micHandler = typeof fn === 'function' ? fn : null; },
    onMicLevel(fn) { micLevelHandler = typeof fn === 'function' ? fn : null; },
    /** 进入直播中：常亮 + 后台保活一起打开 */
    enterLive(payload) {
      const a = acquireWakeLock();
      const b = startKeepAlive();
      reportLive(Object.assign({ playing: true }, payload || {}));
      return Promise.resolve(a).then((r) => ({ wake: r, keepAlive: b, env: ENV }));
    },
    /** 退出直播 */
    exitLive() {
      releaseWakeLock();
      stopKeepAlive();
      stopMicLevel();
      reportLive({ playing: false });
      return { ok: true };
    },
    bindLifecycle,
  };

  detect();
  bindLifecycle();

  global[NS] = api;

  /**
   * 壳可以通过 window.ZX_SHELL_CALLBACK(...) 回传事件（如系统返回键）。
   * 返回值必须是字符串：壳用 evaluateJavascript 读它，
   * 'true' 表示 H5 已处理（别退出），'false' 表示交给系统。
   */
  global.ZX_SHELL_CALLBACK = function (msg) {
    try {
      const o = typeof msg === 'string' ? JSON.parse(msg) : (msg || {});
      if (o.type === 'back') {
        const handled = typeof global.__ZX_ON_BACK__ === 'function' ? !!global.__ZX_ON_BACK__() : false;
        return handled ? 'true' : 'false';
      }
      if (o.type === 'resume') {
        if (wantAwake) acquireWakeLock();
        if (typeof resumeHandler === 'function') { try { resumeHandler(); } catch (e) { /* ignore */ } }
        return 'true';
      }
      if (o.type === 'micPermission') {
        if (typeof micHandler === 'function') { try { micHandler(!!o.granted, o); } catch (e) { /* ignore */ } }
        return 'true';
      }
      if (o.type === 'micLevel' || o.type === 'micLevelState') {
        if (typeof micLevelHandler === 'function') { try { micLevelHandler(o); } catch (e) { /* ignore */ } }
        return 'true';
      }
      if (o.type === 'floatAction' && typeof actionHandler === 'function') {
        actionHandler(o.action || '', o);
        return 'true';
      }
      return 'false';
    } catch (e) { return 'false'; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
