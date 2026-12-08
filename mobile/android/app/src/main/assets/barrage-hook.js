(function () {
  if (window.__ZX_BARRAGE_HOOKED__) return;
  window.__ZX_BARRAGE_HOOKED__ = true;

  var Native = window.WebSocket;
  if (!Native) return;

  function b64(u8) {
    var s = '';
    var chunk = 0x8000;
    for (var i = 0; i < u8.length; i += chunk) {
      s += String.fromCharCode.apply(null, u8.subarray(i, i + chunk));
    }
    return btoa(s);
  }

  function report(b64s) {
    try {
      if (window.__ZX_BARRAGE__ && window.__ZX_BARRAGE__.onFrame) {
        window.__ZX_BARRAGE__.onFrame(b64s);
      }
    } catch (e) {}
  }

  function state(name, extra) {
    try {
      if (window.__ZX_BARRAGE__ && window.__ZX_BARRAGE__.onStatus) {
        var o = { state: name };
        if (extra) { for (var k in extra) { o[k] = extra[k]; } }
        window.__ZX_BARRAGE__.onStatus(JSON.stringify(o));
      }
    } catch (e) {}
  }

  function relay(data) {
    try {
      if (data instanceof ArrayBuffer) {
        report(b64(new Uint8Array(data)));
        return;
      }
      if (data && Object.prototype.toString.call(data) === '[object Blob]') {
        var fr = new FileReader();
        fr.onload = function () {
          try { report(b64(new Uint8Array(fr.result))); } catch (e) {}
        };
        fr.readAsArrayBuffer(data);
      }
      // 文本帧不是弹幕 PushFrame，忽略
    } catch (e) {}
  }

  function Wrapped(url, protocols) {
    var ws = (protocols !== undefined && protocols !== null)
      ? new Native(url, protocols)
      : new Native(url);
    try {
      if (String(url).indexOf('webcast') >= 0) {
        ws.addEventListener('message', function (ev) { relay(ev.data); });
        ws.addEventListener('open', function () { state('ws-open'); });
        ws.addEventListener('close', function () { state('ws-close'); });
        ws.addEventListener('error', function () { state('ws-error'); });
        state('ws-hooked');
      }
    } catch (e) {}
    return ws;
  }

  Wrapped.prototype = Native.prototype;
  ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) {
    try { Wrapped[k] = Native[k]; } catch (e) {}
  });

  try {
    window.WebSocket = Wrapped;
    state('hook-installed');
  } catch (e) {
    state('hook-failed', { error: String(e && e.message || e) });
  }
})();
