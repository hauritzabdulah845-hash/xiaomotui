package com.zhixun.livecloud

import android.app.Service
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.IBinder
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView

/**
 * Android 悬浮提词控场球（切去抖音/快手App开播时，可随时悬浮暂停/下一句/发提示音）。
 * 通过 ShellBridge 收到 H5 下发的 { type: "floatingBall", on: true, text: "..." } 启停，
 * 并把悬浮球按钮点击通过 Local Broadcast 回传给 MainActivity -> window.ZX_SHELL_CALLBACK。
 */
class FloatingControlService : Service() {

    companion object {
        const val ACTION_SHOW = "com.zhixun.livecloud.FLOAT_SHOW"
        const val ACTION_UPDATE = "com.zhixun.livecloud.FLOAT_UPDATE"
        const val ACTION_HIDE = "com.zhixun.livecloud.FLOAT_HIDE"
        const val BROADCAST_ACTION = "com.zhixun.livecloud.FLOAT_BTN_CLICK"
        const val EXTRA_TEXT = "text"
        const val EXTRA_CMD = "cmd"

        @Volatile
        var isRunning: Boolean = false
            private set
    }

    private lateinit var windowManager: WindowManager
    private var rootView: View? = null
    private var labelView: TextView? = null
    private var params: WindowManager.LayoutParams? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_HIDE -> {
                removeOverlay()
                isRunning = false
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_UPDATE -> {
                val txt = intent.getStringExtra(EXTRA_TEXT)
                if (!txt.isNullOrBlank()) {
                    labelView?.text = txt
                }
                return START_STICKY
            }
            else -> {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !Settings.canDrawOverlays(this)) {
                    stopSelf()
                    return START_NOT_STICKY
                }
                ensureOverlay()
                val txt = intent?.getStringExtra(EXTRA_TEXT)
                if (!txt.isNullOrBlank()) labelView?.text = txt
                isRunning = true
                return START_STICKY
            }
        }
    }

    private fun ensureOverlay() {
        if (rootView != null) return

        val layoutType = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            layoutType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = 28
            y = 240
        }
        params = lp

        val bg = GradientDrawable().apply {
            cornerRadius = 36f
            setColor(Color.parseColor("#E6111827"))
            setStroke(2, Color.parseColor("#6366F1"))
        }

        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = bg
            setPadding(24, 16, 24, 16)
        }

        val titleTv = TextView(this).apply {
            text = "智讯云播 · 直播提词"
            setTextColor(Color.parseColor("#E2E8F0"))
            textSize = 12f
            maxLines = 2
            maxWidth = 480
        }
        labelView = titleTv
        box.addView(titleTv)

        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, 12, 0, 0)
        }

        fun makeBtn(title: String, cmd: String): TextView {
            val btnBg = GradientDrawable().apply {
                cornerRadius = 18f
                setColor(Color.parseColor("#334155"))
            }
            return TextView(this).apply {
                text = title
                setTextColor(Color.WHITE)
                textSize = 11.5f
                background = btnBg
                setPadding(18, 10, 18, 10)
                setOnClickListener {
                    if (cmd == "close") {
                        removeOverlay()
                        isRunning = false
                        stopSelf()
                    } else {
                        sendBroadcast(Intent(BROADCAST_ACTION).apply {
                            setPackage(packageName)
                            putExtra(EXTRA_CMD, cmd)
                        })
                    }
                }
            }
        }

        val btnToggle = makeBtn("⏸/▶", "toggle")
        val btnNext = makeBtn("⏭ 下一句", "next")
        val btnDing = makeBtn("🔔 叮咚", "ding")
        val btnClose = makeBtn("✕", "close")

        val gap = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT,
            LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { marginEnd = 12 }

        row.addView(btnToggle, gap)
        row.addView(btnNext, gap)
        row.addView(btnDing, gap)
        row.addView(btnClose)
        box.addView(row)

        // 拖拽手势
        var startX = 0
        var startY = 0
        var touchX = 0f
        var touchY = 0f
        box.setOnTouchListener { _, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    startX = lp.x
                    startY = lp.y
                    touchX = ev.rawX
                    touchY = ev.rawY
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    lp.x = startX + (ev.rawX - touchX).toInt()
                    lp.y = startY + (ev.rawY - touchY).toInt()
                    try { windowManager.updateViewLayout(box, lp) } catch (_: Exception) {}
                    true
                }
                else -> false
            }
        }

        rootView = box
        windowManager.addView(box, lp)
    }

    private fun removeOverlay() {
        val v = rootView ?: return
        rootView = null
        labelView = null
        try { windowManager.removeView(v) } catch (_: Exception) {}
    }

    override fun onDestroy() {
        removeOverlay()
        isRunning = false
        super.onDestroy()
    }
}
