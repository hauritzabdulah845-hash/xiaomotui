# Android 发版与签名

> 目标：从「什么都没有」到「商店能收的签名包」，一条不需要问人的路径。
> 配套：`.github/workflows/android.yml`（构建）、`scripts/check-android.js`（静态自检）。

---

## 0. 一句话结论

**没签名也能构建，但签了名才能发。** 工作流已经做成「有 Secrets 就签、没有就跳过」，
所以「签名还没准备好」永远不会堵住构建。

```bash
node scripts/check-android.js          # 本地 37 项静态检查，不需要 SDK
# 推送后看 GitHub Actions → Android 构建 → Artifacts
```

---

## 1. 先搞清楚三个包的区别

| 包 | 文件名 | 能装吗 | 能上架吗 | 用途 |
|---|---|---|---|---|
| debug | `app-debug.apk` | ✅ | ❌ | 内部测试，和正式包**共存**（包名带 `.debug`） |
| release 未签名 | `app-release-unsigned.apk` | ❌ | ❌ | 构建成功但装不上，仅作编译验证 |
| release 已签名 | `app-release.apk` | ✅ | ✅ | 唯一可对外分发的 |

> **最容易踩的坑**：看到 Actions 绿了就以为能发。
> 未签名包在真机上装会报 `INSTALL_PARSE_FAILED_NO_CERTIFICATES`。
> 所以工作流里加了「验证签名确实生效」这一步 —— `apksigner verify` 过不去就是构建失败。

---

## 2. 生成签名密钥（只做一次，然后备份）

### 2.1 生成

```bash
keytool -genkeypair \
  -keystore zhixun-release.jks \
  -alias zhixun \
  -keyalg RSA -keysize 4096 \
  -validity 10000 \
  -storetype PKCS12
```

会被问到的几项，建议这样填：

| 提示 | 建议值 | 说明 |
|---|---|---|
| 密码 | **强密码，存进密码管理器** | 见下方「丢了会怎样」 |
| 姓名 | 智讯网络科技 | 会显示在证书里 |
| 组织单位 | 技术部 | |
| 组织 | Zhixun Network Technology | |
| 城市/省/国家 | 成都 / 四川 / CN | |

- `-validity 10000` 约 27 年。**Google Play 要求有效期至少到 2033 年**，所以别用默认的 90 天。
- `-keysize 4096` 比默认 2048 更稳，代价可以忽略。

### 2.2 验证生成对了

```bash
keytool -list -v -keystore zhixun-release.jks -alias zhixun | grep -E "别名|有效期|签名算法|SHA256"
```

应该看到 `SHA256withRSA`、4096 位、有效期到 2050 年之后。

### 2.3 ⚠️ 备份（这一步比生成更重要）

```bash
# 至少存三个地方：密码管理器附件 / 加密U盘 / 离线机器
cp zhixun-release.jks ~/备份/zhixun-release-$(date +%Y%m%d).jks
```

**丢签名的后果**：已上架的应用**永远无法更新**（新包签名不同，商店直接拒收，
用户也得先卸载再装，等于丢用户）。这不是「重新生成一个」能解决的。

> 如果用 Google Play App Signing（推荐），Google 保管上传密钥之外的部分，
> 但**上传密钥丢了仍然要联系 Google 走账号恢复**，流程以周计。
> 所以：备份，备份，备份。

---

## 3. 配到 GitHub Secrets（5 分钟）

### 3.1 把 keystore 转成 base64

```bash
# Linux / macOS
base64 -w0 zhixun-release.jks > keystore.b64

# macOS（base64 -w0 不认 -w 参数时）
base64 -i zhixun-release.jks | tr -d '\n' > keystore.b64

# Windows PowerShell
[Convert]::ToBase64String([IO.File]::ReadAllBytes("zhixun-release.jks")) | Set-Content keystore.b64
```

⚠️ **一定要去掉换行**（`tr -d '\n'` 或 `-w0`）。带换行的 base64 在 CI 里解出来是坏文件，
报错信息只会说「keystore 无法加载」，很难联想到是换行问题。

### 3.2 填 4 个 Secrets

仓库 → Settings → Secrets and variables → Actions → New repository secret：

| Secret 名 | 值 | 从哪来 |
|---|---|---|
| `ANDROID_KEYSTORE_BASE64` | `keystore.b64` 的全部内容 | 上一步生成 |
| `ANDROID_KEYSTORE_PASSWORD` | keystore 密码 | 生成时设的 |
| `ANDROID_KEY_ALIAS` | `zhixun` | `-alias` 参数 |
| `ANDROID_KEY_PASSWORD` | key 密码 | PKCS12 下通常与 keystore 密码相同 |

> **四个必须都填**。缺任何一个，工作流会走「跳过签名」分支并打一条 notice，
> 不会失败 —— 这是故意的，方便先跑通构建再补签名。

### 3.3 验证配好了

推一个改动到 `mobile/android/**`，然后在 Actions 日志里找：

```
判断能否签名            → ready=true
构建正式签名包          → BUILD SUCCESSFUL
验证签名确实生效        → Signer #1 certificate DN: CN=智讯网络科技, ...
```

看到 `Signer #1` 就成功了。

---

## 4. 本地构建（不想用 CI 时）

