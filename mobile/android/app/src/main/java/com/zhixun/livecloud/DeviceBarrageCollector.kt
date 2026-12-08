package com.zhixun.livecloud

import android.annotation.SuppressLint
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.io.File
import java.util.concurrent.TimeUnit

/**
 * 客户端抖音弹幕采集（对齐小魔推的做法：签名与连接都在设备侧完成）。
 *
 * 两种模式：
 *   hook（默认，主链路）：隐藏 WebView 打开直播间，页面自己完成签名并建立 Webcast WSS；
 *        注入 barrage-hook.js 包一层 WebSocket 只旁听二进制帧，不改页面逻辑、
 *        不需要签名脚本资产、平台改签名算法时页面自身跟随，无需发版。
 *   sign（备用链路）：签名脚本由服务端 /api/shell/sign-script 下发并缓存在本地，
 *        隐藏 WebView 只执行脚本、不打开直播间；脚本返回 WSS 地址后由 OkHttp 原生建连。
 *        脚本失效时服务端替换即可生效，同样无需发版。
 *
 * 收到帧后用 DouyinFrameDecoder 解码，批量上报 /api/barrage/ingest。
 */
class DeviceBarrageCollector(
    private val activity: MainActivity,
    private val onState: (JSONObject) -> Unit,
) {

    data class Config(
        val taskId: String,
        val shareUrl: String,
        val roomId: String,
        val token: String,
        val ingestUrl: String,
        /** hook：旁听页面自身 WSS；sign：执行服务端下发的签名脚本 */
        val mode: String = "hook",
        /** 登录态 token，仅 sign 模式拉取签名脚本用 */
        val authToken: String = "",
    ) {
        /** 优先用已解析的直播间地址；只有裸房间号时才拼地址 */
        fun pageUrl(): String {
            val s = shareUrl.trim()
            if (s.contains("live.douyin.com")) return s
            val rid = roomId.trim()
            return if (rid.isNotEmpty()) "https://live.douyin.com/$rid" else s
        }

        fun isSignMode(): Boolean = mode == "sign"
    }

    private val main = Handler(Looper.getMainLooper())
    private var webView: WebView? = null
    private var ingest: BarrageIngestClient? = null
    private var config: Config? = null

    @Volatile
    private var active = false

    @Volatile
    private var frameCount = 0

    @Volatile
    private var eventCount = 0

    /* ---- sign 模式：原生 WSS 连接状态 ---- */
    private var ws: WebSocket? = null
    private var wsGen = 0
    private var signSeq = 0L
    @Volatile
    private var signConnected = false
    private var reconnectAttempts = 0
    private var signHeartbeat: Runnable? = null

    private val heartbeat = object : Runnable {
        override fun run() {
            if (!active) return
            emitState(when {
                frameCount > 0 -> "running"
                signConnected -> "connected"
                else -> "waiting"
            })
            main.postDelayed(this, 5000)
        }
    }

    fun isActive(): Boolean = active

    fun start(cfg: Config) {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { start(cfg) }
            return
        }
        stopInternal(false)
        if (cfg.ingestUrl.isBlank() || cfg.token.isBlank() || cfg.taskId.isBlank()) {
            emitState("error", "缺少采集令牌，无法上报弹幕", cfg.taskId)
            return
        }
        if (cfg.isSignMode()) {
            if (signRoomId(cfg).isBlank()) {
                emitState("error", "缺少直播间房间号，请先在 H5 填写并解析", cfg.taskId)
                return
            }
        } else if (cfg.pageUrl().isBlank()) {
            emitState("error", "缺少直播间地址，请先在 H5 填写并解析", cfg.taskId)
            return
        }
        config = cfg
        active = true
        frameCount = 0
        eventCount = 0
        signConnected = false
        reconnectAttempts = 0
        signSeq = 0

        ingest = BarrageIngestClient(cfg.taskId, cfg.token, cfg.ingestUrl) { msg ->
            emitState("error", msg, cfg.taskId)
        }

        val w = WebView(activity)
        webView = w
        w.setBackgroundColor(0x00000000)
        w.alpha = 0.01f
        w.isFocusable = false
        w.isClickable = false
        val container = activity.findViewById<ViewGroup>(android.R.id.content)
        // 放最底层 + 2x2 透明，避免遮挡 H5 交互
        container?.addView(w, 0, ViewGroup.LayoutParams(2, 2))
        if (cfg.isSignMode()) {
            setupSign(w)
            emitState("loading")
            // 给签名脚本一个 live.douyin.com 的 origin，但不加载直播间页面本身
            w.loadDataWithBaseURL(
                "https://live.douyin.com/",
                "<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>",
                "text/html",
                "UTF-8",
                null,
            )
        } else {
            setupHook(w)
            w.loadUrl(cfg.pageUrl())
            emitState("loading")
        }
        main.removeCallbacks(heartbeat)
        main.postDelayed(heartbeat, 5000)
    }

    fun stop() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            main.post { stop() }
            return
        }
        stopInternal(true)
    }

    private fun stopInternal(emit: Boolean) {
        active = false
        main.removeCallbacks(heartbeat)
        closeSignWs()
        ingest?.close()
        ingest = null
        val w = webView
        webView = null
        if (w != null) {
            try {
                (w.parent as? ViewGroup)?.removeView(w)
                w.loadUrl("about:blank")
                w.destroy()
            } catch (e: Exception) { /* 已销毁 */ }
        }
        val taskId = config?.taskId ?: ""
        config = null
        if (emit) emitState("stopped", "", taskId)
    }

    /* ================= hook 模式：页面旁听 ================= */

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupHook(w: WebView) {
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            // 隐藏页只旁听弹幕帧：不自动播放音视频，避免和主播声音叠加、也省流量
            mediaPlaybackRequiresUserGesture = true
            loadsImagesAutomatically = false
            userAgentString = DESKTOP_UA
        }
        val b = FrameBridge()
        w.addJavascriptInterface(b, "ZX_BARRAGE")
        w.webViewClient = object : WebViewClient() {
            /**
             * 主文档在拿到 HTML 后注入 hook 再交给页面执行，
             * 保证页面自己的脚本与 WSS 连接都发生在我们包装过的 WebSocket 之上。
             */
            override fun shouldInterceptRequest(
                view: WebView,
                request: WebResourceRequest,
            ): WebResourceResponse? {
                if (!request.isForMainFrame) return null
                val host = request.url.host ?: return null
                if (!host.endsWith("douyin.com")) return null
                return fetchInjected(request.url.toString())
            }

            override fun onPageFinished(view: WebView, url: String) {
                // 兜底再注入一次（hook 内部有幂等开关）
                try { view.evaluateJavascript(hookJs(), null) } catch (e: Exception) { /* ignore */ }
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (request.isForMainFrame) {
                    emitState("error", "直播间页面加载失败：" + (error.description ?: ""))
                }
            }
        }
    }

    /* ================= sign 模式：热更脚本 + 原生 WSS ================= */

    @SuppressLint("SetJavaScriptEnabled")
    private fun setupSign(w: WebView) {
        try { CookieManager.getInstance().setAcceptCookie(true) } catch (e: Exception) { /* ignore */ }
        w.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            loadsImagesAutomatically = false
            mediaPlaybackRequiresUserGesture = true
            userAgentString = DESKTOP_UA
        }
        w.addJavascriptInterface(SignBridge(), "ZX_SIGN_BRIDGE")
        w.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView, url: String) {
                val cfg = config ?: return
                if (!active || !cfg.isSignMode()) return
                loadSignScript(cfg)
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: WebResourceError,
            ) {
                if (request.isForMainFrame) {
                    emitState("error", "签名脚本容器初始化失败：" + (error.description ?: ""))
                }
            }
        }
    }

    private fun signRoomId(cfg: Config): String {
        val direct = cfg.roomId.trim()
        if (direct.isNotEmpty()) return direct
        val m = Regex("live\\.douyin\\.com/(\\d{6,})").find(cfg.pageUrl())
        return m?.groupValues?.get(1) ?: ""
    }

    /** 先拉服务端最新脚本（热更），失败回退本地缓存 */
    private fun loadSignScript(cfg: Config) {
        emitState("loading")
        Thread {
            val pair = fetchSignScript(cfg)
            if (!active) return@Thread
            main.post {
                if (!active) return@post
                val w = webView ?: return@post
                val script = pair.first
                if (script.isNullOrBlank()) {
                    emitState("error", pair.second ?: "签名脚本不可用")
                    return@post
                }
                try {
                    w.evaluateJavascript(script, null)
                } catch (e: Exception) {
                    emitState("error", "签名脚本执行失败：" + (e.message ?: ""))
                    return@post
                }
                main.postDelayed({ if (active) requestSignedUrl(cfg) }, 300)
            }
        }.start()
    }

    private fun fetchSignScript(cfg: Config): Pair<String?, String?> {
        val platform = "douyin"
        val url = ShellConfig.BASE_URL.trimEnd('/') + "/api/shell/sign-script?platform=" + platform
        var err = "签名脚本不可用"
        try {
            val rb = Request.Builder().url(url).header("Accept", "application/json")
            if (cfg.authToken.isNotBlank()) rb.header("Authorization", "Bearer " + cfg.authToken)
            pageClient.newCall(rb.build()).execute().use { resp ->
                if (resp.isSuccessful) {
                    val body = resp.body?.string() ?: ""
                    val o = try { JSONObject(body) } catch (e: Exception) { null }
                    val script = o?.optJSONObject("data")?.optString("script") ?: ""
                    if (script.isNotBlank()) {
                        cacheSignScript(platform, script)
                        return script to null
                    }
                    err = "服务端返回的签名脚本为空"
                } else if (resp.code == 404) {
                    err = "服务端未配置签名脚本"
                } else if (resp.code == 401) {
                    err = "登录已失效，无法拉取签名脚本"
                } else {
                    err = "拉取签名脚本失败：HTTP " + resp.code
                }
            }
        } catch (e: Exception) {
            err = "拉取签名脚本失败：" + (e.message ?: "网络异常")
        }
        val cached = readCachedSignScript(platform)
        return if (!cached.isNullOrBlank()) cached to null else null to err
    }

    private fun signCacheFile(platform: String): File = File(activity.filesDir, "sign-script-$platform.js")

    private fun cacheSignScript(platform: String, script: String) {
        try { signCacheFile(platform).writeText(script, Charsets.UTF_8) } catch (e: Exception) { /* ignore */ }
    }

    private fun readCachedSignScript(platform: String): String? = try {
        val f = signCacheFile(platform)
        if (f.exists()) f.readText(Charsets.UTF_8) else null
    } catch (e: Exception) {
        null
    }

    /** 调脚本 prepare({roomId,userAgent,cookie}) 换签名连接参数 */
    private fun requestSignedUrl(cfg: Config) {
        if (!active) return
        val w = webView ?: return
        Thread {
            val cookie = warmCookie(cfg)
            if (!active) return@Thread
            main.post {
                if (!active) return@post
                val args = JSONObject()
                    .put("roomId", signRoomId(cfg))
                    .put("shareUrl", cfg.shareUrl)
                    .put("userAgent", DESKTOP_UA)
                    .put("cookie", cookie)
                val js = "(function(){try{" +
                    "var s=window.__ZX_SIGN__;" +
                    "if(!s||typeof s.prepare!=='function'){" +
                    "ZX_SIGN_BRIDGE.onResult(JSON.stringify({ok:false,error:'脚本未暴露 __ZX_SIGN__.prepare'}));return;}" +
                    "var a=JSON.parse(" + JSONObject.quote(args.toString()) + ");" +
                    "Promise.resolve(s.prepare(a)).then(function(r){" +
                    "ZX_SIGN_BRIDGE.onResult(JSON.stringify({ok:true,data:r}));})" +
                    ".catch(function(e){ZX_SIGN_BRIDGE.onResult(JSON.stringify({ok:false,error:String(e&&e.message||e)}));});" +
                    "}catch(e){ZX_SIGN_BRIDGE.onResult(JSON.stringify({ok:false,error:String(e&&e.message||e)}));}})()"
                try {
                    w.evaluateJavascript(js, null)
                } catch (e: Exception) {
                    emitState("error", "签名脚本执行失败：" + (e.message ?: ""))
                }
            }
        }.start()
    }

    /** 预热 ttwid 等 cookie（用 OkHttp 走 CookieManager 桥接），失败不影响后续 */
    private fun warmCookie(cfg: Config): String {
        try {
            val u = cfg.pageUrl()
            if (u.startsWith("http")) {
                val req = Request.Builder().url(u).header("User-Agent", DESKTOP_UA).build()
                pageClient.newCall(req).execute().use { resp -> resp.body?.close() }
            }
        } catch (e: Exception) { /* 预热失败沿用现有 cookie */ }
        return try {
            CookieManager.getInstance().flush()
            CookieManager.getInstance().getCookie("https://live.douyin.com/") ?: ""
        } catch (e: Exception) {
            ""
        }
    }

    private inner class SignBridge {
        @JavascriptInterface
        fun onResult(json: String) {
            main.post { handleSignedUrl(json) }
        }

        @JavascriptInterface
        fun onStatus(json: String) {
            try {
                val o = JSONObject(json)
                if (o.optString("state") == "error") {
                    val msg = o.optString("error")
                    main.post { if (active) emitState("error", msg) }
                }
            } catch (e: Exception) { /* ignore */ }
        }
    }

    private fun handleSignedUrl(json: String) {
        if (!active) return
        val cfg = config ?: return
        val o = try { JSONObject(json) } catch (e: Exception) { null }
        if (o == null) {
            emitState("error", "签名脚本返回格式错误")
            return
        }
        if (!o.optBoolean("ok", false)) {
            emitState("error", o.optString("error").ifBlank { "签名脚本执行失败" })
            return
        }
        val data = o.optJSONObject("data") ?: JSONObject()
        val url = data.optString("url").ifBlank { data.optString("wsUrl") }
        if (!url.startsWith("wss://") && !url.startsWith("ws://")) {
            emitState("error", "签名脚本未返回有效 WSS 地址")
            return
        }
        val headers = data.optJSONObject("headers")
        val body = firstNonBlank(data, "body", "payload", "bodyBase64")
        val heartbeat = firstNonBlank(data, "heartbeat", "heartbeatPayload", "ping")
        connectSignedWs(cfg, url, headers, body, heartbeat)
    }

    private fun firstNonBlank(o: JSONObject, vararg keys: String): String {
        for (k in keys) {
            val v = o.optString(k)
            if (v.isNotBlank()) return v
        }
        return ""
    }

    private fun connectSignedWs(
        cfg: Config,
        url: String,
        headers: JSONObject?,
        bodyB64: String,
        heartbeatB64: String,
    ) {
        closeSignWs()
        wsGen += 1
        val gen = wsGen
        val rb = Request.Builder().url(url)
        if (headers != null) {
            val it = headers.keys()
            while (it.hasNext()) {
                val k = it.next()
                val v = headers.optString(k)
                if (k.isNotBlank() && v.isNotBlank()) {
                    try { rb.header(k, v) } catch (e: Exception) { /* 非法头忽略 */ }
                }
            }
        }
        if (headers == null || !headers.has("User-Agent")) rb.header("User-Agent", DESKTOP_UA)

        emitState("connecting")
        val socket = signedWsClient.newWebSocket(rb.build(), object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (!active || gen != wsGen) {
                    try { webSocket.close(1000, "") } catch (e: Exception) { /* ignore */ }
                    return
                }
                reconnectAttempts = 0
                signConnected = true
                emitState("connected")
                sendB64(webSocket, bodyB64)
                startSignHeartbeat(webSocket, heartbeatB64)
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                if (!active || gen != wsGen) return
                frameCount += 1
                val decoded = (try {
                    DouyinFrameDecoder.decode(bytes.toByteArray())
                } catch (e: Exception) {
                    null
                }) ?: return
                if (decoded.events.isNotEmpty()) {
                    eventCount += decoded.events.size
                    val ing = ingest
                    if (ing != null) decoded.events.forEach { ing.enqueue(it) }
                }
                val ack = decoded.ack
                if (ack != null) {
                    try {
                        val frame = DouyinFrameDecoder.encodePushFrame(++signSeq, ack.logId, "ack", ack.internalExt)
                        webSocket.send(frame.toByteString())
                    } catch (e: Exception) { /* ignore */ }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                try { webSocket.close(1000, null) } catch (e: Exception) { /* ignore */ }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                if (!active || gen != wsGen) return
                signConnected = false
                stopSignHeartbeat()
                emitState(if (frameCount > 0) "reconnecting" else "disconnected")
                scheduleSignReconnect(cfg)
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (!active || gen != wsGen) return
                signConnected = false
                stopSignHeartbeat()
                emitState("error", "弹幕连接失败：" + (t.message ?: "网络异常"))
                scheduleSignReconnect(cfg)
            }
        })
        ws = socket
    }

    private fun sendB64(webSocket: WebSocket, b64: String) {
        if (b64.isBlank()) return
        try {
            val bytes = Base64.decode(b64, Base64.DEFAULT)
            if (bytes.isNotEmpty()) webSocket.send(bytes.toByteString())
        } catch (e: Exception) { /* 坏 body 忽略 */ }
    }

    /** 脚本给了 heartbeat 就按它发；没给就用标准 hb 帧（10s 一次） */
    private fun startSignHeartbeat(webSocket: WebSocket, payloadB64: String) {
        stopSignHeartbeat()
        val fixed = if (payloadB64.isNotBlank()) {
            try { Base64.decode(payloadB64, Base64.DEFAULT) } catch (e: Exception) { null }
        } else {
            null
        }
        val r = object : Runnable {
            override fun run() {
                if (!active) return
                val bytes = fixed ?: DouyinFrameDecoder.encodePushFrame(++signSeq, null, "hb", null)
                try { webSocket.send(bytes.toByteString()) } catch (e: Exception) { /* ignore */ }
                signHeartbeat = this
                main.postDelayed(this, 10000)
            }
        }
        signHeartbeat = r
        main.postDelayed(r, 10000)
    }

    private fun stopSignHeartbeat() {
        signHeartbeat?.let { main.removeCallbacks(it) }
        signHeartbeat = null
    }

    private fun scheduleSignReconnect(cfg: Config) {
        if (!active) return
        reconnectAttempts += 1
        if (reconnectAttempts > 5) {
            emitState("disconnected", "重连失败，请检查网络或签名脚本")
            return
        }
        val delay = minOf(30000L, 3000L * reconnectAttempts)
        main.postDelayed({ if (active) requestSignedUrl(cfg) }, delay)
    }

    private fun closeSignWs() {
        wsGen += 1
        stopSignHeartbeat()
        try { ws?.close(1000, "") } catch (e: Exception) { /* ignore */ }
        ws = null
        signConnected = false
    }

    private val signedWsClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(0, TimeUnit.MILLISECONDS)   // WebSocket 长连接不设读超时
            .writeTimeout(15, TimeUnit.SECONDS)
            .retryOnConnectionFailure(true)
            .build()
    }

    /* ---------------- 页面抓取与注入 ---------------- */

    private val pageClient: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(20, TimeUnit.SECONDS)
            .followRedirects(true)
            .cookieJar(object : CookieJar {
                override fun loadForRequest(url: HttpUrl): List<Cookie> {
                    val raw = try { CookieManager.getInstance().getCookie(url.toString()) } catch (e: Exception) { null }
                        ?: return emptyList()
                    return raw.split(";").mapNotNull { part ->
                        try { Cookie.parse(url, part.trim()) } catch (e: Exception) { null }
                    }
                }

                override fun saveFromResponse(url: HttpUrl, cookies: List<Cookie>) {
                    try {
                        cookies.forEach { CookieManager.getInstance().setCookie(url.toString(), it.toString()) }
                    } catch (e: Exception) { /* ignore */ }
                }
            })
            .build()
    }

    private fun fetchInjected(url: String): WebResourceResponse? {
        return try {
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", DESKTOP_UA)
                .header("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8")
                .header("Accept-Language", "zh-CN,zh;q=0.9")
                .build()
            pageClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) return null
                val body = resp.body?.string() ?: return null
                if (body.length > 6 * 1024 * 1024) return null
                val injected = inject(body)
                WebResourceResponse(
                    "text/html",
                    "UTF-8",
                    ByteArrayInputStream(injected.toByteArray(Charsets.UTF_8)),
                )
            }
        } catch (e: Exception) {
            null
        }
    }

    private fun inject(html: String): String {
        val noCsp = html.replace(
            Regex("<meta[^>]+http-equiv=[\"']?Content-Security-Policy[\"']?[^>]*>", RegexOption.IGNORE_CASE),
            "",
        )
        val hook = "<script>" + hookJs() + "</script>"
        val headIdx = noCsp.indexOf("<head", ignoreCase = true)
        if (headIdx < 0) return hook + noCsp
        val gt = noCsp.indexOf('>', headIdx)
        if (gt < 0) return hook + noCsp
        return noCsp.substring(0, gt + 1) + hook + noCsp.substring(gt + 1)
    }

    private val hookCache: String by lazy {
        try {
            activity.assets.open("barrage-hook.js").bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (e: Exception) {
            ""
        }
    }

    private fun hookJs(): String = hookCache

    /* ---------------- WebView 回传的帧与状态（hook 模式） ---------------- */

    private inner class FrameBridge {
        @JavascriptInterface
        fun onFrame(b64: String) {
            val ev = ingest ?: return
            try {
                val bytes = Base64.decode(b64, Base64.DEFAULT)
                if (bytes.isEmpty()) return
                frameCount += 1
                val events = DouyinFrameDecoder.decodeFrame(bytes)
                if (events.isEmpty()) return
                eventCount += events.size
                events.forEach { ev.enqueue(it) }
            } catch (e: Exception) {
                // 单帧解析失败忽略，等下一帧
            }
        }

        @JavascriptInterface
        fun onStatus(json: String) {
            try {
                val o = JSONObject(json)
                val st = o.optString("state")
                when (st) {
                    "ws-open" -> emitState("connected")
                    "ws-close" -> emitState(if (frameCount > 0) "reconnecting" else "disconnected")
                    "ws-error" -> emitState("error", "弹幕连接异常，页面可能要求验证")
                    "hook-failed" -> emitState("error", "注入脚本失败：" + o.optString("error"))
                    "ws-hooked", "hook-installed" -> emitState(if (frameCount > 0) "running" else "waiting")
                }
            } catch (e: Exception) { /* ignore */ }
        }
    }

    private fun emitState(state: String, error: String = "", taskIdOverride: String? = null) {
        val taskId = taskIdOverride ?: config?.taskId ?: ""
        val o = JSONObject()
            .put("type", "barrageState")
            .put("taskId", taskId)
            .put("state", state)
            .put("mode", config?.mode ?: "hook")
            .put("frames", frameCount)
            .put("events", eventCount)
            .put("sent", ingest?.sentCount ?: 0)
            .put("lastError", error.ifBlank { ingest?.lastError ?: "" })
        main.post { onState(o) }
    }

    companion object {
        private const val DESKTOP_UA =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
    }
}
