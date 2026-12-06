# APK 托管目录

把构建好的 Android APK 放到这个目录，文件名默认 `zhixun-livecloud.apk`，
即可通过 `https://<域名>/download/zhixun-livecloud.apk` 下载。

发布新版步骤：
1. GitHub Actions 构建 APK（或本地 gradle 构建），把 APK 文件传到服务器本目录
   （可覆盖同名文件；浏览器可能缓存最长 1 小时，急发可用带版本号的文件名并在后台改下载地址）。
2. 平台后台「OEM 白标品牌与商业支付 → APP 版本发布」填版本号 / versionCode / 更新说明并保存。
3. 已装旧版 APP 的用户下次启动会收到升级提示；新用户打开 `/download` 下载页安装。

APK 二进制不入库（.gitignore 已忽略 *.apk），只在服务器上存放。
