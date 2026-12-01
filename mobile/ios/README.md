# 智讯云播 iOS 壳工程

> WebView 容器 + 后台音频 + 原生桥接。**不重写业务**，H5（`/h5`）原样装进来。

## 一、为什么是套壳而不是原生重写

和 Android 一样的判断：我们已经有完整的 H5（4 Tab、播控、话术音色、商品素材），
iOS 侧缺的只有三件事——**容器、锁屏不断播、桌面图标**。重写一遍要 3–4 倍人力，
而且从此每次改播控逻辑都要改两遍。

套壳的额外好处：**H5 天然热更新**。服务端发版，用户下次打开就是新版，不用过审。

## 二、快速开始

```bash
# 1. 改一处配置
open ZhixunLiveCloud/ShellConfig.swift     # 改 baseURL 为你的域名（必须 https）

# 2. 打开工程（无需 pod install，零第三方依赖）
open ZhixunLiveCloud.xcodeproj

# 3. 选真机 + 你的签名 Team → Run
```

最低支持 **iOS 15.0**（`WKWebView.requestMediaCapturePermissionFor` 需要 15+）。

## 三、工程结构

```
mobile/ios/
├── ZhixunLiveCloud.xcodeproj           # 可直接打开，已配好 scheme 与 Info.plist 路径
└── ZhixunLiveCloud/
    ├── AppDelegate.swift               # 启动即配 AVAudioSession 分类
    ├── SceneDelegate.swift             # 单窗口，暗色
    ├── MainViewController.swift        # ★ WKWebView 容器 + 导航白名单 + 权限回调
    ├── ShellBridge.swift               # ★ JS → 原生消息处理（与 Android 同构）
    ├── WebShim.swift                   # ★ 注入 JS：把异步 messageHandler 包装成同步 window.ZhixunShell
    ├── AudioSessionManager.swift       # ★ 后台音频 + 打断恢复 + 保活音频
    ├── ShellConfig.swift               # 只改这一个文件
    ├── Info.plist                      # UIBackgroundModes / 麦克风用途说明
    ├── Assets.xcassets                 # AppIcon（1024 无 alpha）+ 启动背景色
    └── Base.lproj/LaunchScreen.storyboard
```

## 四、和 Android 的差异（这是最容易踩的地方）

| 能力 | Android | iOS |
|---|---|---|
| 锁屏不断播 | `foregroundService(mediaPlayback)` 钉住进程 | `UIBackgroundModes=audio` + `AVAudioSession(.playback)` + **必须真的在出声** |
| 通知栏 | 常驻通知（可显示「正在播报：xxx 段」） | **没有**常驻通知，只做本地日志 / 后续接控制中心 |
| JS 桥 | `@JavascriptInterface` 同步调用 | `WKScriptMessageHandler` 异步，同步接口靠 `WebShim` 注入模拟 |
| 返回键 | 物理/虚拟返回键 | 左滑手势 + 外接键盘 ESC，走同一套 `ZX_SHELL_CALLBACK` |
| 进程被杀 | 前台 Service 大概率存活 | 系统随时可杀，靠后台音频保活 |

### 4.1 为什么必须有「保活音频」

iOS 判定「你在使用后台音频」看的是**有没有真的在出声**。
段与段之间可能有 1–2 秒静默，静默太久系统会提前挂起 WebView，JS 定时器就停了。

`AudioSessionManager.startKeepAlive()` 用代码生成一段 1 秒 8kHz WAV（采样值全为 1，约 -90dB），
**音量 0.02 无限循环**。不用打包音频资源，也不用 0 音量（系统能识别出纯静音流）。

### 4.2 为什么是 `WebShim` 而不是改前端

`public/js/app-shell.js` 是跨平台文件，优先走 Android 的**同步**接口：
`window.ZhixunShell.postMessage(json)` / `getVersion()`。

iOS 的 `messageHandlers.zhixun.postMessage` 是**异步**的，`getVersion()` 这种要立刻拿到返回值
的接口没法直接映射。两个选择：改前端写两套分支（前端变脏，以后每加能力改两处），
或壳里注入一小段 JS 把 `ZhixunShell` 补齐（前端零改动，契约只有一份）。