```bash
cd mobile/android

# debug
./gradlew assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk

# release（签名走环境变量）
export ZX_STORE_FILE=/绝对路径/zhixun-release.jks
export ZX_STORE_PASSWORD='你的密码'
export ZX_KEY_ALIAS=zhixun
export ZX_KEY_PASSWORD='你的密码'
./gradlew assembleRelease bundleRelease

# 不设环境变量也能构建，只是出未签名包（会提示）
./gradlew assembleRelease
```

**首次构建**要下载 Gradle 8.7（约 130MB）和 Android SDK 组件，会比较慢；
之后有缓存就快了。

---

## 5. 版本号怎么改

**只改一个地方**：`lib/version.js`

```js
const VERSION = '2.4.2';
```

然后：

```bash
node scripts/sync-version.js        # 同步到 Android（versionName + versionCode）和 iOS
node scripts/sync-version.js --check # 验证已一致
```

`versionCode` 由版本号自动算：**主 × 10000 + 次 × 100 + 修**，例如 `2.4.2 → 20402`。

> **为什么不让它手填**：手填必然出现「忘了加 1」，而商店对 versionCode 的要求是**严格递增**，
> 上传会被拒。之前就出现过服务端 2.4.1 / Android 2.4.0 / iOS 1.0.0 三处对不上的情况。
> 现在 CI 每次构建前都跑 `--check`，不一致直接失败。

---

## 6. 上架前检查清单

| # | 检查项 | 怎么确认 |
|---|---|---|
| 1 | **targetSdk 符合商店要求** | 当前 34。Google Play 每年提高要求，每年看一次 |
| 2 | **包名没变过** | `com.zhixun.livecloud`。改了就是一个新应用，用户全丢 |
| 3 | **签名证书有效期** | `keytool -list -v` 看到 2033 年之后 |
| 4 | **权限都必要** | 当前只有网络 + 前台服务。多一个权限多一份审核风险 |
| 5 | **隐私政策链接** | 商店必填。采集了设备信息就要写清楚 |
| 6 | **应用图标 512×512** | 商店要求，和 App 内图标可以不同 |
| 7 | **截图** | 手机 2–8 张，建议至少一张「直播中控」界面 |
| 8 | **32/64 位都支持** | AGP 默认就支持，但**上线前务必在 64 位真机装一次** |
| 9 | **release 包不被反编译出密钥** | 代码里不能有硬编码的 key。我们的 key 都在服务端设置里，页面不落地 |
| 10 | **混淆后桥接还能用** | `proguard-rules.pro` 已 keep `ShellBridge`。**release 包必须真机验证一次壳功能** |

第 10 条最容易被忽略：debug 包好好的，release 包一混淆，
`@JavascriptInterface` 的方法名被改了，H5 调不到 —— 表现是「装上了但屏幕不会常亮」。
所以规则里 keep 了整个 `ShellBridge` 类。

---

## 7. 常见构建失败

| 报错 | 原因 | 处理 |
|---|---|---|
| `requires Gradle 8.7 or newer` | wrapper 版本低于 AGP 要求 | `node scripts/check-android.js` 会提前报出来 |
| `INSTALL_PARSE_FAILED_NO_CERTIFICATES` | 装的是未签名包 | 配 Secrets 或本地设 `ZX_*` 环境变量 |
| `Keystore was tampered with` | base64 带换行，或密码错 | `base64 -w0` 重新导出 |
| `Version code 20401 has already been used` | versionCode 没递增 | 改 `lib/version.js` 再 `sync-version.js` |
| `Execution failed for task ':app:lintVitalRelease'` | lint 发现 release 阻断项 | 按日志修；**不要关 lint**，它拦的都是真问题 |
| `Out of memory` / 构建卡死 | Gradle 内存不足 | `gradle.properties` 里 `org.gradle.jvmargs=-Xmx2048m`，CI 上可提到 4096m |
| 混淆后壳功能失效 | proguard 没 keep 桥接 | 检查 `proguard-rules.pro` |

---

## 8. 发布到各渠道

| 渠道 | 产物 | 备注 |
|---|---|---|
| Google Play | `.aab` | 必须用 App Bundle，不接受 APK（新应用） |
| 国内应用商店（华为/小米/OPPO/vivo） | `.apk` | 各家要单独注册开发者账号，需要软著 |
| 官网/客户内部分发 | `.apk` | 客户要允许「安装未知来源应用」 |
| 企业内部分发（MDM） | `.apk` | 需要 EMM/MDM 平台推送 |

> **国内上架需要软件著作权证书**（约 30 个工作日）。这一条经常被漏，
> 建议在开发阶段就开始申请，不要等包做好了才发现要等一个月。

---

## 9. 这份文档的边界

- 没写「怎么申请 Apple 开发者账号」——那是 iOS 的事，见 `mobile/ios/README.md`
- 没写「怎么上架 Google Play」——流程会变，以官方文档为准
- 签名密钥的具体值**不应该出现在任何文档、仓库、聊天记录里**。本文只写流程。

> 最后一条很重要：**任何写进 git 的密钥都等于已泄露**，
> 哪怕后来删掉，历史记录里仍然有。所以密码只走环境变量 / Secrets。
