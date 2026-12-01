//
//  ShellBridge.swift
//  智讯云播 · iOS 壳
//
//  JS ↔ 原生 桥接。注入名必须与 public/js/app-shell.js 里读的保持一致：
//
//    发送：window.webkit.messageHandlers.zhixun.postMessage({type, ...})
//    读取：window.ZhixunShell（由 JS 侧在 iOS 上兜底模拟，见 web-shim.js）
//
//  消息类型与 Android ShellBridge.kt 完全同构，见 docs/原生壳接入说明.md §2.2。
//

import Foundation
import UIKit
import WebKit

final class ShellBridge: NSObject, WKScriptMessageHandler {

    /// 消息处理器名，和前端约定死的
    static let handlerName = "zhixun"

    private weak var webView: WKWebView?
    private weak var controller: ShellController?

    init(webView: WKWebView, controller: ShellController) {
        self.webView = webView
        self.controller = controller
        super.init()
    }

    /// 前端统一用 { type, ts, ... } 的 JSON 发消息
    func userContentController(_ userContentController: WKUserContentController,
                              didReceive message: WKScriptMessage) {
        guard message.name == ShellBridge.handlerName else { return }

        // iOS 侧 message.body 是已经解析好的字典（Android 那边是字符串，需要自己 parse）
        var body: [String: Any]
        if let dict = message.body as? [String: Any] {
            body = dict
        } else if let text = message.body as? String,
                  let data = text.data(using: .utf8),
                  let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            body = dict
        } else {
            return
        }

        let type = body["type"] as? String ?? ""

        // 所有 UIKit 操作必须在主线程
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            switch type {
            case "keepAwake":
                let on = (body["on"] as? Bool) ?? ((body["on"] as? NSNumber)?.boolValue ?? false)
                self.controller?.setKeepScreenOn(on)

            case "backgroundAudio":
                let on = (body["on"] as? Bool) ?? ((body["on"] as? NSNumber)?.boolValue ?? false)
                let title = body["title"] as? String ?? ""
                self.controller?.setBackgroundAudio(on: on, title: title)

            case "liveState":
                self.controller?.updateLiveState(body)

            case "visibility":
                // 记录前后台，便于后续埋点；目前不改行为
                break

            default:
                // 未知消息忽略 —— 保证前端加新消息时老壳不会崩
                break
            }
        }
    }
}

/// 壳对内的能力集合。抽成协议是为了让 MainViewController 之外也能复用，
/// 同时在没有 WebView 的场景（如单测/预览）能塞个假实现。
protocol ShellController: AnyObject {
    func setKeepScreenOn(_ on: Bool)
    func setBackgroundAudio(on: Bool, title: String)
    func updateLiveState(_ state: [String: Any])
}
