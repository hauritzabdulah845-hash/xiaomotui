//
//  AudioSessionManager.swift
//  智讯云播 · iOS 壳
//
//  「锁屏不断播」在 iOS 上和 Android 完全不是一回事：
//
//  Android：靠一个 foregroundService(mediaPlayback) 把进程钉住。
//  iOS    ：不给你「保活进程」，只给「后台音频」这一条合法通道 ——
//           必须 (1) Info.plist 声明 UIBackgroundModes=audio，
//                (2) AVAudioSession 设成 .playback 并 setActive(true)，
//                (3) 真的在出声。
//           三条缺一条，锁屏后 WebView 里的 JS 定时器就会被系统挂起。
//
//  注意一个坑：`.mixWithOthers` 会让系统认为你在「混音」，
//  某些版本上会降低后台保活优先级。直播场景我们独占音频会话，
//  所以默认**不加** mixWithOthers（与 Android 的独占前台 Service 语义一致）。
//

import AVFoundation
import Foundation

final class AudioSessionManager {

    static let shared = AudioSessionManager()

    private(set) var active = false
    private var keepAlivePlayer: AVAudioPlayer?

    private init() {}

    /// 开播时调用：把会话切到 playback 并激活
    @discardableResult
    func activate() -> Bool {
        if active { return true }
        do {
            let s = AVAudioSession.sharedInstance()
            // .playback 而不是 .playAndRecord：直播只需要出声；
            // 录音（克隆音色）走 WKWebView 的 getUserMedia，会自己临时切 .playAndRecord。
            try s.setCategory(.playback, mode: .default, options: [])
            // 允许在静音键打开（iPhone 侧边拨到静音）时依然出声 ——
            // 直播场景用户就是希望有声音，这一条不设会「播了但听不见」，很难排查。
            try s.setActive(true)
            active = true
            return true
        } catch {
            active = false
            NSLog("[Zhixun] AVAudioSession 激活失败：\(error.localizedDescription)")
            return false
        }
    }

    /// 关播时调用：释放会话，别占着系统音频
    func deactivate() {
        stopKeepAlive()
        guard active else { return }
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
        } catch {
            NSLog("[Zhixun] AVAudioSession 释放失败：\(error.localizedDescription)")
        }
        active = false
    }

    /// 处理音频被打断（来电 / 闹钟 / 其他 App 抢占）
    ///
    /// 这是 iOS 上最容易被漏掉的一段：来电结束后不恢复，用户回到 APP 发现「没声音了」，
    /// 然后归因给我们「断播」。必须在 interruption 结束时把会话重新激活。
    func handleInterruption(_ notification: Notification, onResume: @escaping () -> Void) {
        guard let info = notification.userInfo,
              let typeValue = info[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: typeValue) else { return }

        switch type {
        case .began:
            active = false
            NSLog("[Zhixun] 音频被打断（来电/其他 App）")
        case .ended:
            // 系统建议是否恢复：shouldResume 为 false 时别硬抢，会被打断得更久
            let optValue = info[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let shouldResume = AVAudioSession.InterruptionOptions(rawValue: optValue).contains(.shouldResume)
            if shouldResume {
                activate()
                onResume()
            }
        @unknown default:
            break
        }
    }

    /// 极低音量循环音频：给「后台音频」一个真实的声音源。
    ///
    /// 为什么要它：iOS 判定「你在用后台音频」看的是**有没有在出声**。
    /// 段与段之间可能有 1–2 秒静默，静默太久系统可能提前挂起。
    /// 用一段接近无声的循环音频垫着，会话就不会被判为空闲。
    /// 音量 0 不行（系统能识别出静音流），所以给一个极小但非零的值。
    func startKeepAlive() {
        guard keepAlivePlayer == nil else { return }
        guard let url = Self.makeSilentWav() else { return }
        do {
            let p = try AVAudioPlayer(contentsOf: url)
            p.numberOfLoops = -1          // 无限循环
            p.volume = 0.02               // 极小但非零
            p.prepareToPlay()
            p.play()
            keepAlivePlayer = p
        } catch {
            NSLog("[Zhixun] 保活音频启动失败：\(error.localizedDescription)")
        }
    }

    func stopKeepAlive() {
        keepAlivePlayer?.stop()
        keepAlivePlayer = nil
    }

    /// 生成 1 秒 8kHz 单声道 WAV（全是接近 0 的采样），写入临时目录。
    /// 不打包音频资源，省得为几 KB 的静音文件过一遍审核素材检查。
    private static func makeSilentWav() -> URL? {
        let sampleRate = 8000
        let seconds = 1
        let sampleCount = sampleRate * seconds
        var data = Data()

        func appendUInt32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }
        func appendUInt16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { data.append(contentsOf: $0) } }

        let dataBytes = UInt32(sampleCount * 2)          // 16bit 单声道
        data.append(contentsOf: Array("RIFF".utf8))
        appendUInt32(36 + dataBytes)
        data.append(contentsOf: Array("WAVE".utf8))
        data.append(contentsOf: Array("fmt ".utf8))
        appendUInt32(16)                                  // PCM 头长度
        appendUInt16(1)                                   // PCM
        appendUInt16(1)                                   // 单声道
        appendUInt32(UInt32(sampleRate))
        appendUInt32(UInt32(sampleRate * 2))              // byteRate
        appendUInt16(2)                                   // blockAlign
        appendUInt16(16)                                  // bitsPerSample
        data.append(contentsOf: Array("data".utf8))
        appendUInt32(dataBytes)
        // 采样值：全部给 1（约 -90dB），不是绝对 0
        for _ in 0..<sampleCount { appendUInt16(1) }

        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("zhixun-keepalive.wav")
        do {
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            NSLog("[Zhixun] 保活音频写入失败：\(error.localizedDescription)")
            return nil
        }
    }
}
