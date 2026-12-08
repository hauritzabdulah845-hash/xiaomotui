package com.zhixun.livecloud

import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.util.zip.GZIPInputStream

/**
 * 抖音弹幕帧解码（Kotlin 移植自 lib/douyin-bullet.js 的零依赖 protobuf 解码）。
 *
 * 输入：直播间页面自己 WSS 收到的二进制帧（PushFrame → gzip(Response)）。
 * 输出：可直接上报 /api/barrage/ingest 的标准化事件。
 *
 * 只解需要的字段；单条坏消息不影响整帧，与 Node 版保持一致。
 */
object DouyinFrameDecoder {

    data class Event(
        val kind: String,
        val nickname: String,
        val content: String = "",
        val giftName: String = "",
        val giftCount: Int = 1,
        val online: Int = 0,
    )

    /** 服务端要求回的 ack（Response field 9 非 0 时） */
    data class Ack(val logId: Long, val internalExt: ByteArray)

    data class Decoded(val events: List<Event>, val ack: Ack? = null)

    /** 一个 WS 二进制帧 -> 事件列表（只关心事件时用这个） */
    fun decodeFrame(buf: ByteArray): List<Event> = decode(buf).events

    /** 一个 WS 二进制帧 -> 事件列表 + ack */
    fun decode(buf: ByteArray): Decoded {
        if (buf.isEmpty()) return Decoded(emptyList())
        val frame = parse(buf) ?: return Decoded(emptyList())
        if (frame.str(7) != "msg") return Decoded(emptyList())
        var payload = frame.all(8).firstOrNull() ?: return Decoded(emptyList())
        if (frame.str(6) == "gzip") {
            payload = gunzip(payload) ?: return Decoded(emptyList())
        }
        val resp = parse(payload) ?: return Decoded(emptyList())
        val out = ArrayList<Event>()
        for (raw in resp.all(1)) {
            val m = parse(raw) ?: continue
            val method = m.str(1)
            val body = m.all(2).firstOrNull() ?: continue
            try {
                decodeMessage(method, body)?.let { out.add(it) }
            } catch (e: Exception) {
                // 单条坏消息不拖垮整帧
            }
        }
        val ack = if (resp.int(9) != 0L) {
            Ack(logId = frame.int(2), internalExt = resp.raw(5) ?: ByteArray(0))
        } else {
            null
        }
        return Decoded(out, ack)
    }

    /* ---------------- PushFrame 编码（心跳 hb / 应答 ack） ---------------- */

    /**
     * 编码一个 PushFrame。
     * @param seqId 序号（每次发送递增）
     * @param logId 仅 ack 用，对应被应答帧的 field 2
     * @param payloadType "hb" / "ack"
     * @param payload ack 时放 Response.internalExt
     */
    fun encodePushFrame(
        seqId: Long,
        logId: Long? = null,
        payloadType: String,
        payload: ByteArray? = null,
    ): ByteArray {
        val out = ByteArrayOutputStream()
        writeVarintField(out, 1, seqId)
        if (logId != null) writeVarintField(out, 2, logId)
        if (payloadType.isNotEmpty()) writeBytesField(out, 7, payloadType.toByteArray(Charsets.UTF_8))
        if (payload != null && payload.isNotEmpty()) writeBytesField(out, 8, payload)
        return out.toByteArray()
    }

    private fun writeVarintField(out: ByteArrayOutputStream, fieldNo: Int, value: Long) {
        writeVarint(out, ((fieldNo shl 3) or 0).toLong())
        writeVarint(out, value)
    }

    private fun writeBytesField(out: ByteArrayOutputStream, fieldNo: Int, data: ByteArray) {
        writeVarint(out, ((fieldNo shl 3) or 2).toLong())
        writeVarint(out, data.size.toLong())
        out.write(data)
    }

    private fun writeVarint(out: ByteArrayOutputStream, value: Long) {
        var v = value
        while (v > 0x7FL) {
            out.write(((v and 0x7FL) or 0x80L).toInt())
            v = v ushr 7
        }
        out.write(v.toInt())
    }

    /* ---------------- 消息映射（字段号与 Node 版一致） ---------------- */

