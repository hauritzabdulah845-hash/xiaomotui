package com.zhixun.livecloud

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import org.json.JSONObject
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.sqrt

/**
 * 直播中控前台 Service —— 「锁屏不断播」+「真人避让原生电平检测」。
 *
 * 1. mediaPlayback 前台类型：熄屏后 WebView 的 WS 心跳、TTS 队列、定时器继续工作。
 * 2. microphone 前台类型：真人避让改走原生 AudioRecord 只算音量电平喂给 H5，
 *    绕开 WebView getUserMedia（真机实测：系统权限已授权、AppOps 允许，
 *    WebView 仍 NotAllowedError，拒绝在 Chromium 内部，壳层无解）。
 *    采集在前台 Service 里，切到抖音前台时也能继续监听（避让的真实场景）。
 *
 * 生命周期由前端驱动：backgroundAudio 启停保活，startMicLevel/stopMicLevel 启停采集，
 * 两者独立，任一还在跑 Service 就不退出。
 */
class LiveService : Service() {

    companion object {
        const val ACTION_START = "com.zhixun.livecloud.START"
        const val ACTION_STOP = "com.zhixun.livecloud.STOP"
        const val ACTION_UPDATE = "com.zhixun.livecloud.UPDATE"
        const val ACTION_MIC_START = "com.zhixun.livecloud.MIC_START"
        const val ACTION_MIC_STOP = "com.zhixun.livecloud.MIC_STOP"
        const val EXTRA_TITLE = "title"
        const val EXTRA_TEXT = "text"

        private const val CHANNEL_ID = "zhixun_live"
        private const val NOTI_ID = 1001

        /** 供 ShellBridge 更新通知栏文案 */
        var currentText: String = ""
            private set

        fun updateText(text: String) { currentText = text }

        /**
         * 电平/状态事件出口：MainActivity 注册后转成 ZX_SHELL_CALLBACK 发给 H5。
         * 事件 JSON：{type:"micLevel",db,rms,pct,silent} /
         * {type:"micLevelState",state:"started|stopped|error",reason,message}
         */
        @Volatile
        var micEventListener: ((JSONObject) -> Unit)? = null

        @Volatile
        var micRunning: Boolean = false
            private set
    }

    private var title: String = "智讯云播 · 直播中"
    private var liveWanted = false
    private var micWanted = false