选后者。代价是脚本必须 `atDocumentStart` 注入，且 `getVersion()` 只能返回注入时快照的版本号
（版本号本来也不该运行时变）。

### 4.3 音频被打断必须能恢复

来电 / 闹钟 / 其他 App 抢占音频时，iOS 会发 `AVAudioSession.interruptionNotification`。
**来电结束后不重新激活会话，用户回到 App 就是「没声音了」**，然后归因给我们「断播」。

`AudioSessionManager.handleInterruption` 在 `.ended` 且带 `.shouldResume` 时重新 `activate()`，
并回调 H5 的 `ZX_SHELL_CALLBACK('{"type":"resume"}')`。这条比看起来重要得多 —— 是真机上
最常见的「莫名断播」原因。

## 五、验收清单（真机跑，8 条）

| # | 场景 | 预期 | 怎么验证 |
|---|---|---|---|
| 1 | 开播后锁屏 10 分钟 | 音频继续播 | 锁屏后听声音；回前台看进度是否连续 |
| 2 | 开播后切微信再回来 | 播报不中断 | 切走 2 分钟再回，日志应显示 WS 自动重连 |
| 3 | 开播时看屏幕 | 不自动锁屏 | 放置 5 分钟不碰，屏幕应保持常亮 |
| 4 | 关播 | 音频会话释放 | 关播后放音乐，音量应恢复正常（不再被 `.playback` 独占） |
| 5 | 录音克隆音色 | 弹麦克风授权，能录 5–30 秒 | 首次点「录制样本」应弹系统授权框 |
| 6 | 静音键拨到静音 | **仍然出声** | 侧边拨到静音，播报应有声（`category=.playback` 的效果） |
| 7 | 杀进程后重开 | 登录态还在 | 强杀再进，不应要求重新登录（localStorage 保住） |
| 8 | 弱网切飞行模式再恢复 | 60 秒内自动续播 | 开飞行模式 30 秒再关，服务端宽限期 60 秒内应续上 |

> 第 6 条是 iOS 独有的坑：默认 `AVAudioSession` 在静音键打开时不出声，
> 用户会以为「播了但没声音」。必须在 `setCategory(.playback)`（不是 `.ambient`）。

## 六、上架前必须处理

| 项 | 说明 |
|---|---|
| Bundle ID | `ShellConfig`/工程里是 `com.zhixun.livecloud`，改成你 Apple 账号下的正式 ID |
| 签名 Team | `project.pbxproj` 里 `DEVELOPMENT_TEAM` 为空，填你的 Team ID |
| 隐私清单 | App Store 现在要求 `PrivacyInfo.xcprivacy`（麦克风 / 网络）。**本工程未加**，提交前补 |
| 审核话术 | 后台音频、麦克风都要写清用途；截图里别出现「抖音」等第三方 logo 引审核联想 |
| 域名 | `ShellConfig.baseURL` 必须是 **https** 且证书有效，否则 ATS 直接拦 |

## 七、已知边界（如实记录）

1. **没有推送**：开播完成 / 余额不足的提醒需要 APNs，本工程未接。
2. **没有控制中心播控**：`MPNowPlayingInfoCenter` / `MPRemoteCommandCenter` 未做，
   锁屏界面看不到「下一段」。Android 那边有通知栏文案，iOS 目前只有应用内日志。
3. **没有离线缓存**：断网播不了已合成音频（需要 Service Worker + 音频预取）。
4. **浮窗没有**：iOS 不允许自由悬浮窗，Android 的浮窗能力无法对应。
5. **未在真机上编译验证**：本工程按 Xcode 15 / iOS 15 API 编写，语法与工程结构已静态校验，
   但沙箱内没有 macOS/Xcode，**未经真机编译**。首次打开如果报错，大概率是签名或 Swift 版本。
6. **图标是 AI 生成的占位**：`icon-1024.png` 是 1024×1024 无 alpha 的占位图，
   正式上架建议让设计重做一版（AI 图放大到商店尺寸容易看出细节瑕疵）。
