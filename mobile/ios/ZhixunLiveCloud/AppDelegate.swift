//
//  AppDelegate.swift
//  智讯云播 · iOS 壳
//

import AVFoundation
import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {

        // 启动就把音频会话按直播场景配好。
        // 为什么不等到「开播」才配：iOS 要求必须在**用户手势**里首次激活，
        // 提前 setCategory 是允许的（setActive 放到开播时），
        // 这样开播那一下不会因为异步切分类而丢首句。
        do {
            try AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
        } catch {
            NSLog("[Zhixun] 初始化音频分类失败：\(error.localizedDescription)")
        }
        return true
    }

    // MARK: - UISceneSession

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
    }
}
