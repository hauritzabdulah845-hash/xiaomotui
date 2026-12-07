package com.zhixun.livecloud

/**
 * 壳工程配置 —— 开工前只需要改这一个文件。
 */
object ShellConfig {

    /**
     * ⚠️ 服务器域名，必须是 https。构建时注入：gradle assembleDebug -PzxBaseUrl=https://你的域名
     * 不注入时是占位域名 live.example.com（装上打不开，仅用于验证能编过）。
     *
     * 允许 http 仅用于本地联调（配合 network_security_config.xml 里的白名单），
     * 生产包请务必保持 https：H5 里的麦克风录音、Service Worker 都要求安全上下文。
     */
    val BASE_URL: String = BuildConfig.ZX_BASE_URL

    /** 移动端入口路径（服务端已把 /h5 与 /app 都映射到同一个 H5） */
    const val ENTRY_PATH = "/h5"

    /** 完整入口 */
    val entryUrl: String get() = BASE_URL.trimEnd('/') + ENTRY_PATH

    /**
     * UA 里带这个标记，前端 / 服务端就能识别「运行在壳里」。
     * 前端 app-shell.js 还会读 window.ZhixunShell，两者互为兜底。
     */
    val UA_TAG: String get() = "ZhixunApp/" + BuildConfig.VERSION_NAME

    /** 壳版本，会通过 ShellBridge.getVersion() 暴露给 H5；以构建配置为准，与 versionName 保持一致 */
    val SHELL_VERSION: String get() = BuildConfig.VERSION_NAME

    /** 壳内部版本号（递增整数），会通过 ShellBridge.getVersionCode() 暴露给 H5 用于精确比对升级 */
    val SHELL_VERSION_CODE: Int get() = BuildConfig.VERSION_CODE

    /** Debug 包打开 WebView 调试（chrome://inspect 可连） */
    const val DEBUG_WEBVIEW = true

    /**
     * 允许在 WebView 内部打开的外链域名白名单。
     * 不在名单里的链接一律交给系统浏览器 —— 避免用户在壳里误入第三方页面却出不去。
     */
    val TRUSTED_HOSTS: List<String> = listOf(
        try { java.net.URI(BASE_URL).host ?: "" } catch (e: Exception) { "" }
    ).filter { it.isNotEmpty() }

    /** 是否允许长按选择文字（直播场景建议关闭，避免误触） */
    const val ALLOW_TEXT_SELECTION = false
}
