package com.sigma.plus.remote.data

import android.os.Build
import android.os.SystemClock
import android.util.Log
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.channels.BufferOverflow
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okio.ByteString

sealed interface ConnState {
    data object Disconnected : ConnState
    data object Connecting : ConnState
    data class Connected(val hostName: String) : ConnState
    data class Reconnecting(val attempt: Int) : ConnState
    data class Failed(val message: String) : ConnState
}

class RemoteRpcException(
    val code: String,
    override val message: String,
) : Exception(message)

class RemoteClient(
    private val prefs: Prefs,
    private val scope: CoroutineScope,
) {
    private companion object {
        const val TAG = "SigmaRemote"
    }

    private enum class Mode { None, Hello, Pair }

    private val json = Json { ignoreUnknownKeys = true }
    private val http = OkHttpClient.Builder()
        // 大会话的 sessions.read 是单帧回包，传输期间 pong 排在后面；
        // 间隔太短会把仍在正常传输的连接判死（曾出现 15s 超时）。
        .pingInterval(60, TimeUnit.SECONDS)
        .build()

    private val _state = MutableStateFlow<ConnState>(ConnState.Disconnected)
    val state: StateFlow<ConnState> = _state.asStateFlow()

    private val _events = MutableSharedFlow<JsonObject>()
    val events: SharedFlow<JsonObject> = _events.asSharedFlow()

    private val eventChannel = Channel<JsonObject>(Channel.UNLIMITED)

    init {
        // 单消费者顺序处理，lastSeq 只在真正分发后推进；断线重放不会交错或丢帧。
        scope.launch {
            for (event in eventChannel) {
                _events.emit(event)
                val seq = event.long("seq") ?: 0L
                lastSeq = seq
                prefs.lastSeq = seq
            }
        }
    }

    private val pending = ConcurrentHashMap<String, CompletableDeferred<JsonElement>>()
    private var readyDeferred: CompletableDeferred<JsonObject>? = null
    private var pairDeferred: CompletableDeferred<JsonObject>? = null

    private var socket: WebSocket? = null
    private var mode = Mode.None
    private var closedByUser = false
    private var reconnectJob: Job? = null
    private var reconnectAttempt = 0
    private var lastSeq = prefs.lastSeq

    private var activeRelay: String? = null
    private var activeHostId: String? = null
    private var token: String? = null
    private var pairLink: PairingLink? = null

    fun start() {
        // 配对进行中不能被后台服务的「恢复正常连接」插进来抢走 socket。
        if (mode == Mode.Pair) return
        if (!prefs.hasPairing) {
            _state.value = ConnState.Disconnected
            return
        }
        if (socket != null) return
        closedByUser = false
        connectHello()
    }

    fun stop() {
        closedByUser = true
        reconnectJob?.cancel()
        reconnectJob = null
        val current = socket
        socket = null
        current?.close(1000, "bye")
        mode = Mode.None
        failWaiters("连接已关闭")
        _state.value = ConnState.Disconnected
    }

    suspend fun pair(link: PairingLink) {
        closedByUser = false
        reconnectJob?.cancel()
        reconnectJob = null
        socket?.close(1000, "pairing")
        socket = null
        mode = Mode.Pair
        pairLink = link
        activeRelay = link.relayUrl
        activeHostId = link.hostId
        token = null
        lastSeq = 0
        val pairWaiter = CompletableDeferred<JsonObject>()
        val readyWaiter = CompletableDeferred<JsonObject>()
        pairDeferred = pairWaiter
        readyDeferred = readyWaiter

        openSocket()
        Log.d(TAG, "pair: waiting for pairResult")
        val pairResult = try {
            withTimeout(45_000) { pairWaiter.await() }
        } catch (error: Exception) {
            // 配对没成功就把模式退回 None，否则后台服务再也不会尝试重连。
            if (mode == Mode.Pair) mode = Mode.None
            throw error
        }
        Log.d(TAG, "pair: pairResult ok=${pairResult.bool("ok")}")
        if (pairResult.bool("ok") != true) {
            val error = pairResult.obj("error")
            throw IllegalStateException(
                "配对失败: ${error?.str("code") ?: "ERROR"} ${error?.str("message") ?: ""}".trim(),
            )
        }
        val deviceId = pairResult.str("deviceId")
            ?: throw IllegalStateException("配对结果缺少 deviceId")
        val deviceToken = pairResult.str("deviceToken")
            ?: throw IllegalStateException("配对结果缺少 deviceToken")

        // 先落盘设备令牌：即使 ready 帧丢失，也能用 hello 重新认证。
        // 一台手机可以绑多台电脑，这里按 hostId 新增/更新，并把它设为当前电脑。
        prefs.saveHost(
            PairedHost(
                hostId = link.hostId,
                relayUrl = link.relayUrl,
                deviceId = deviceId,
                deviceToken = deviceToken,
                name = link.name.orEmpty(),
            ),
        )
        token = deviceToken
        mode = Mode.Hello
        _state.value = ConnState.Connected(link.name?.takeIf { it.isNotBlank() } ?: "Sigma Plus")
        try {
            withTimeout(15_000) { readyWaiter.await() }
            Log.d(TAG, "pair: ready received")
        } catch (error: Exception) {
            Log.w(TAG, "pair: ready timeout, keep paired and reconnect", error)
        }
        reconnectAttempt = 0
    }

    /**
     * 切换到另一台已绑定的电脑：该主机的令牌与水位都在 Prefs 里，换过去重连即可。
     * 旧连接的 close 回调会因为 socket 身份不匹配被忽略，不会抢着重连。
     */
    fun switchTo(hostId: String) {
        if (prefs.activeHostId == hostId) return
        prefs.setActiveHost(hostId) ?: return
        closedByUser = false
        reconnectJob?.cancel()
        reconnectJob = null
        val current = socket
        socket = null
        current?.close(1000, "switch host")
        mode = Mode.None
        failWaiters("切换电脑")
        reconnectAttempt = 0
        lastSeq = prefs.lastSeq
        connectHello()
    }

    suspend fun rpc(method: String, params: JsonObject? = null): JsonElement {
        val ws = socket ?: throw IllegalStateException("尚未连接")
        val id = UUID.randomUUID().toString()
        val deferred = CompletableDeferred<JsonElement>()
        pending[id] = deferred
        val message = buildJsonObject {
            put("type", "rpc")
            put("id", id)
            put("method", method)
            if (params != null) put("params", params)
        }
        val startedAt = SystemClock.elapsedRealtime()
        if (!ws.send(message.toString())) {
            pending.remove(id)
            throw IllegalStateException("发送失败，连接可能已断开")
        }
        val result = withTimeout(30L * 60_000L) { deferred.await() }
        Log.d(TAG, "rpc $method ${SystemClock.elapsedRealtime() - startedAt}ms size=${result.toString().length}")
        return result
    }

    private fun connectHello() {
        if (!prefs.hasPairing) return
        mode = Mode.Hello
        token = prefs.deviceToken
        activeRelay = prefs.relayUrl
        activeHostId = prefs.hostId
        lastSeq = prefs.lastSeq
        val waiter = CompletableDeferred<JsonObject>()
        readyDeferred = waiter
        openSocket()
        scope.launch {
            try {
                withTimeout(15_000) { waiter.await() }
            } catch (_: TimeoutCancellationException) {
                if (!closedByUser) {
                    _state.value = ConnState.Failed("认证超时")
                    socket?.close(4001, "auth timeout")
                }
            } catch (_: Exception) {
                // 连接失败会走 onFailure/onClosed，这里只负责超时。
            }
        }
    }

    private fun openSocket() {
        val relay = activeRelay
        val hostId = activeHostId
        if (relay.isNullOrBlank() || hostId.isNullOrBlank()) {
            _state.value = ConnState.Failed("缺少中转地址或 hostId")
            return
        }
        val httpBase = when {
            relay.startsWith("wss://", ignoreCase = true) -> "https://" + relay.substring(6)
            relay.startsWith("ws://", ignoreCase = true) -> "http://" + relay.substring(5)
            else -> relay
        }
        val url = httpBase.toHttpUrlOrNull()
            ?.newBuilder()
            ?.addPathSegment("device")
            ?.addQueryParameter("hostId", hostId)
            ?.build()
        if (url == null) {
            _state.value = ConnState.Failed("中转地址不合法: $relay")
            return
        }
        Log.d(TAG, "openSocket: $url")
        _state.value = ConnState.Connecting
        socket = http.newWebSocket(Request.Builder().url(url).build(), Listener())
    }

    private inner class Listener : WebSocketListener() {
        override fun onOpen(webSocket: WebSocket, response: Response) {
            if (webSocket !== socket) return
            Log.d(TAG, "onOpen mode=$mode")
            when (mode) {
                Mode.Pair -> sendPair(webSocket)
                Mode.Hello -> sendHello(webSocket)
                Mode.None -> Unit
            }
        }

        override fun onMessage(webSocket: WebSocket, text: String) {
            if (webSocket !== socket) return
            Log.d(TAG, "onMessage: ${text.take(120)}")
            handleMessage(text)
        }

        override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
            if (webSocket !== socket) return
            Log.d(TAG, "onMessage(binary): ${bytes.size} bytes")
            handleMessage(bytes.utf8())
        }

        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
            if (webSocket !== socket) return
            Log.w(TAG, "onClosed code=$code reason=$reason")
            handleClosed(code, reason)
        }

        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
            if (webSocket !== socket) return
            Log.w(TAG, "onFailure: ${t.message}", t)
            handleFailure(t)
        }
    }

    private fun clientInfo(): JsonObject = buildJsonObject {
        put("name", prefs.deviceName ?: Build.MODEL ?: "Android")
        put("platform", "android")
        put("version", "0.1.0")
    }

    private fun sendPair(webSocket: WebSocket) {
        val link = pairLink ?: return
        val message = buildJsonObject {
            put("type", "pair")
            put("id", UUID.randomUUID().toString())
            put("code", normalizePairingCode(link.code))
            put("client", clientInfo())
        }
        webSocket.send(message.toString())
    }

    private fun sendHello(webSocket: WebSocket) {
        val currentToken = token ?: prefs.deviceToken ?: return
        val message = buildJsonObject {
            put("type", "hello")
            put("id", UUID.randomUUID().toString())
            put("token", currentToken)
            put("client", clientInfo())
            if (lastSeq > 0) put("lastSeq", lastSeq)
        }
        webSocket.send(message.toString())
    }

    private fun handleMessage(text: String) {
        val obj = runCatching { json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return
        when (obj.str("type")) {
            "ready" -> {
                syncEventStream(obj.str("epoch"))
                readyDeferred?.complete(obj)
                val hostName = obj.obj("host")?.str("name") ?: "Sigma Plus"
                _state.value = ConnState.Connected(hostName)
                reconnectAttempt = 0
            }
            "pairResult" -> {
                pairDeferred?.complete(obj)
                if (obj.bool("ok") != true) {
                    val error = obj.obj("error")
                    _state.value = ConnState.Failed(
                        "配对失败: ${error?.str("message") ?: "未知错误"}",
                    )
                }
            }
            "rpcResult" -> {
                val id = obj.str("id") ?: return
                val waiter = pending.remove(id) ?: return
                if (obj.bool("ok") == true) {
                    waiter.complete(obj["result"] ?: JsonNull)
                } else {
                    val error = obj.obj("error")
                    waiter.completeExceptionally(
                        RemoteRpcException(
                            code = error?.str("code") ?: "ERROR",
                            message = error?.str("message") ?: "远程调用失败",
                        ),
                    )
                }
            }
            "event" -> {
                val seq = obj.long("seq") ?: 0L
                if (seq <= lastSeq) return
                // 先进入顺序队列，分发成功后才推进水位；未订阅/繁忙时由队列保留。
                eventChannel.trySend(obj)
            }
            "error" -> {
                val message = "服务端错误: ${obj.str("code") ?: "ERROR"} ${obj.str("message") ?: ""}".trim()
                _state.value = ConnState.Failed(message)
                failWaiters(message)
                socket?.close(4000, "server error")
            }
            "pong" -> Unit
        }
    }

    /**
     * 宿主重启后事件序号会从 1 重新开始。epoch 变化说明换了宿主进程，
     * 必须清零本地水位，否则新事件会被「seq <= lastSeq」当成重复全部丢掉。
     */
    private fun syncEventStream(epoch: String?) {
        if (epoch.isNullOrBlank()) return
        if (prefs.hostEpoch == epoch) return
        prefs.hostEpoch = epoch
        // 上一个宿主进程遗留的积压事件已经没有意义，清掉再从新流开始。
        while (eventChannel.tryReceive().isSuccess) Unit
        lastSeq = 0L
        prefs.lastSeq = 0L
    }

    private fun handleClosed(code: Int, reason: String) {
        socket = null
        readyDeferred?.completeExceptionally(IllegalStateException("连接已关闭: $reason"))
        pairDeferred?.completeExceptionally(IllegalStateException("连接已关闭: $reason"))
        failPending("连接已关闭: $reason")
        if (closedByUser) {
            _state.value = ConnState.Disconnected
            return
        }
        if (mode == Mode.Pair) {
            _state.value = ConnState.Failed("配对连接已关闭: $reason")
            return
        }
        scheduleReconnect()
    }

    private fun handleFailure(t: Throwable) {
        socket = null
        readyDeferred?.completeExceptionally(t)
        pairDeferred?.completeExceptionally(t)
        failPending(t.message ?: "网络异常")
        if (closedByUser) return
        _state.value = ConnState.Failed(t.message ?: "网络异常")
        if (mode == Mode.Hello) scheduleReconnect()
    }

    private fun scheduleReconnect() {
        if (closedByUser || !prefs.hasPairing) return
        if (reconnectJob?.isActive == true) return
        val delays = longArrayOf(1_000, 2_000, 5_000, 10_000, 30_000)
        val delayMs = delays[reconnectAttempt.coerceAtMost(delays.lastIndex)]
        reconnectAttempt += 1
        _state.value = ConnState.Reconnecting(reconnectAttempt)
        reconnectJob = scope.launch {
            delay(delayMs)
            if (!closedByUser) connectHello()
        }
    }

    private fun failWaiters(message: String) {
        readyDeferred?.completeExceptionally(IllegalStateException(message))
        pairDeferred?.completeExceptionally(IllegalStateException(message))
        failPending(message)
    }

    private fun failPending(message: String) {
        val error = IllegalStateException(message)
        for ((id, waiter) in pending) {
            pending.remove(id)
            waiter.completeExceptionally(error)
        }
    }
}
