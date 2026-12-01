//
//  WebShim.swift
//  智讯云播 · iOS 壳
//
//  在 H5 加载之前注入一段脚本，把 Android 那套同步接口「模拟」出来。
//
//  为什么需要这一层：
//  ------------------------------------------------------------------
//  public/js/app-shell.js 是一个**跨平台**文件，它优先走 Android 的同步桥：
//      window.ZhixunShell.postMessage(json) / getVersion() / toast() / openExternal()
//  iOS 的 WKWebView 只有异步的 messageHandlers.zhixun.postMessage(obj)，
//  没有同步返回值（getVersion 这种要立刻拿到结果的接口没法直接映射）。
//
//  两个选择：
//    A. 改前端，让所有调用点都写两种分支 —— 前端会变脏，且每加一个能力都要改两处；
//    B. 在壳里注入一小段 JS 把 ZhixunShell 补齐 —— 前端零改动，契约只有一份。
//
//  选 B。代价是这段脚本必须在 `WKUserScript.atDocumentStart` 注入（早于页面脚本），
//  并且 getVersion 只能给一个**注入时快照**的静态值（版本号本来也不该运行时变）。
//

import Foundation
import WebKit

enum WebShim {

    /// 生成注入脚本。version / uaTag 由 ShellConfig 传进来，避免两处写死版本号。
    static func source(version: String) -> String {
        return """
        (function () {
          if (window.ZhixunShell) return;   // Android 侧已原生注入，别覆盖

          var VERSION = '\(version)';
          var pending = [];

          function send(obj) {
            try {
              if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.zhixun) {
                window.webkit.messageHandlers.zhixun.postMessage(obj);
                return true;
              }
            } catch (e) { /* 桥未就绪 */ }
            // 桥还没挂上时先排队，等 bridgeReady() 补发，避免首屏那几条状态丢失
            pending.push(obj);
            if (pending.length > 50) pending.shift();
            return false;
          }

          window.ZhixunShell = {
            // 与 Android 的 @JavascriptInterface 同名同参：收 JSON 字符串
            postMessage: function (json) {
              var o;
              try { o = typeof json === 'string' ? JSON.parse(json) : json; }
              catch (e) { return; }
              send(o || {});
            },
            // iOS 没有同步返回值，这里给注入时的快照
            getVersion: function () { return VERSION; },
            version: VERSION,
            // 壳里没实现原生 Toast 的话就用 JS 兜底（样式跟着 H5 走反而更统一）
            toast: function (msg) {
              try { console.log('[shell toast] ' + msg); } catch (e) {}
            },
            // iOS 上交给原生 openURL 更稳（能走 SFSafariViewController/系统浏览器）
            openExternal: function (url) {
              send({ type: 'openExternal', url: String(url || '') });
            }
          };

          // 桥挂载完成后把排队消息补发（H5 首帧可能在 bridge 注册前就发了 keepAwake）
          window.__ZX_SHIM_FLUSH__ = function () {
            var q = pending.slice();
            pending.length = 0;
            for (var i = 0; i < q.length; i++) send(q[i]);
          };
        })();
        """
    }

    /// 注入时机：文档开始就注入，必须早于 app-shell.js
    static func userScript(version: String) -> WKUserScript {
        WKUserScript(
            source: source(version: version),
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        )
    }

    /// JS 侧错误上报：把 window.onerror / unhandledrejection 收进原生日志，
    /// 真机出问题时不用连 Mac 也能从控制台看到原因
    static let errorHook = """
        (function () {
          function report(kind, msg, where) {
            try {
              if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.zhixun) {
                window.webkit.messageHandlers.zhixun.postMessage({
                  type: 'jsError', kind: kind, msg: String(msg || '').slice(0, 500), where: String(where || '')
                });
              }
            } catch (e) {}
          }
          window.addEventListener('error', function (e) {
            report('error', e.message, (e.filename || '') + ':' + (e.lineno || 0));
          });
          window.addEventListener('unhandledrejection', function (e) {
            var r = e.reason || {};
            report('rejection', r.message || r, '');
          });
        })();
        """
}
