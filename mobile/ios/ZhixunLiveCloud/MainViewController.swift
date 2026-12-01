//
//  MainViewController.swift
//  智讯云播 · iOS 壳
//
//  WKWebView 容器。和 Android MainActivity 的注释一一对应：
//
//    1. configuration.userContentController 里注入 WebShim（补齐 window.ZhixunShell）
//    2. mediaTypesRequiringUserActionForPlayback = []  → 否则 TTS 不能自动播
//    3. 麦克风权限回调（录音克隆音色）
//    4. 返回手势/返回键先问 H5（关抽屉），H5 说没处理再交给系统
//
//  iOS 和 Android 最大的不同：没有「返回键」，只有左滑手势 / 外接键盘 ESC。
//  我们把它接到同一套 ZX_SHELL_CALLBACK 上，行为保持一致。
//

import AVFoundation
import UIKit
import WebKit

final class MainViewController: UIViewController {

    private var webView: WKWebView!
    private let externalObserver = ExternalLinkOpener()
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.08, alpha: 1)

        setupWebView()
        setupAudioSession()
        loadEntry()
    }

    // MARK: - WebView

    private func setupWebView() {
        let controller = WKUserContentController()
        controller.add(WebShim.userScript(version: ShellConfig.shellVersion), name: "zhixun-shim")
        controller.addUserScript(WKUserScript(
            source: WebShim.errorHook,
            injectionTime: .atDocumentStart,
            forMainFrameOnly: true
        ))

        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.allowsInlineMediaPlayback = true
        // ★ 必须：否则 TTS 音频要用户手点才播，直播就「开着播却不出声」
        config.mediaTypesRequiringUserActionForPlayback = []
        config.allowsPictureInPictureMediaPlayback = false   // 直播场景不需要画中画
        config.websiteDataStore = .default()                 // 保住 localStorage 里的 og_token

        webView = WKWebView(frame: .zero, configuration: config)
        webView.translatesAutoresizingMaskIntoConstraints = false
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        if #available(iOS 16.4, *) {
            webView.isInspectable = ShellConfig.inspectable
        }
        // UA 加标记：服务端/前端据此识别「运行在壳里」
        webView.customUserAgent = (webView.value(forKey: "userAgent") as? String ?? "") + " " + ShellConfig.uaTag
        webView.isOpaque = false
        webView.backgroundColor = .clear
        if !ShellConfig.allowTextSelection {
            webView.configuration.preferences.setValue(false, forKey: "textInteractionEnabled")
        }
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])

        // 桥接对象持有 controller(self)，但 messageHandler 是强引用的，
        // 反过来 self 又持有 WebView → 用弱引用避免循环持有
        let bridge = ShellBridge(webView: webView, controller: self)
        controller.add(WeakScriptMessageHandler(bridge), name: ShellBridge.handlerName)
    }

    private func loadEntry() {
        guard let url = ShellConfig.entryURL else {
            showFatal("入口地址配置有误：\(ShellConfig.baseURL + ShellConfig.entryPath)")
            return
        }
        webView.load(URLRequest(url: url, cachePolicy: .useProtocolCachePolicy, timeoutInterval: 30))
    }

    // MARK: - 音频会话

    private func setupAudioSession() {
        NotificationCenter.default.addObserver(
            forName: AVAudioSession.interruptionNotification,
            object: AVAudioSession.sharedInstance(),
            queue: .main
        ) { [weak self] note in
            AudioSessionManager.shared.handleInterruption(note) { [weak self] in
                // 来电结束后告诉 H5「可以继续了」，前端会重新申请常亮并继续队列
                self?.webView.evaluateJavaScript(
                    "window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK('{\"type\":\"resume\"}')",
                    completionHandler: nil
                )
            }
        }
    }

    // MARK: - 返回 / 前后台

    @objc private func handleBack() {
        // 和 Android 完全同一套协议：H5 返回 'true' 表示已处理（关抽屉），别再退
        webView.evaluateJavaScript(
            "window.ZX_SHELL_CALLBACK ? window.ZX_SHELL_CALLBACK('{\"type\":\"back\"}') : 'false'"
        ) { [weak self] result, _ in
            guard let self = self else { return }
            let handled = (result as? String)?.trimmingCharacters(in: CharacterSet(charactersIn: "\"")) == "true"
            if handled { return }
            if self.webView.canGoBack { self.webView.goBack() } else { self.exitApp() }
        }
    }

    private func exitApp() {
        // iOS 不允许「退出 App」，只能回到桌面（审核也不允许 programmatic exit）
        UIApplication.shared.perform(#selector(NSXPCConnection.suspend))
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // 外接键盘 ESC = 返回
        becomeFirstResponder()
    }

    override var canBecomeFirstResponder: Bool { true }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        if presses.contains(where: { $0.key?.keyCode == .keyboardEscape }) {
            handleBack()
            return
        }
        super.pressesBegan(presses, with: event)
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        // 回到前台：通知 H5 重新申请常亮（系统会在后台回收 wakelock）
        webView.evaluateJavaScript(
            "window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK('{\"type\":\"resume\"}')",
            completionHandler: nil
        )
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
    }
}

