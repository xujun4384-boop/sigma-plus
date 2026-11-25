package com.sigma.plus.remote.service

import android.content.Context
import com.sigma.plus.remote.data.ConnState
import com.sigma.plus.remote.data.RemoteClient
import com.sigma.plus.remote.data.arr
import com.sigma.plus.remote.data.long
import com.sigma.plus.remote.data.obj
import com.sigma.plus.remote.data.str
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/**
 * 定时任务提醒：连接建立时补拉积压，实时事件到达时直接弹。
 *
 * 队列在电脑端（每台电脑一份），这里只按「当前电脑」拉取并确认水位；
 * 被闹钟唤醒、进程刚被拉起来时也能把这段时间的提醒补齐。
 */
class NotificationCenter(
    private val context: Context,
    private val client: RemoteClient,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val lastShown = AtomicLong(0L)
    private var started = false
    private var pulling = false

    fun start() {
        if (started) return
        started = true
        scope.launch {
            client.state.collect { state ->
                if (state is ConnState.Connected) pull()
            }
        }
        scope.launch {
            client.events.collect { event ->
                if (event.str("topic") != "notification/arrived") return@collect
                val payload = event.obj("payload") ?: return@collect
                show(payload, ack = true)
            }
        }
    }

    /** 拉取未确认的提醒并逐条显示；重复调用由 pulling 合并。 */
    suspend fun pull() {
        if (pulling) return
        pulling = true
        try {
            val result = client.rpc("notifications.pending") as? JsonObject ?: return
            val items = result.arr("items") ?: return
            var maxSeq = 0L
            for (element in items) {
                val item = element as? JsonObject ?: continue
                val seq = item.long("seq") ?: continue
                if (seq > maxSeq) maxSeq = seq
                show(item, ack = false)
            }
            if (maxSeq > 0L) {
                client.rpc("notifications.ack", buildJsonObject { put("seq", maxSeq) })
            }
        } catch (_: Exception) {
            // 离线、切换电脑、正在重连都会失败，下次连上再拉。
        } finally {
            pulling = false
        }
    }

    private fun show(item: JsonObject, ack: Boolean) {
        val seq = item.long("seq") ?: return
        if (seq <= lastShown.get()) return
        lastShown.set(seq)
        val title = item.str("title")?.takeIf { it.isNotBlank() } ?: "定时任务"
        val body = item.str("body").orEmpty()
        android.util.Log.d("SigmaRemote", "收到提醒 seq=$seq title=$title ack=$ack")
        NotificationHelper.showReminder(context, seq, title, body)
        if (ack) {
            scope.launch {
                runCatching { client.rpc("notifications.ack", buildJsonObject { put("seq", seq) }) }
            }
        }
    }
}
