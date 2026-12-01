//
//  SceneDelegate.swift
//  智讯云播 · iOS 壳
//

import UIKit

class SceneDelegate: UIResponder, UIWindowSceneDelegate {

    var window: UIWindow?

    func scene(_ scene: UIScene,
               willConnectTo session: UISceneSession,
               options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: windowScene)
        window.rootViewController = MainViewController()
        // 直播中控是暗色调，状态栏统一用浅色文字
        window.overrideUserInterfaceStyle = .dark
        self.window = window
        window.makeKeyAndVisible()
    }

    /// 从别的 App 点链接进来（Universal Link / 自定义 scheme）
    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        guard let url = URLContexts.first?.url, let host = window?.rootViewController as? MainViewController else { return }
        _ = host  // 单入口 H5 里不需要额外路由，保留扩展点
        NSLog("[Zhixun] 外部唤起：\(url.absoluteString)")
    }
}