    private fun decodeMessage(method: String, body: ByteArray): Event? {
        val f = parse(body) ?: return null
        return when (method) {
            "WebcastChatMessage" ->
                Event("reply", f.msg(2).str(3), f.str(3))
            "WebcastMemberMessage" ->
                Event("welcome", f.msg(2).str(3))
            "WebcastSocialMessage" -> {
                // action=1 为关注；shareType>0 多为分享，统一按互动计数
                val action = f.int(4)
                val shareType = f.int(3)
                if (action == 1L) Event("follow", f.msg(2).str(3))
                else if (shareType > 0) Event("thumb", f.msg(2).str(3))
                else null
            }
            "WebcastLikeMessage" ->
                Event("thumb", f.msg(5).str(3))
            "WebcastGiftMessage" -> {
                val gift = f.msg(15)
                val name = gift.str(8).ifBlank { gift.str(2) }
                val count = when {
                    f.int(29) > 0 -> f.int(29)
                    f.int(5) > 0 -> f.int(5)
                    else -> 1L
                }
                Event(
                    kind = "gift",
                    nickname = f.msg(7).str(3),
                    content = name,
                    giftName = name.ifBlank { "礼物" },
                    giftCount = count.coerceAtLeast(1).toInt(),
                )
            }
            "WebcastRoomUserSeqMessage" -> {
                val online = if (f.int(7) > 0) f.int(7) else f.int(3)
                Event("stats", "", online = online.coerceIn(0, Int.MAX_VALUE.toLong()).toInt())
            }
            else -> null
        }
    }

    /* ---------------- 极简 protobuf 解码 ---------------- */

    private class Fields {
        private val map = HashMap<Int, MutableList<Any>>()

        fun put(no: Int, v: Any) {
            map.getOrPut(no) { mutableListOf() }.add(v)
        }

        fun all(no: Int): List<ByteArray> = map[no]?.filterIsInstance<ByteArray>() ?: emptyList()

        fun raw(no: Int): ByteArray? = map[no]?.firstOrNull() as? ByteArray

        fun str(no: Int): String = raw(no)?.toString(Charsets.UTF_8) ?: ""

        fun int(no: Int): Long = (map[no]?.firstOrNull() as? Long) ?: 0L

        fun msg(no: Int): Fields = raw(no)?.let { parse(it) } ?: Fields()
    }

    private fun parse(b: ByteArray): Fields? {
        val f = Fields()
        var pos = 0
        while (pos < b.size) {
            val (tag, p1) = readVarint(b, pos) ?: return f
            pos = p1
            val fieldNo = (tag ushr 3).toInt()
            when ((tag and 7L).toInt()) {
                0 -> {
                    val (v, p2) = readVarint(b, pos) ?: return f
                    pos = p2
                    f.put(fieldNo, v)
                }
                2 -> {
                    val (len, p2) = readVarint(b, pos) ?: return f
                    pos = p2
                    val n = len.toInt()
                    if (n < 0 || pos + n > b.size) return f
                    f.put(fieldNo, b.copyOfRange(pos, pos + n))
                    pos += n
                }
                5 -> {
                    if (pos + 4 > b.size) return f
                    f.put(fieldNo, b.copyOfRange(pos, pos + 4))
                    pos += 4
                }
                1 -> {
                    if (pos + 8 > b.size) return f
                    f.put(fieldNo, b.copyOfRange(pos, pos + 8))
                    pos += 8
                }
                else -> return f
            }
        }
        return f
    }

    private fun readVarint(b: ByteArray, start: Int): Pair<Long, Int>? {
        var result = 0L
        var shift = 0
        var pos = start
        while (pos < b.size) {
            val x = b[pos++].toInt() and 0xff
            result = result or ((x and 0x7f).toLong() shl shift)
            if (x and 0x80 == 0) break
            shift += 7
            if (shift > 63) break
        }
        return result to pos
    }

    private fun gunzip(data: ByteArray): ByteArray? = try {
        GZIPInputStream(ByteArrayInputStream(data)).use { input ->
            val out = ByteArrayOutputStream()
            val buf = ByteArray(16 * 1024)
            var n: Int
            while (true) {
                n = input.read(buf)
                if (n <= 0) break
                out.write(buf, 0, n)
                if (out.size() > 8 * 1024 * 1024) return null
            }
            out.toByteArray()
        }
    } catch (e: Exception) {
        null
    }
}
