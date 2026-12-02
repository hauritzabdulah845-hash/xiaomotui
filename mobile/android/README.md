# 智讯云播 Android 壳工程

WebView 套壳，把 `/h5` 装进原生 APP，拿到 **锁屏不断播 / 桌面图标 / 通知栏 / 浮窗** 四件原生能力。
H5 侧已经是最终形态（`public/js/app-shell.js`），**本工程不需要改任何前端代码**。

> 设计说明见 `docs/原生壳接入说明.md`，这里是可直接开工的工程骨架。

---

## 一、目录结构

```
mobile/android/
├── settings.gradle
├── build.gradle                      # 顶层
├── gradle.properties
├── app/
│   ├── build.gradle
│   └── src/main/
│       ├── AndroidManifest.xml       # 权限 / 前台 Service 声明
│       ├── java/com/zhixun/livecloud/
│       │   ├── MainActivity.kt       # WebView 容器 + 桥接 + 返回键
│       │   ├── ShellBridge.kt        # JS ↔ 原生（keepAwake / backgroundAudio / liveState）
│       │   ├── LiveService.kt        # 前台 Service（锁屏保活的关键）
│       │   └── ShellConfig.kt        # 域名 / UA / 调试开关
│       └── res/
│           ├── layout/activity_main.xml
│           ├── values/strings.xml
│           ├── values/colors.xml
│           ├── values/themes.xml
│           ├── drawable/ic_notify.xml
│           └── xml/network_security_config.xml
└── README.md
```

---

## 二、开工前要改的 4 个地方

| # | 文件 | 改什么 |
|---|---|---|
| 1 | 构建参数 | 服务器域名用 `-PzxBaseUrl=https://你的域名` 注入（必须 **https**）；不传则用占位域名，装上打不开 |
| 2 | `app/build.gradle` | `applicationId` 改成正式包名（如 `com.zhixun.livecloud`） |
| 3 | `res/values/strings.xml` | APP 名称 |
| 4 | 签名 | 在 `build.gradle` 里配 `signingConfigs`（生产包必须签名，debug 包不能上线） |

---

## 三、构建

```bash
cd mobile/android
gradle assembleDebug -PzxBaseUrl=https://你的域名    # 产物 app/build/outputs/apk/debug/app-debug.apk，可直接装机测试
gradle assembleRelease -PzxBaseUrl=https://你的域名  # 需要先配签名
```

> 仓库里没有 `gradle/wrapper/gradle-wrapper.jar`（二进制不入库），
> 首次构建请用本机已装的 Gradle 8.x：`gradle wrapper` 生成后再用 `./gradlew`。
>
> **没有本地 Android 环境时**：推到 GitHub 后在 Actions 页手动运行
> 「Build Android APK」工作流（`.github/workflows/build-apk.yml`），填服务器域名，
> 构建完成后在该次运行的 Artifacts 里下载 APK。

**最低 SDK 24（Android 7.0）**，目标 SDK 34。
覆盖率参考：Android 7.0 及以上约占国内活跃设备的 98%。

---

## 四、必须验证的 8 条（对应 `docs/原生壳接入说明.md` §六）

| # | 场景 | 预期 |
|---|---|---|
| 1 | 开播后熄屏 10 分钟 | 音频继续播 |
| 2 | 开播后切微信再回来 | 播报不中断，WS 自动重连 |
| 3 | 开播时看屏幕 | 不自动锁屏 |
| 4 | 关播 | 通知栏消失、常亮释放 |
| 5 | 录音克隆音色 | 弹出麦克风授权，能录 5–30 秒 |
| 6 | 通知栏 | 显示「正在播报：xxx」 |
| 7 | 杀进程后重开 | 登录态还在 |
| 8 | 弱网切 4G | WS 断线 60 秒内自动续播 |

---

## 五、已知边界（如实记录）

1. **未接推送**：开播完成 / 余额不足的通知需要 FCM（国内需厂商通道），本骨架未做。
2. **未接离线缓存**：断网不能播已合成音频，需要 Service Worker + 音频预取。
3. **未做悬浮窗**：`ShellBridge` 里预留了 `liveState` 上报，浮窗要单独申请 `SYSTEM_ALERT_WINDOW` 并实现 `LiveFloatWindow`，本骨架先不做（容易做的过重被系统杀）。
4. **未适配平板 / 折叠屏**：WebView 会拉伸，需要单独调布局。
5. **热更新依赖服务端**：H5 天然热更新，但原生壳本身升级仍需发版。
