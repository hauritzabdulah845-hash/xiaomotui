package com.zhixun.livecloud

import android.os.Handler
import android.os.Looper
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

/** 壳内共享的 HTTP 客户端（采集上报 / 页面抓取共用，避免每次新建连接池） */
object ShellHttp {
    val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .build()

    val JSON = "application/json; charset=utf-8".toMediaType()
}

/**
 * 弹幕事件上报：批量 POST 到 /api/barrage/ingest。
 *
 * 服务端已有幂等去重（kind|nickname|content|5s 桶），这里不做重试堆积，
 * 失败只记最后一条错误给 H5 看，不阻塞采集。
 */
class BarrageIngestClient(
    private val taskId: String,
    private val token: String,
    private val ingestUrl: String,
    private val onError: (String) -> Unit = {},
) {
    private val handler = Handler(Looper.getMainLooper())
    private val buffer = ArrayList<JSONObject>()

    @Volatile
    private var flushing = false

    @Volatile
    private var closed = false

    @Volatile
    var sentCount: Int = 0
        private set

    @Volatile
    var lastError: String = ""
        private set

    private val flushTask = Runnable {
        flush()
    }

    fun enqueue(ev: DouyinFrameDecoder.Event) {
        if (closed) return
        val o = JSONObject().apply {
            put("kind", ev.kind)
            put("nickname", ev.nickname)
            put("content", ev.content)
            put("giftName", ev.giftName)
            put("giftCount", ev.giftCount)
            if (ev.online > 0) put("online", ev.online)
            put("ts", System.currentTimeMillis())
        }
        synchronized(buffer) {
            buffer.add(o)
            if (buffer.size >= 60) {
                handler.removeCallbacks(flushTask)
                handler.post(flushTask)
                return
            }
            if (buffer.size == 1) handler.postDelayed(flushTask, 700)
        }
    }

    fun flush() {
        if (closed) return
        var batch: List<JSONObject> = emptyList()
        synchronized(buffer) {
            if (buffer.isEmpty()) return
            batch = ArrayList(buffer)
            buffer.clear()
        }
        if (flushing) {
            // 上一次还没回来，先放回去，等下一轮
            synchronized(buffer) { buffer.addAll(0, batch) }
            return
        }
        flushing = true
        val events = JSONArray()
        batch.forEach { events.put(it) }
        val body = JSONObject().apply {
            put("taskId", taskId)
            put("collectorToken", token)
            put("platform", "douyin")
            put("events", events)
        }
        val req = Request.Builder()
            .url(ingestUrl)
            .post(body.toString().toRequestBody(ShellHttp.JSON))
            .build()
        ShellHttp.client.newCall(req).enqueue(object : okhttp3.Callback {
            override fun onFailure(call: okhttp3.Call, e: java.io.IOException) {
                flushing = false
                lastError = "上报失败：" + (e.message ?: "网络异常")
                onError(lastError)
            }

            override fun onResponse(call: okhttp3.Call, response: okhttp3.Response) {
                response.use {
                    flushing = false
                    if (it.isSuccessful) {
                        sentCount += batch.size
                    } else {
                        lastError = "上报被拒：HTTP " + it.code
                        onError(lastError)
                    }
                }
            }
        })
    }

    fun close() {
        closed = true
        handler.removeCallbacks(flushTask)
        flush()
    }
}