    private val micLock = Any()
    @Volatile private var micStopFlag = false
    private var micThread: Thread? = null
    private var recorder: AudioRecord? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                liveWanted = false
                if (micWanted) {
                    goForeground(buildNotification(currentText.ifBlank { "真人避让监听中" }))
                    return START_STICKY
                }
                stopForegroundAndSelf()
                return START_NOT_STICKY
            }
            ACTION_MIC_STOP -> {
                micWanted = false
                stopMicCapture()
                if (liveWanted) {
                    goForeground(buildNotification(currentText.ifBlank { "正在播报" }))
                    return START_STICKY
                }
                stopForegroundAndSelf()
                return START_NOT_STICKY
            }
            ACTION_MIC_START -> {
                micWanted = true
                // 必须先进前台（startForegroundService 5 秒内），再开采集；
                // 采集失败会发 micLevelState error 给 H5，并按 liveWanted 决定去留。
                goForeground(buildNotification(currentText.ifBlank { "真人避让监听中" }))
                if (!startMicCapture()) {
                    micWanted = false
                    if (liveWanted) {
                        goForeground(buildNotification(currentText.ifBlank { "正在播报" }))
                        return START_STICKY
                    }
                    stopForegroundAndSelf()
                    return START_NOT_STICKY
                }
                return START_STICKY
            }
            ACTION_UPDATE -> {
                if (!liveWanted && !micWanted) return START_NOT_STICKY
                goForeground(buildNotification(currentText.ifBlank { "正在播报" }))
                return START_STICKY
            }
            null -> {
                stopSelf(startId)
                return START_NOT_STICKY
            }
            ACTION_START -> {
                liveWanted = true
                title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: title
                goForeground(buildNotification("直播进行中"))
                return START_STICKY
            }
            else -> return START_NOT_STICKY
        }
    }

    override fun onDestroy() {
        stopMicCapture()
        super.onDestroy()
    }

    private fun stopForegroundAndSelf() {
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    /**
     * 前台类型随用途组合：保活=mediaPlayback，避让采集=microphone，两者都有就叠加。
     * microphone 类型 API 30+ 才有；Android 14 起还要求 manifest 声明
     * FOREGROUND_SERVICE_MICROPHONE 且启动时已持有 RECORD_AUDIO（MainActivity 先申请）。
     */
    private fun goForeground(n: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            var type = 0
            if (liveWanted || !micWanted) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            }
            if (micWanted && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                type = type or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            ServiceCompat.startForeground(this, NOTI_ID, n, type)
        } else {
            startForeground(NOTI_ID, n)
        }
    }

    /* ---------------- 原生电平采集（只算音量，不存录音） ---------------- */

    private fun emitMic(o: JSONObject) {
        try { micEventListener?.invoke(o) } catch (e: Exception) { /* H5 未就绪不阻断采集 */ }
    }

    private fun emitMicError(reason: String, message: String) {
        emitMic(JSONObject()
            .put("type", "micLevelState")
            .put("state", "error")
            .put("reason", reason)
            .put("message", message))
    }

    /** 启动采集；同步失败（无权限/初始化失败）返回 false 并已发 error 事件。 */
    private fun startMicCapture(): Boolean {
        synchronized(micLock) {
            if (micRunning) return true
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED
            ) {
                emitMicError("permission", "麦克风权限未授权，请到系统设置→应用→智讯云播→权限，允许「麦克风」后重试")
                return false
            }
            val sampleRate = 16000
            val minBuf = AudioRecord.getMinBufferSize(
                sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (minBuf <= 0) {
                emitMicError("init_failed", "麦克风初始化失败（设备不支持 16kHz 单声道采集），请重启 APP 后重试")
                return false
            }
            val rec = try {
                AudioRecord.Builder()
                    .setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setSampleRate(sampleRate)
                            .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .build()
                    )
                    .setBufferSizeInBytes(max(minBuf, sampleRate * 2))
                    .build()
            } catch (e: Exception) {
                emitMicError("init_failed", "麦克风初始化失败：" + (e.message ?: "未知错误"))
                return false
            }
            if (rec.state != AudioRecord.STATE_INITIALIZED) {
                try { rec.release() } catch (e: Exception) { /* ignore */ }
                emitMicError("init_failed", "麦克风初始化失败，可能被其他应用占用，请关闭占用后重试")
                return false
            }
            try {
                rec.startRecording()
            } catch (e: Exception) {
                try { rec.release() } catch (e2: Exception) { /* ignore */ }
                emitMicError("init_failed", "麦克风启动失败：" + (e.message ?: "未知错误"))
                return false
            }
            if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                try { rec.release() } catch (e: Exception) { /* ignore */ }
                emitMicError("init_failed", "麦克风启动失败，可能被其他应用占用，请关闭占用后重试")
                return false
            }
            recorder = rec
            micStopFlag = false
            micRunning = true
            micThread = Thread({ micLoop(rec, sampleRate) }, "zx-mic-level").apply {
                isDaemon = true
                start()
            }
            emitMic(JSONObject()
                .put("type", "micLevelState")
                .put("state", "started")
                .put("source", "native"))
            return true
        }
    }

    private fun micLoop(rec: AudioRecord, sampleRate: Int) {
        // 960 采样 @16kHz ≈ 60ms，与 H5 原 getUserMedia 采样节奏一致，阈值口径不变
        val frame = ShortArray(sampleRate * 60 / 1000)
        var silentSince = 0L
        try {
            while (!micStopFlag) {
                val read = try { rec.read(frame, 0, frame.size) } catch (e: Exception) { -1 }
                if (micStopFlag) break
                if (read < 0) {
                    emitMicError("read_error", "麦克风读取中断（错误码 $read），避让已停止，请重新开启")
                    break
                }
                if (read == 0) continue
                var sum = 0.0
                var peak = 0
                for (i in 0 until read) {
                    val v = frame[i].toInt()
                    val norm = v / 32768.0
                    sum += norm * norm
                    val a = if (v < 0) -v else v
                    if (a > peak) peak = a
                }
                val rms = sqrt(sum / read)
                val db = if (rms > 1e-6) max(-96.0, 20 * log10(rms)) else -96.0
                val pct = (((db + 60) / 54) * 100).toInt().coerceIn(0, 100)
                // 持续全零 = 拿到静音（多半被其他应用独占或系统并发策略静音），明确回传 H5 提示
                val now = System.currentTimeMillis()
                if (peak == 0) {
                    if (silentSince == 0L) silentSince = now
                } else {
                    silentSince = 0L
                }
                val silent = silentSince != 0L && now - silentSince >= 2000
                emitMic(JSONObject()
                    .put("type", "micLevel")
                    .put("db", Math.round(db).toInt())
                    .put("rms", rms)
                    .put("pct", pct)
                    .put("silent", silent))
            }
        } finally {
            synchronized(micLock) {
                if (recorder === rec) recorder = null
                micRunning = false
            }
            try { rec.stop() } catch (e: Exception) { /* ignore */ }
            try { rec.release() } catch (e: Exception) { /* ignore */ }
            if (!micStopFlag) {
                // 读取错误等被动停止：通知 H5 把避让开关复位，别假装还在监听
                micWanted = false
                emitMic(JSONObject()
                    .put("type", "micLevelState")
                    .put("state", "stopped"))
            }
        }
    }

    private fun stopMicCapture() {
        val thread: Thread?
        synchronized(micLock) {
            micStopFlag = true
            thread = micThread
            micThread = null
            try { recorder?.stop() } catch (e: Exception) { /* ignore */ }
        }
        // 等采集线程释放 AudioRecord，状态栏麦克风指示随之消失；不等太久避免卡主线程
        try { thread?.join(400) } catch (e: Exception) { /* ignore */ }
        micRunning = false
        emitMic(JSONObject()
            .put("type", "micLevelState")
            .put("state", "stopped"))
    }

    private fun createChannel() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val mgr = getSystemService(NotificationManager::class.java) ?: return
        if (mgr.getNotificationChannel(CHANNEL_ID) != null) return
        val ch = NotificationChannel(
            CHANNEL_ID,
            "直播播报",
            // LOW 而不是 DEFAULT：直播是常驻通知，不该每次都响
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "直播进行中的常驻通知，用于保证锁屏后播报不中断"
            setShowBadge(false)
            enableVibration(false)
        }
        mgr.createNotificationChannel(ch)
    }

    private fun buildNotification(text: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_notify)
            .setContentTitle(title)
            .setContentText(text)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(open)
            // 下拉直接暂停：常用操作不必进 APP
            .addAction(0, "回到中控", open)
            .build()
    }
}
