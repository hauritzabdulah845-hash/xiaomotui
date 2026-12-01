package com.zhixun.livecloud

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import android.content.pm.ServiceInfo

/**
 * 直播中控前台 Service —— 这是「锁屏不断播」的关键。
 *
 * 原理：Android 8+ 会在熄屏后冻结后台页面的定时器和网络。
 * 只要有一个 mediaPlayback 类型的前台 Service 在跑，WebView 里的
 * WS 心跳、TTS 队列、定时器都能继续工作。
 *
 * 生命周期由前端驱动：收到 backgroundAudio {on:true} 启动，{on:false} 停止。
 */
class LiveService : Service() {

    companion object {
        const val ACTION_START = "com.zhixun.livecloud.START"
        const val ACTION_STOP = "com.zhixun.livecloud.STOP"
        const val ACTION_UPDATE = "com.zhixun.livecloud.UPDATE"
        const val EXTRA_TITLE = "title"
        const val EXTRA_TEXT = "text"

        private const val CHANNEL_ID = "zhixun_live"
        private const val NOTI_ID = 1001

        /** 供 ShellBridge 更新通知栏文案 */
        var currentText: String = ""
            private set

        fun updateText(text: String) { currentText = text }
    }

    private var title: String = "智讯云播 · 直播中"

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                goForeground(buildNotification(currentText.ifBlank { "正在播报" }))
                return START_STICKY
            }
            else -> {
                title = intent?.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: title
                // 必须在 5 秒内 startForeground，否则系统会 ANR 掉 Service
                goForeground(buildNotification("直播进行中"))
                return START_STICKY
            }
        }
    }

    /**
     * API 29+ 必须显式声明前台类型（mediaPlayback），
     * 否则 Android 14 上 startForeground 会抛 MissingForegroundServiceTypeException。
     */
    private fun goForeground(n: Notification) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceCompat.startForeground(
                this, NOTI_ID, n,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            )
        } else {
            startForeground(NOTI_ID, n)
        }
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
