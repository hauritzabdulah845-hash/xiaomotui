package com.zhixun.livecloud

import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.webkit.JavascriptInterface
import android.widget.Toast
import org.json.JSONObject

/**
 * JS ↔ 原生 桥接对象（注入名：window.ZhixunShell）。
 *
 * 前端 public/js/app-shell.js 发的所有消息都从这里进来，
 * 消息格式统一是 { type, ts, ... }，见 docs/原生壳接入说明.md §2.2。
 */
class ShellBridge(
    private val context: Context,
    private val onLiveState: (JSONObject) -> Unit,
) {

    private val main = Handler(Looper.getMainLooper())

    /** 前端 → 原生：唯一入口 */
    @JavascriptInterface
    fun postMessage(json: String) {
        val o = try { JSONObject(json) } catch (e: Exception) { return }
        val type = o.optString("type")
        main.post {
            when (type) {
                // 屏幕常亮
                "keepAwake" -> {
                    val on = o.optBoolean("on", false)
                    if (context is MainActivity) context.setKeepScreenOn(on)
                }

                // 后台音频保活：启动 / 停止前台 Service
                "backgroundAudio" -> {
                    val on = o.optBoolean("on", false)
                    val intent = Intent(context, LiveService::class.java)
                    if (on) {
                        intent.action = LiveService.ACTION_START
                        intent.putExtra(LiveService.EXTRA_TITLE, o.optString("title"))
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                            context.startForegroundService(intent)
                        } else {
                            context.startService(intent)
                        }
                    } else {
                        intent.action = LiveService.ACTION_STOP
                        context.startService(intent)
                    }
                }

                // 播控状态：刷新通知栏与悬浮窗文案（节流由前端做，800ms）
                "liveState" -> {
                    onLiveState(o)
                    if (FloatingControlService.isRunning) {
                        val txt = o.optString("text")
                        if (txt.isNotBlank()) {
                            context.startService(Intent(context, FloatingControlService::class.java).apply {
                                action = FloatingControlService.ACTION_UPDATE
                                putExtra(FloatingControlService.EXTRA_TEXT, txt)
                            })
                        }
                    }
                }

                // 悬浮控场球开关
                "floatingBall" -> {
                    val on = o.optBoolean("on", false)
                    val txt = o.optString("text")
                    if (context is MainActivity) {
                        context.setFloatingBall(on, txt)
                    }
                }

                // 手动检查原生壳更新
                "checkUpdate" -> {
                    if (context is MainActivity) {
                        AppUpdater.checkForUpdate(context, manual = true)
                    }
                }

                // H5 点击「立即升级」后交由原生 DownloadManager 下载并调起安装
                "startUpdate" -> {
                    if (context is MainActivity) {
                        val vc = o.optInt("versionCode", 0)
                        val vn = o.optString("versionName")
                        val cl = o.optString("changelog")
                        val url = o.optString("apkUrl")
                        val force = o.optBoolean("forceUpdate", false)
                        AppUpdater.startUpgradeFromBridge(context, vc, url, vn, cl, force)
                    }
                }

                // 进直播页主动在原生层申请麦克风（已授权静默，永久拒绝引导去设置）
                "ensureMicPermission" -> {
                    if (context is MainActivity) context.ensureMicPermission()
                }

                // 真人避让原生电平检测：绕开 WebView getUserMedia，
                // AudioRecord 在 LiveService 里只算音量，电平经 ZX_SHELL_CALLBACK 回 H5
                "startMicLevel" -> {
                    if (context is MainActivity) context.startMicLevel()
                }
                "stopMicLevel" -> {
                    if (context is MainActivity) context.stopMicLevel()
                }

                // 音色克隆原生录音：绕开 WebView getUserMedia，WAV 分片经
                // ZX_SHELL_CALLBACK（cloneRecordChunk/cloneRecordDone）回 H5
                "startCloneRecord" -> {
                    if (context is MainActivity) {
                        context.startCloneRecord(o.optInt("maxSeconds", 45))
                    }
                }
                "stopCloneRecord" -> {
                    if (context is MainActivity) context.stopCloneRecord()
                }
                "cancelCloneRecord" -> {
                    if (context is MainActivity) context.cancelCloneRecord()
                }

                // 客户端弹幕采集：hook=旁听页面 WSS；sign=执行服务端下发的热更签名脚本
                "barrageStart" -> {
                    if (context is MainActivity) {
                        context.startDeviceBarrage(
                            shareUrl = o.optString("shareUrl"),
                            roomId = o.optString("roomId"),
                            taskId = o.optString("taskId"),
                            token = o.optString("token"),
                            ingestUrl = o.optString("ingestUrl"),
                            mode = o.optString("mode", "hook"),
                            authToken = o.optString("authToken"),
                        )
                    }
                }
                "barrageStop" -> {
                    if (context is MainActivity) context.stopDeviceBarrage()
                }

                // 前后台标记：目前只打印，后续可用于埋点
                "visibility" -> {
                    val st = o.optString("state")
                    if (st == "hidden") { /* 可在此降级动画帧率 */ }
                }

                else -> { /* 未知消息忽略，保持向前兼容 */ }
            }
        }
    }

    /** 前端读壳版本名用 */
    @JavascriptInterface
    fun getVersion(): String = ShellConfig.SHELL_VERSION

    /** 前端读壳内部版本号（递增整数），用于精确比对是否需要升级 APK */
    @JavascriptInterface
    fun getVersionCode(): Int = ShellConfig.SHELL_VERSION_CODE

    /**
     * 麦克风诊断 JSON（包名/版本/运行时权限/AppOps 状态），只供 H5 显示给用户定位问题，
     * 不上报服务器。旧壳没有此方法，H5 侧做存在性判断后降级。
     */
    @JavascriptInterface
    fun getMicDiagnostics(): String =
        if (context is MainActivity) context.micDiagnosticsJson() else "{}"

    /**
     * 能力探测：本壳支持原生电平检测。旧壳没有此方法，H5 据此降级回 getUserMedia，
     * 不能只看 postMessage 存在就发 startMicLevel（旧壳会静默忽略未知消息）。
     */
    @JavascriptInterface
    fun hasNativeMicLevel(): Boolean = true

    /**
     * 能力探测：本壳支持克隆原生录音。旧壳没有此方法，H5 据此降级回 getUserMedia，
     * 不能只看 postMessage 存在就发 startCloneRecord（旧壳会静默忽略未知消息）。
     */
    @JavascriptInterface
    fun hasNativeCloneRecord(): Boolean = true

    /**
     * 能力探测：本壳支持客户端弹幕采集（隐藏 WebView 旁听直播间 WSS）。
     * 旧壳会静默忽略未知消息，H5 必须据此降级到扩展/伴侣脚本。
     */
    @JavascriptInterface
    fun hasNativeBarrage(): Boolean = true

    /** 前端要个 Toast（免得自己实现一套） */
    @JavascriptInterface
    fun toast(msg: String) {
        main.post { Toast.makeText(context, msg, Toast.LENGTH_SHORT).show() }
    }

    /** 打开系统浏览器（外链白名单外的情况） */
    @JavascriptInterface
    fun openExternal(url: String) {
        main.post {
            try {
                context.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(url))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (e: Exception) { /* 没有浏览器就算了 */ }
        }
    }
}
