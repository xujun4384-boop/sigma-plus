package com.sigma.plus.remote.service

import android.content.Context
import android.util.Log
import com.sigma.plus.remote.data.Methods
import com.sigma.plus.remote.data.PairedHost
import com.sigma.plus.remote.data.Prefs
import com.sigma.plus.remote.data.arr
import com.sigma.plus.remote.data.long
import com.sigma.plus.remote.data.obj
import com.sigma.plus.remote.data.str
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * 冷启动拉取：进程被系统清掉后，闹钟靠这里补一次「当前电脑」的积压提醒。
 *
 * 不走前台服务——Android 14+ / 15 禁止从后台启动 dataSync 前台服务，
 * 硬起会抛 ForegroundServiceStartNotAllowedException 把进程一起带走。
 */
object ReminderPuller {
    private const val TAG = "SigmaRemote"
    private const val TIMEOUT_MS = 20_000L

    private val json = Json { ignoreUnknownKeys = true }

    suspend fun pullOnce(context: Context) {
        val prefs = Prefs(context)
        val host = prefs.activeHost ?: return
        val connection = runCatching { open(host) }.getOrElse { error ->
            Log.w(TAG, "冷启动连接失败: ${error.message}")
            return
        }
        try {
            val items = withTimeout(TIMEOUT_MS) { connection.pending() }
            var maxSeq = 0L
            for (item in items) {
                val seq = item.long("seq") ?: continue
                if (seq > maxSeq) maxSeq = seq
                NotificationHelper.showReminder(
                    context,
                    seq,
                    item.str("title")?.takeIf { it.isNotBlank() } ?: "定时任务",
                    item.str("body").orEmpty(),
                )
            }
            if (maxSeq > 0L) withTimeout(TIMEOUT_MS) { runCatching { connection.ack(maxSeq) } }
            if (items.isNotEmpty()) Log.d(TAG, "冷启动补发 ${items.size} 条提醒")
        } finally {
            connection.close()
        }
    }

    /** 一条短连接：hello → ready → 少量 RPC → 关闭。 */
    private class Connection(
        private val client: OkHttpClient,
        private val socket: WebSocket,
        private val ready: CompletableDeferred<Unit>,
    ) {
        private val pending = ConcurrentHashMap<String, CompletableDeferred<JsonObject>>()

        suspend fun rpc(method: String, params: JsonObject): JsonObject {
            withTimeout(TIMEOUT_MS) { ready.await() }
            val id = UUID.randomUUID().toString()
            val deferred = CompletableDeferred<JsonObject>()
            pending[id] = deferred
            socket.send(
                buildJsonObject {
                    put("type", "rpc")
                    put("id", id)
                    put("method", method)
                    put("params", params)
                }.toString(),
            )
            return withTimeout(TIMEOUT_MS) { deferred.await() }
        }

        suspend fun pending(): List<JsonObject> {
            val result = rpc(Methods.NOTIFICATIONS_PENDING, buildJsonObject { put("limit", 50) })
            return result.arr("items")?.mapNotNull { it as? JsonObject }.orEmpty()
        }

        suspend fun ack(seq: Long) {
            rpc(Methods.NOTIFICATIONS_ACK, buildJsonObject { put("seq", seq) })
        }

        fun close() {
            runCatching { socket.close(1000, "pull done") }
            client.dispatcher.executorService.shutdown()
        }

        fun onMessage(text: String) {
            val message = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return
            when (message.str("type")) {
                "ready" -> if (!ready.isCompleted) ready.complete(Unit)
                "rpcResult" -> {
                    val id = message.str("id") ?: return
                    pending.remove(id)?.complete(message)
                }
                "error" -> {
                    val error = IllegalStateException(message.str("message") ?: "服务端错误")
                    if (!ready.isCompleted) ready.completeExceptionally(error)
                    pending.values.forEach { it.completeExceptionally(error) }
                    pending.clear()
                }
            }
        }

        fun onClosed(error: Throwable?) {
            val failure = error ?: IllegalStateException("连接已关闭")
            if (!ready.isCompleted) ready.completeExceptionally(failure)
            pending.values.forEach { it.completeExceptionally(failure) }
            pending.clear()
        }
    }

    private fun open(host: PairedHost): Connection {
        val base = when {
            host.relayUrl.startsWith("wss://", ignoreCase = true) -> "https://" + host.relayUrl.substring(6)
            host.relayUrl.startsWith("ws://", ignoreCase = true) -> "http://" + host.relayUrl.substring(5)
            else -> host.relayUrl
        }
        val url = base.toHttpUrlOrNull()
            ?.newBuilder()
            ?.addPathSegment("device")
            ?.addQueryParameter("hostId", host.hostId)
            ?.build()
            ?: throw IllegalStateException("中转地址不合法")

        val client = OkHttpClient.Builder()
            .connectTimeout(8, TimeUnit.SECONDS)
            .readTimeout(8, TimeUnit.SECONDS)
            .build()
        val ready = CompletableDeferred<Unit>()
        lateinit var connection: Connection
        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                webSocket.send(
                    buildJsonObject {
                        put("type", "hello")
                        put("id", UUID.randomUUID().toString())
                        put("token", host.deviceToken)
                        put(
                            "client",
                            buildJsonObject {
                                put("name", "android-background")
                                put("platform", "android")
                            },
                        )
                    }.toString(),
                )
            }

            override fun onMessage(webSocket: WebSocket, text: String) = connection.onMessage(text)
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = connection.onClosed(t)
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) =
                connection.onClosed(IllegalStateException("连接已关闭: $reason"))
        }
        val socket = client.newWebSocket(Request.Builder().url(url).build(), listener)
        connection = Connection(client, socket, ready)
        return connection
    }
}