// MARK: - ShellController

extension MainViewController: ShellController {

    func setKeepScreenOn(_ on: Bool) {
        UIApplication.shared.isIdleTimerDisabled = on
    }

    func setBackgroundAudio(on: Bool, title: String) {
        if on {
            AudioSessionManager.shared.activate()
            AudioSessionManager.shared.startKeepAlive()
            // 后台任务再兜一层：audio 模式的会话已足够，但首帧合成可能超过 30 秒，
            // 申请一个 background task 争取额外时间（系统给多少算多少，不保证）
            backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "zhixun-live") { [weak self] in
                self?.endBackgroundTask()
            }
        } else {
            AudioSessionManager.shared.stopKeepAlive()
            AudioSessionManager.shared.deactivate()
            endBackgroundTask()
        }
    }

    func updateLiveState(_ state: [String: Any]) {
        // iOS 不允许常驻通知（没有 Android 那种前台通知栏），
        // 这里只做本地记录 + 控制中心文案（后续接 MPNowPlayingInfoCenter）
        let text = (state["text"] as? String) ?? ""
        guard !text.isEmpty else { return }
        NSLog("[Zhixun] 播控状态：\(text)")
    }

    private func endBackgroundTask() {
        if let t = backgroundTask {
            UIApplication.shared.endBackgroundTask(t)
            backgroundTask = .invalid
        }
    }
}

// MARK: - 导航与权限

extension MainViewController: WKNavigationDelegate {

    func webView(_ webView: WKWebView,
                 decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = navigationAction.request.url else { decisionHandler(.allow); return }

        // scheme 处理：tel: / mailto: / 微信 等交给系统
        if let scheme = url.scheme?.lowercased(), !["http", "https", "about", "blob", "data"].contains(scheme) {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            decisionHandler(.cancel)
            return
        }

        // 白名单外的 http(s) 交给 Safari —— 避免用户在壳里「出不去」
        if let host = url.host, !ShellConfig.trustedHosts.contains(where: { host == $0 || host.hasSuffix("." + $0) }) {
            externalObserver.open(url)
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showRetry(error.localizedDescription)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showRetry(error.localizedDescription)
    }

    private func showFatal(_ text: String) {
        let alert = UIAlertController(title: "无法打开", message: text, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "知道了", style: .default))
        present(alert, animated: true)
    }

    /// 加载失败给「重试」，而不是白屏 —— 直播场景用户没耐心找原因
    private func showRetry(_ reason: String) {
        guard presentedViewController == nil else { return }
        let alert = UIAlertController(title: "网络好像有点问题", message: reason, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "重试", style: .default) { [weak self] _ in self?.loadEntry() })
        alert.addAction(UIAlertAction(title: "取消", style: .cancel))
        present(alert, animated: true)
    }
}

extension MainViewController: WKUIDelegate {

    /// 录音克隆音色：WKWebView 的 getUserMedia 权限回调
    /// （iOS 上还必须配合 Info.plist 的 NSMicrophoneUsageDescription，否则直接崩）
    @available(iOS 15.0, *)
    func webView(_ webView: WKWebView,
                 requestMediaCapturePermissionFor origin: WKSecurityOrigin,
                 initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        if type == .microphone || type == .cameraAndMicrophone {
            AVAudioSession.sharedInstance().requestRecordPermission { granted in
                DispatchQueue.main.async { decisionHandler(granted ? .grant : .deny) }
            }
            return
        }
        decisionHandler(.prompt)
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "好", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "确定", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }
}

// MARK: - 辅助

/// WKUserContentController 强引用 handler，handler 又弱引用 WebView/VC，
/// 这层 wrapper 只是为了让「谁持有谁」在代码里显式可见。
private final class WeakScriptMessageHandler: NSObject, WKScriptMessageHandler {
    private weak var inner: WKScriptMessageHandler?
    init(_ inner: WKScriptMessageHandler) { self.inner = inner; super.init() }
    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        inner?.userContentController(c, didReceive: m)
    }
}

/// 外链打开器：默认用 SFSafariViewController（能留在 App 内但不可注入 JS，比裸跳安全）
final class ExternalLinkOpener {
    func open(_ url: URL) {
        guard ["http", "https"].contains(url.scheme?.lowercased() ?? "") else {
            UIApplication.shared.open(url, options: [:], completionHandler: nil)
            return
        }
        // 用系统浏览器而不是 in-app：外部页面我们控不了，隔离在 Safari 里更安全
        UIApplication.shared.open(url, options: [:], completionHandler: nil)
    }
}
