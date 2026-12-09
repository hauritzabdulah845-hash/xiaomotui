package com.zhixun.livecloud

import android.Manifest
import android.app.AppOpsManager
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.view.WindowManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import org.json.JSONObject
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

/**
 * H5 容器：把 /h5 装进 WebView，并接上壳能力。
 *
 * 关键点（对应 docs/原生壳接入说明.md）：
 *   1. domStorageEnabled = true  → 否则 og_token 存不住，每次都要重新登录
 *   2. mediaPlaybackRequiresUserGesture = false → 否则 TTS 不能自动播
 *   3. onPermissionRequest 放行麦克风 → 录音克隆音色要用
 *   4. 返回键先问 H5（关抽屉），H5 说没处理再交给系统
 */
class MainActivity : AppCompatActivity() {

    private lateinit var web: WebView
    // WebView 麦克风请求队列：快速连点/多处同时 getUserMedia 时逐个 grant/deny，
    // 不再用单槽位互相覆盖（覆盖会让先到的请求永远等不到结果）。
    private val pendingAudioPermissions = mutableListOf<PermissionRequest>()
    private var audioPermissionRequestInFlight = false
    private var micSettingsGuided = false
    // 点「开启避让」时权限未授：先申请，授权回来自动启动原生电平采集
    private var pendingMicStart = false
    // 克隆原生录音：权限未授时先申请，授权回来自动开始录
    private var pendingCloneRecord = false
    private var pendingCloneMaxSeconds = 45
    private val cloneRecorder by lazy {
        CloneRecorder(this) { payload ->
            runOnUiThread {
                web.evaluateJavascript(
                    "window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK(" +
                        JSONObject.quote(payload.toString()) + ")",
                    null
                )
            }
        }
    }
    // 客户端弹幕采集：隐藏 WebView 打开直播间，旁听页面自身的 WSS 帧
    private val deviceBarrage by lazy {
        DeviceBarrageCollector(this) { state ->
            sendToH5(state.toString())
        }
    }
    // H5 file input 的回调：onShowFileChooser 存下，onActivityResult 回填/取消
    private var filePathCallback: ValueCallback<Array<Uri>>? = null
    private var floatActionReceiver: BroadcastReceiver? = null
    private var pendingFloatText: String? = null

    private val REQ_AUDIO = 2001
    private val REQ_OVERLAY = 2003
    private val REQ_AUDIO_PROACTIVE = 2004
    private val REQ_FILE_CHOOSER = 2005

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        web = findViewById(R.id.web)

