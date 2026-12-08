package com.zhixun.livecloud

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.util.Base64
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.sqrt

/**
 * 音色克隆原生录音 —— 绕开 WebView getUserMedia。
 *
 * 真机实测（与避让同根因，PR #30）：系统权限已授权、AppOps 允许，
 * WebView getUserMedia 仍 NotAllowedError，拒绝在 Chromium 内部。
 * 克隆样本改原生 AudioRecord 录制：16kHz 单声道 PCM16 打包 WAV
 * （服务端克隆接受 wav，10~15 秒、支持 5~30 秒），
 * 录完 base64 分片经 ZX_SHELL_CALLBACK 回 H5，走现有克隆上传链路。
 *
 * 事件 JSON：
 *   {type:"cloneRecordState",state:"started"}
 *   {type:"cloneRecordLevel",db,pct,elapsedMs}
 *   {type:"cloneRecordChunk",seq,total,data}   // base64 分片，H5 按 seq 拼回
 *   {type:"cloneRecordDone",ext:"wav",mime:"audio/wav",seconds,bytes}
 *   {type:"cloneRecordState",state:"error",reason,message}
 *   {type:"cloneRecordState",state:"cancelled"}
 */
class CloneRecorder(
    private val context: Context,
    private val emit: (JSONObject) -> Unit,
) {
    companion object {
        private const val SAMPLE_RATE = 16000
        /** base64 分片大小：整段走 evaluateJavascript，单片别太大避免卡 UI/超限 */
        private const val CHUNK_CHARS = 200_000
    }

    private val lock = Any()
    @Volatile private var stopFlag = false
    @Volatile private var cancelFlag = false
    @Volatile var recording: Boolean = false
        private set
    private var thread: Thread? = null
    private var recorder: AudioRecord? = null

    private fun emitError(reason: String, message: String) {
        emit(JSONObject()
            .put("type", "cloneRecordState")
            .put("state", "error")
            .put("reason", reason)
            .put("message", message))
    }

    /**
     * 开始录音；maxSeconds 到时自动停并回传（克隆样本上限口径与 H5 一致，默认 45 秒）。
     * 同步失败（无权限/避让占用/初始化失败）返回 false 并已发 error 事件。
     */
    fun start(maxSeconds: Int): Boolean {
        synchronized(lock) {
            if (recording) return true
            if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO)
                != PackageManager.PERMISSION_GRANTED
            ) {
                emitError("permission", "麦克风权限未授权，请到系统设置→应用→智讯云播→权限，允许「麦克风」后重试")
                return false
            }
            if (LiveService.micRunning) {
                emitError("busy", "真人避让监听中，请先关闭避让再录音")
                return false
            }
            val minBuf = AudioRecord.getMinBufferSize(
                SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
            if (minBuf <= 0) {
                emitError("init_failed", "麦克风初始化失败（设备不支持 16kHz 单声道采集），请重启 APP 后重试")
                return false
            }
            val rec = try {
                AudioRecord.Builder()
                    .setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setSampleRate(SAMPLE_RATE)
                            .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                            .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                            .build()
                    )
                    .setBufferSizeInBytes(max(minBuf, SAMPLE_RATE * 2))
                    .build()
            } catch (e: Exception) {
                emitError("init_failed", "麦克风初始化失败：" + (e.message ?: "未知错误"))
                return false
            }
            if (rec.state != AudioRecord.STATE_INITIALIZED) {
                try { rec.release() } catch (e: Exception) { /* ignore */ }
                emitError("init_failed", "麦克风初始化失败，可能被其他应用占用，请关闭占用后重试")
                return false
            }
            try {
                rec.startRecording()
            } catch (e: Exception) {
                try { rec.release() } catch (e2: Exception) { /* ignore */ }
                emitError("init_failed", "麦克风启动失败：" + (e.message ?: "未知错误"))
                return false
            }
            if (rec.recordingState != AudioRecord.RECORDSTATE_RECORDING) {
                try { rec.release() } catch (e: Exception) { /* ignore */ }
                emitError("init_failed", "麦克风启动失败，可能被其他应用占用，请关闭占用后重试")
                return false
            }
            recorder = rec
            stopFlag = false
            cancelFlag = false
            recording = true
            val cap = if (maxSeconds in 5..120) maxSeconds else 45
            thread = Thread({ recordLoop(rec, cap) }, "zx-clone-record").apply {
                isDaemon = true
                start()
            }
            emit(JSONObject()
                .put("type", "cloneRecordState")
                .put("state", "started")
                .put("source", "native"))
            return true
        }
    }

    /** 停止并回传录好的 WAV（分片 + done 事件由录音线程发出） */
    fun stop() {
        synchronized(lock) {
            stopFlag = true
            try { recorder?.stop() } catch (e: Exception) { /* ignore */ }
        }
    }

    /** 取消录音，不回传音频 */
    fun cancel() {
        synchronized(lock) {
            cancelFlag = true
            stopFlag = true
            try { recorder?.stop() } catch (e: Exception) { /* ignore */ }
        }
    }

    private fun recordLoop(rec: AudioRecord, maxSeconds: Int) {
        val pcm = ByteArrayOutputStream()
        // 100ms 一帧：电平回传节奏与页面计时显示够用
        val frame = ShortArray(SAMPLE_RATE / 10)
        val startedAt = System.currentTimeMillis()
        var readError = 0
        try {
            while (!stopFlag) {
                val read = try { rec.read(frame, 0, frame.size) } catch (e: Exception) { -1 }
                if (stopFlag) break
                if (read < 0) { readError = read; break }
                if (read == 0) continue
                var sum = 0.0
                for (i in 0 until read) {
                    val v = frame[i].toInt()
                    // PCM16 小端写入
                    pcm.write(v and 0xFF)
                    pcm.write((v shr 8) and 0xFF)
                    val norm = v / 32768.0
                    sum += norm * norm
                }
                val rms = sqrt(sum / read)
                val db = if (rms > 1e-6) max(-96.0, 20 * log10(rms)) else -96.0
                val pct = (((db + 60) / 54) * 100).toInt().coerceIn(0, 100)
                val elapsedMs = System.currentTimeMillis() - startedAt
                emit(JSONObject()
                    .put("type", "cloneRecordLevel")
                    .put("db", Math.round(db).toInt())
                    .put("pct", pct)
                    .put("elapsedMs", elapsedMs))
                if (elapsedMs >= maxSeconds * 1000L) break
            }
        } finally {
            synchronized(lock) {
                if (recorder === rec) recorder = null
                recording = false
            }
            try { rec.stop() } catch (e: Exception) { /* ignore */ }
            try { rec.release() } catch (e: Exception) { /* ignore */ }
        }
        if (cancelFlag) {
            emit(JSONObject()
                .put("type", "cloneRecordState")
                .put("state", "cancelled"))
            return
        }
        if (readError < 0) {
            emitError("read_error", "麦克风读取中断（错误码 $readError），录音已停止，请重试")
            return
        }
        val pcmBytes = pcm.toByteArray()
        val seconds = pcmBytes.size / (SAMPLE_RATE * 2)
        if (seconds < 1) {
            emitError("too_short", "录音太短，请录制 10~15 秒人声后停止")
            return
        }
        val wav = buildWav(pcmBytes, SAMPLE_RATE)
        val b64 = Base64.encodeToString(wav, Base64.NO_WRAP)
        val total = (b64.length + CHUNK_CHARS - 1) / CHUNK_CHARS
        for (seq in 0 until total) {
            val from = seq * CHUNK_CHARS
            val to = minOf(b64.length, from + CHUNK_CHARS)
            emit(JSONObject()
                .put("type", "cloneRecordChunk")
                .put("seq", seq)
                .put("total", total)
                .put("data", b64.substring(from, to)))
        }
        emit(JSONObject()
            .put("type", "cloneRecordDone")
            .put("ext", "wav")
            .put("mime", "audio/wav")
            .put("seconds", seconds)
            .put("bytes", wav.size))
    }

    /** PCM16 单声道 → 标准 44 字节头 WAV */
    private fun buildWav(pcm: ByteArray, sampleRate: Int): ByteArray {
        val out = ByteArrayOutputStream(44 + pcm.size)
        fun writeStr(s: String) { out.write(s.toByteArray(Charsets.US_ASCII)) }
        fun writeIntLE(v: Int) {
            out.write(v and 0xFF); out.write((v shr 8) and 0xFF)
            out.write((v shr 16) and 0xFF); out.write((v shr 24) and 0xFF)
        }
        fun writeShortLE(v: Int) {
            out.write(v and 0xFF); out.write((v shr 8) and 0xFF)
        }
        writeStr("RIFF"); writeIntLE(36 + pcm.size); writeStr("WAVE")
        writeStr("fmt "); writeIntLE(16); writeShortLE(1); writeShortLE(1)
        writeIntLE(sampleRate); writeIntLE(sampleRate * 2); writeShortLE(2); writeShortLE(16)
        writeStr("data"); writeIntLE(pcm.size)
        out.write(pcm)
        return out.toByteArray()
    }
}
