//
//  ShellConfig.swift
//  智讯云播 · iOS 壳
//
//  开工前只需要改这一个文件（和 Android 的 ShellConfig.kt 一一对应）。
//
//  为什么用 Swift + 纯 UIKit 而不是 React Native / Flutter：
//  壳里跑的是我们已经做好的 H5，原生侧只需要「容器 + 后台音频 + 桥接」三件事，
//  引入跨端框架只会多一层构建链和一个团队都得更新的依赖。
//

import Foundation

enum ShellConfig {

    /// ⚠️ 改成你的正式域名，**必须是 https**。
    ///
    /// 不用 https 会有三个硬问题：
    ///   1. WKWebView 里 getUserMedia（录音克隆音色）在非安全上下文直接不可用；
    ///   2. iOS 14+ 的 App Transport Security 默认拦明文，要在 Info.plist 里开口子；
    ///   3. 上线审核会问「为什么不加密」，答不上来。
    static let baseURL = "https://live.example.com"

    /// 移动端入口（服务端把 /h5 与 /app 都映射到同一个 H5）
    static let entryPath = "/h5"

    static var entryURL: URL? {
        URL(string: baseURL.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + entryPath)
    }

    /// UA 里带这个标记，前端/服务端就能识别「运行在壳里」
    static let uaTag = "ZhixunApp/1.0.0"

    /// 壳版本，通过 `window.webkit.messageHandlers.zhixunVersion` 与 UA 暴露给 H5
    static let shellVersion = "1.0.0"

    /// 允许在 WKWebView 内部打开的主机白名单（不在名单里的交给 Safari）
    static let trustedHosts = ["live.example.com"]

    /// WebView 调试：Debug 包启用，Safari「开发 → 模拟器/设备」可直接连
    #if DEBUG
    static let inspectable = true
    #else
    static let inspectable = false
    #endif

    /// 是否允许长按选择文字（直播场景建议关闭，避免误触）
    static let allowTextSelection = false
}