        web.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true          // ★ 必须：localStorage 存 token
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false   // ★ 必须：TTS 自动播放
            allowFileAccess = false
            allowContentAccess = false
            loadWithOverviewMode = true
            useWideViewPort = true
            setSupportZoom(false)
            builtInZoomControls = false
            textZoom = 100
            userAgentString = userAgentString + " " + ShellConfig.UA_TAG
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            web.settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
        }
        if (ShellConfig.DEBUG_WEBVIEW && BuildConfig.DEBUG) {
            WebView.setWebContentsDebuggingEnabled(true)
        }

        web.isLongClickable = ShellConfig.ALLOW_TEXT_SELECTION
        web.setOnLongClickListener { !ShellConfig.ALLOW_TEXT_SELECTION }

        // JS 桥：注入名必须与 public/js/app-shell.js 里读的 window.ZhixunShell 一致
        val bridge = ShellBridge(this) { state ->
            // 播控状态 → 刷新通知栏
            val text = state.optString("text")
            if (text.isNotBlank()) {
                LiveService.updateText(text)
                startService(Intent(this, LiveService::class.java).apply {
                    action = LiveService.ACTION_UPDATE
                })
            }
        }
        web.addJavascriptInterface(bridge, "ZhixunShell")

        // 原生电平/状态事件 → H5（ZX_SHELL_CALLBACK 按 type 分发 micLevel/micLevelState）
        LiveService.micEventListener = { payload ->
            runOnUiThread {
                web.evaluateJavascript(
                    "window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK(" +
                        JSONObject.quote(payload.toString()) + ")",
                    null
                )
            }
        }

        web.webViewClient = object : WebViewClient() {
            /** 白名单外的链接交给系统浏览器，避免用户在壳里「出不去」 */
            override fun shouldOverrideUrlLoading(v: WebView, req: WebResourceRequest): Boolean {
                val host = req.url.host ?: return false
                return if (ShellConfig.TRUSTED_HOSTS.any { host == it || host.endsWith(".$it") }) {
                    false
                } else {
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, req.url))
                    } catch (e: Exception) { /* 没有浏览器 */ }
                    true
                }
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            /** 录音克隆音色/真人避让：把 WebView 的麦克风请求接到系统权限 */
            override fun onPermissionRequest(request: PermissionRequest) {
                val wantsAudio = request.resources.any { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
                if (!wantsAudio) { request.deny(); return }

                if (micGranted()) {
                    // grant 请求的全部资源：部分 ROM 对只 grant 子集处理异常，会仍报 NotAllowedError
                    request.grant(request.resources)
                } else {
                    if (!pendingAudioPermissions.contains(request)) pendingAudioPermissions.add(request)
                    if (!audioPermissionRequestInFlight) {
                        audioPermissionRequestInFlight = true
                        ActivityCompat.requestPermissions(
                            this@MainActivity,
                            arrayOf(Manifest.permission.RECORD_AUDIO),
                            REQ_AUDIO
                        )
                    }
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                pendingAudioPermissions.remove(request)
            }

            /**
             * H5 file input（克隆上传样本/营业执照/商品图/碎音频等）：
             * 不实现这个回调，WebView 里点上传按钮毫无反应（真机实测）。
             * 按 accept 类型拉系统文件选择，选完回传 Uri 列表，取消回传 null。
             */
            override fun onShowFileChooser(
                webView: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                // 上一次还没结算的回调先取消，避免 H5 侧 file input 卡死
                this@MainActivity.filePathCallback?.onReceiveValue(null)
                this@MainActivity.filePathCallback = filePathCallback
                val acceptTypes = fileChooserParams.acceptTypes
                    .map { it.trim() }.filter { it.isNotEmpty() }
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    // 单一类型（如 audio/*、image/*）直接作 type；多类型用 EXTRA_MIME_TYPES 过滤
                    type = if (acceptTypes.size == 1) acceptTypes[0] else "*/*"
                    if (acceptTypes.size > 1) {
                        putExtra(Intent.EXTRA_MIME_TYPES, acceptTypes.toTypedArray())
                    }
                    if (fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                }
                return try {
                    startActivityForResult(intent, REQ_FILE_CHOOSER)
                    true
                } catch (e: Exception) {
                    this@MainActivity.filePathCallback = null
                    filePathCallback.onReceiveValue(null)
                    Toast.makeText(this@MainActivity, "无法打开文件选择，请检查系统文件管理器", Toast.LENGTH_LONG).show()
                    true
                }
            }
        }

        web.loadUrl(ShellConfig.entryUrl)

        // APP 升级检查（异步，失败静默；有新版弹原生升级窗）
        AppUpdater.checkForUpdate(this)

        floatActionReceiver = object : BroadcastReceiver() {
            override fun onReceive(ctx: Context?, intent: Intent?) {
                val cmd = intent?.getStringExtra(FloatingControlService.EXTRA_CMD) ?: return
                val payload = "{\"type\":\"floatAction\",\"action\":\"$cmd\"}"
                web.evaluateJavascript("window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK('$payload')", null)
            }
        }
        val filter = IntentFilter(FloatingControlService.BROADCAST_ACTION)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(floatActionReceiver, filter, Context.RECEIVER_NOT_EXPORTED)
        } else {
            registerReceiver(floatActionReceiver, filter)
        }

        // Android 13+ 通知权限（不申请则通知栏不显示）
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED
            ) {
                ActivityCompat.requestPermissions(
                    this, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 2002
                )
            }
        }

        // 返回键：先让 H5 处理（关抽屉），处理不了再退出
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                // evaluateJavascript 回调拿到的是 JSON 编码值：字符串 'true' 会带引号 → "true"
                web.evaluateJavascript(
                    "window.ZX_SHELL_CALLBACK ? window.ZX_SHELL_CALLBACK('{\"type\":\"back\"}') : 'false'"
                ) { raw ->
                    val handled = raw?.trim()?.trim('"') == "true"
                    if (!handled) {
                        if (web.canGoBack()) web.goBack() else finish()
                    }
                }
            }
        })
    }

    private fun micGranted(): Boolean =
        ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
            PackageManager.PERMISSION_GRANTED

    /**
     * 麦克风诊断（只回给 H5 显示给用户看，不上报服务器）：
     * 设置里显示允许但 getUserMedia 仍 NotAllowedError 时，靠它区分卡在哪一层——
     * 运行时权限未生效 / AppOps 被 ROM 第二层开关忽略 / 装的不是以为的那个包。
     */
    fun micDiagnosticsJson(): String {
        val info = try { packageManager.getPackageInfo(packageName, 0) } catch (e: Exception) { null }
        val versionCode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            info?.longVersionCode ?: ShellConfig.SHELL_VERSION_CODE.toLong()
        } else {
            @Suppress("DEPRECATION") (info?.versionCode ?: ShellConfig.SHELL_VERSION_CODE).toLong()
        }
        val appOpsMode = try {
            val ops = getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
            @Suppress("DEPRECATION")
            ops.checkOpNoThrow(AppOpsManager.OPSTR_RECORD_AUDIO, android.os.Process.myUid(), packageName)
        } catch (e: Exception) { -1 }
        val appOpsText = when (appOpsMode) {
            AppOpsManager.MODE_ALLOWED -> "allowed"
            AppOpsManager.MODE_IGNORED -> "ignored"
            AppOpsManager.MODE_ERRORED -> "errored"
            AppOpsManager.MODE_DEFAULT -> "default"
            else -> "unknown"
        }
        // WebView 内核包/版本：其他软件原生录音正常、唯独 WebView getUserMedia 被拒时，
        // 内核版本是关键线索（个别 ROM 内核对音频采集有怪癖）
        val webViewPkg = try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) WebView.getCurrentWebViewPackage() else null
        } catch (e: Exception) { null }
        return JSONObject()
            .put("packageName", packageName)
            .put("webViewPackage", webViewPkg?.packageName ?: "")
            .put("webViewVersion", webViewPkg?.versionName ?: "")
            .put("versionName", info?.versionName ?: ShellConfig.SHELL_VERSION)
            .put("versionCode", versionCode)
            .put("recordAudioGranted", micGranted())
            .put("appOpsMode", appOpsText)
            .put("shouldShowRationale", ActivityCompat.shouldShowRequestPermissionRationale(
                this, Manifest.permission.RECORD_AUDIO))
            .put("sdkInt", Build.VERSION.SDK_INT)
            .toString()
    }

    /**
     * 进直播页时主动在原生层申请一次麦克风（由 ShellBridge 调用）：
     * 已授权静默；未授权弹系统框，不等 getUserMedia 才触发；
     * 永久拒绝时明确引导去应用设置页（每进程只自动跳一次，避免反复打扰）。
     */
    fun ensureMicPermission() {
        runOnUiThread {
            if (micGranted()) return@runOnUiThread
            val prefs = getSharedPreferences("mic_permission", Context.MODE_PRIVATE)
            val askedBefore = prefs.getBoolean("proactive_asked", false)
            val rationale = ActivityCompat.shouldShowRequestPermissionRationale(
                this, Manifest.permission.RECORD_AUDIO)
            if (!askedBefore || rationale) {
                prefs.edit().putBoolean("proactive_asked", true).apply()
                if (!audioPermissionRequestInFlight) {
                    audioPermissionRequestInFlight = true
                    ActivityCompat.requestPermissions(
                        this, arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO_PROACTIVE)
                }
            } else if (!micSettingsGuided) {
                micSettingsGuided = true
                guideToMicSettings()
            }
        }
    }

    /**
     * 开启真人避让原生电平检测（由 ShellBridge 调用）：
     * 已授权直接启动 LiveService 采集；未授权先弹系统申请，授权回来自动启动，
     * 被拒则经 micLevelState error 把原因说清回给 H5，不再黑盒「权限被拒绝」。
     */
    fun startMicLevel() {
        runOnUiThread {
            if (micGranted()) {
                startMicService()
            } else {
                pendingMicStart = true
                if (!audioPermissionRequestInFlight) {
                    audioPermissionRequestInFlight = true
                    ActivityCompat.requestPermissions(
                        this, arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO_PROACTIVE)
                }
            }
        }
    }

    fun stopMicLevel() {
        pendingMicStart = false
        try {
            startService(Intent(this, LiveService::class.java).apply {
                action = LiveService.ACTION_MIC_STOP
            })
        } catch (e: Exception) { /* Service 未运行则本就没在采集 */ }
    }

    /**
     * 音色克隆原生录音（由 ShellBridge 调用）：绕开 WebView getUserMedia，
     * AudioRecord 录 WAV 分片回 H5。未授权先弹系统申请，授权回来自动开始，
     * 被拒经 cloneRecordState error 把原因说清回给 H5。
     */
    fun startCloneRecord(maxSeconds: Int) {
        runOnUiThread {
            if (micGranted()) {
                cloneRecorder.start(maxSeconds)
            } else {
                pendingCloneRecord = true
                pendingCloneMaxSeconds = maxSeconds
                if (!audioPermissionRequestInFlight) {
                    audioPermissionRequestInFlight = true
                    ActivityCompat.requestPermissions(
                        this, arrayOf(Manifest.permission.RECORD_AUDIO), REQ_AUDIO_PROACTIVE)
                }
            }
        }
    }

    fun stopCloneRecord() {
        pendingCloneRecord = false
        cloneRecorder.stop()
    }

    fun cancelCloneRecord() {
        pendingCloneRecord = false
        cloneRecorder.cancel()
    }

    private fun notifyCloneRecordError(reason: String, message: String) {
        val payload = JSONObject()
            .put("type", "cloneRecordState")
            .put("state", "error")
            .put("reason", reason)
            .put("message", message)
            .toString()
        web.evaluateJavascript(
            "window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK(" +
                JSONObject.quote(payload) + ")",
            null
        )
    }

    private fun startMicService() {
        val intent = Intent(this, LiveService::class.java).apply {
            action = LiveService.ACTION_MIC_START
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            startForegroundService(intent)
        } else {
            startService(intent)
        }
    }

    private fun notifyMicLevelError(reason: String, message: String) {
        val payload = JSONObject()
            .put("type", "micLevelState")
            .put("state", "error")
            .put("reason", reason)
            .put("message", message)
            .toString()
        web.evaluateJavascript(
            "window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK(" +
                JSONObject.quote(payload) + ")",
            null
        )
    }

    private fun guideToMicSettings() {
        Toast.makeText(
            this,
            "麦克风权限已被拒绝，请在设置→应用→智讯云播→权限中开启「麦克风」",
            Toast.LENGTH_LONG
        ).show()
        try {
            startActivity(
                Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", packageName, null)
                }
            )
        } catch (e: Exception) { /* 无设置页则仅提示 */ }
    }

    private fun notifyMicPermission(granted: Boolean) {
        val payload = "{\"type\":\"micPermission\",\"granted\":$granted}"
        web.evaluateJavascript(
            "window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK('$payload')", null)
    }

    /** 壳 → H5 事件（ZX_SHELL_CALLBACK，参数必须是字符串） */
    private fun sendToH5(json: String) {
        runOnUiThread {
            web.evaluateJavascript(
                "window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK(" +
                    JSONObject.quote(json) + ")",
                null
            )
        }
    }

    /** 由 ShellBridge 调用：启动客户端弹幕采集 */
    fun startDeviceBarrage(
        shareUrl: String,
        roomId: String,
        taskId: String,
        token: String,
        ingestUrl: String,
        mode: String,
        authToken: String,
    ) {
        runOnUiThread {
            deviceBarrage.start(
                DeviceBarrageCollector.Config(
                    taskId = taskId,
                    shareUrl = shareUrl,
                    roomId = roomId,
                    token = token,
                    ingestUrl = ingestUrl,
                    mode = mode,
                    authToken = authToken,
                )
            )
        }
    }

    /** 由 ShellBridge 调用：停止客户端弹幕采集 */
    fun stopDeviceBarrage() {
        runOnUiThread { deviceBarrage.stop() }
    }

    /** 由 ShellBridge 调用 */
    fun setKeepScreenOn(on: Boolean) {
        runOnUiThread {
            if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        }
    }

    /** 开启 / 关闭悬浮提词控场球（首次自动跳转授予 SYSTEM_ALERT_WINDOW） */
    fun setFloatingBall(on: Boolean, text: String) {
        runOnUiThread {
            if (!on) {
                startService(Intent(this, FloatingControlService::class.java).apply {
                    action = FloatingControlService.ACTION_HIDE
                })
                return@runOnUiThread
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
                Toast.makeText(this, "请开启悬浮窗权限以便跨应用提词控场", Toast.LENGTH_LONG).show()
                pendingFloatText = text
                startActivityForResult(
                    Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")),
                    REQ_OVERLAY
                )
                return@runOnUiThread
            }
            startService(Intent(this, FloatingControlService::class.java).apply {
                action = FloatingControlService.ACTION_SHOW
                putExtra(FloatingControlService.EXTRA_TEXT, text)
            })
        }
    }

    override fun onRequestPermissionsResult(code: Int, perms: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, perms, results)
        if (code != REQ_AUDIO && code != REQ_AUDIO_PROACTIVE) return
        audioPermissionRequestInFlight = false
        val granted = results.firstOrNull() == PackageManager.PERMISSION_GRANTED
        // 队列里所有等待的 WebView 请求一起结算（grant 全部资源），不丢任何一个
        val pending = pendingAudioPermissions.toList()
        pendingAudioPermissions.clear()
        pending.forEach { req ->
            if (granted) req.grant(req.resources) else req.deny()
        }
        notifyMicPermission(granted)
        if (pendingMicStart) {
            pendingMicStart = false
            if (granted) {
                startMicService()
            } else {
                notifyMicLevelError(
                    "permission",
                    "麦克风权限未授权，请到系统设置→应用→智讯云播→权限，允许「麦克风」后重试"
                )
            }
        }
        if (pendingCloneRecord) {
            pendingCloneRecord = false
            if (granted) {
                cloneRecorder.start(pendingCloneMaxSeconds)
            } else {
                notifyCloneRecordError(
                    "permission",
                    "麦克风权限未授权，请到系统设置→应用→智讯云播→权限，允许「麦克风」后重试，或改用上传音频"
                )
            }
        }
        if (!granted) {
            // 永久拒绝（不再询问）时系统不会再弹窗，直接引导到应用设置页手动开启
            val permanent = !ActivityCompat.shouldShowRequestPermissionRationale(
                this, Manifest.permission.RECORD_AUDIO
            )
            if (permanent) {
                if (!micSettingsGuided) {
                    micSettingsGuided = true
                    guideToMicSettings()
                }
            } else {
                Toast.makeText(this, "需要麦克风权限才能开启真人避让和录制音色样本", Toast.LENGTH_LONG).show()
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE_CHOOSER) {
            // 文件选择结果回填 H5 file input；取消/无结果回传 null，input 才能再次触发
            val callback = filePathCallback
            filePathCallback = null
            val uris = if (resultCode == RESULT_OK) {
                WebChromeClient.FileChooserParams.parseResult(resultCode, data)
            } else {
                null
            }
            callback?.onReceiveValue(uris)
            return
        }
        if (requestCode != REQ_OVERLAY) return
        // 悬浮窗权限刚授予：自动把之前用户点的悬浮球补开，否则用户授权回来球也没出现
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && Settings.canDrawOverlays(this)) {
            val text = pendingFloatText ?: "直播中"
            pendingFloatText = null
            startService(Intent(this, FloatingControlService::class.java).apply {
                action = FloatingControlService.ACTION_SHOW
                putExtra(FloatingControlService.EXTRA_TEXT, text)
            })
        } else {
            pendingFloatText = null
            Toast.makeText(this, "未开启悬浮窗权限，悬浮控场球不可用", Toast.LENGTH_LONG).show()
        }
    }

    override fun onPause() {
        super.onPause()
        // 注意：这里不能 destroy WebView，否则直播队列会断；开启悬浮球时保持 WebView 定时器运行以便跨应用切句
        web.onPause()
        // 弹幕采集依赖隐藏 WebView 的页面定时器（WS 心跳），采集期间不能全局暂停
        if (!FloatingControlService.isRunning && !deviceBarrage.isActive()) {
            web.pauseTimers()   // 省电；音频由前台 Service 维持
        }
    }

    override fun onResume() {
        super.onResume()
        web.onResume()
        web.resumeTimers()
        AppUpdater.onResume(this)
        // 回到前台时通知 H5 重新申请常亮（浏览器会在后台回收 wakelock）
        web.evaluateJavascript("window.ZX_SHELL_CALLBACK && window.ZX_SHELL_CALLBACK('{\"type\":\"resume\"}')", null)
    }

    override fun onDestroy() {
        cloneRecorder.cancel()
        deviceBarrage.stop()
        filePathCallback?.onReceiveValue(null)
        filePathCallback = null
        LiveService.micEventListener = null
        AppUpdater.cleanup(this)
        floatActionReceiver?.let { unregisterReceiver(it) }
        stopService(Intent(this, FloatingControlService::class.java))
        stopService(Intent(this, LiveService::class.java))
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        super.onDestroy()
    }
}
