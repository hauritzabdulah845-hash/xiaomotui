package com.zhixun.livecloud

import android.Manifest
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
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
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
    private var pendingAudioPermission: PermissionRequest? = null
    private var floatActionReceiver: BroadcastReceiver? = null
    private var pendingFloatText: String? = null

    private val REQ_AUDIO = 2001
    private val REQ_OVERLAY = 2003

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
            /** 录音克隆音色：把 WebView 的麦克风请求接到系统权限 */
            override fun onPermissionRequest(request: PermissionRequest) {
                val wantsAudio = request.resources.any { it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
                if (!wantsAudio) { request.deny(); return }

                val granted = ContextCompat.checkSelfPermission(
                    this@MainActivity, Manifest.permission.RECORD_AUDIO
                ) == PackageManager.PERMISSION_GRANTED

                if (granted) {
                    request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
                } else {
                    pendingAudioPermission = request
                    ActivityCompat.requestPermissions(
                        this@MainActivity,
                        arrayOf(Manifest.permission.RECORD_AUDIO),
                        REQ_AUDIO
                    )
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest) {
                if (pendingAudioPermission === request) pendingAudioPermission = null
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
        if (code == REQ_AUDIO) {
            val req = pendingAudioPermission
            pendingAudioPermission = null
            if (req == null) return
            if (results.firstOrNull() == PackageManager.PERMISSION_GRANTED) {
                req.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
            } else {
                req.deny()
                // 永久拒绝（不再询问）时系统不会再弹窗，直接引导到应用设置页手动开启
                val permanent = !ActivityCompat.shouldShowRequestPermissionRationale(
                    this, Manifest.permission.RECORD_AUDIO
                )
                if (permanent) {
                    Toast.makeText(this, "麦克风权限已被拒绝，请在设置中开启", Toast.LENGTH_LONG).show()
                    try {
                        startActivity(
                            Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                                data = Uri.fromParts("package", packageName, null)
                            }
                        )
                    } catch (e: Exception) { /* 无设置页则仅提示 */ }
                } else {
                    Toast.makeText(this, "需要麦克风权限才能录制音色样本", Toast.LENGTH_LONG).show()
                }
            }
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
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
        if (!FloatingControlService.isRunning) {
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
        AppUpdater.cleanup(this)
        floatActionReceiver?.let { unregisterReceiver(it) }
        stopService(Intent(this, FloatingControlService::class.java))
        stopService(Intent(this, LiveService::class.java))
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        super.onDestroy()
    }
}
