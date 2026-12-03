package com.sigma.plus.remote.data

import android.content.Context
import android.util.Base64
import android.util.Log
import java.util.UUID
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

class RemoteRepository(
    private val prefs: Prefs,
    private val client: RemoteClient,
    private val scope: CoroutineScope,
    context: Context,
) {
    private companion object {
        const val TAG = "SigmaRemote"
        /** 上传分块：3MB 原始字节，base64 后约 4MB，远低于中转单帧限制。 */
        const val UPLOAD_CHUNK = 3 * 1024 * 1024
    }

    private val appContext = context.applicationContext
    private val downloader = ArtifactDownloader(context)

    private val _models = MutableStateFlow<List<ModelInfo>>(emptyList())
    val models: StateFlow<List<ModelInfo>> = _models.asStateFlow()

    private val _selectedModel = MutableStateFlow<ModelInfo?>(null)
    val selectedModel: StateFlow<ModelInfo?> = _selectedModel.asStateFlow()

    /** 发送参数按电脑 + 模型记忆，与桌面端切换模型时恢复档位的行为一致。 */
    private val _runSettings = MutableStateFlow(RunSettings(mode = prefs.lastMode))
    val runSettings: StateFlow<RunSettings> = _runSettings.asStateFlow()

    private val _sessions = MutableStateFlow<List<SessionSummary>>(emptyList())
    val sessions: StateFlow<List<SessionSummary>> = _sessions.asStateFlow()

    private val _sessionsLoading = MutableStateFlow(false)
    val sessionsLoading: StateFlow<Boolean> = _sessionsLoading.asStateFlow()

    private val _workspace = MutableStateFlow<WorkspaceInfo?>(null)
    val workspace: StateFlow<WorkspaceInfo?> = _workspace.asStateFlow()

    /** 工作区变化时自增：界面据此丢弃缓存的目录树。 */
    private val _workspaceVersion = MutableStateFlow(0)
    val workspaceVersion: StateFlow<Int> = _workspaceVersion.asStateFlow()

    private val _workspaceLoading = MutableStateFlow(false)
    val workspaceLoading: StateFlow<Boolean> = _workspaceLoading.asStateFlow()

    /** 设置页快照：技能 / MCP / 内核工具，按需从电脑端拉取。 */
    private val _settings = MutableStateFlow<SettingsSnapshot?>(null)
    val settings: StateFlow<SettingsSnapshot?> = _settings.asStateFlow()

    private val _settingsLoading = MutableStateFlow(false)
    val settingsLoading: StateFlow<Boolean> = _settingsLoading.asStateFlow()

    /** 厂商用量：余额 / 配额，与电脑端 ui-usage 面板同一份数据。 */
    private val _usage = MutableStateFlow<UsageSnapshot?>(null)
    val usage: StateFlow<UsageSnapshot?> = _usage.asStateFlow()

    private val _usageLoading = MutableStateFlow(false)
    val usageLoading: StateFlow<Boolean> = _usageLoading.asStateFlow()

    /** 定时任务：与电脑端同一份数据，手机只做展示与增删改。 */
    private val _schedule = MutableStateFlow<List<ScheduleTask>>(emptyList())
    val schedule: StateFlow<List<ScheduleTask>> = _schedule.asStateFlow()

    private val _scheduleLoading = MutableStateFlow(false)
    val scheduleLoading: StateFlow<Boolean> = _scheduleLoading.asStateFlow()

    /** 当前会话可下载的产物（电脑端交付的 + 本轮改动里符合类型的）。 */
    private val _artifacts = MutableStateFlow<List<ArtifactInfo>>(emptyList())
    val artifacts: StateFlow<List<ArtifactInfo>> = _artifacts.asStateFlow()

    private val _artifactDownloads = MutableStateFlow<Map<String, ArtifactDownload>>(emptyMap())
    val artifactDownloads: StateFlow<Map<String, ArtifactDownload>> = _artifactDownloads.asStateFlow()

    private val _chat = MutableStateFlow(ChatState())
    val chat: StateFlow<ChatState> = _chat.asStateFlow()

    private val _activeRuns = MutableStateFlow<List<ActiveRunInfo>>(emptyList())
    val activeRuns: StateFlow<List<ActiveRunInfo>> = _activeRuns.asStateFlow()

    private val _resumedSession = MutableStateFlow<String?>(null)
    val resumedSession: StateFlow<String?> = _resumedSession.asStateFlow()

    /** 当前会话被删除（本机或电脑端）时置为它的 id，界面据此退回列表。 */
    private val _sessionClosed = MutableStateFlow<String?>(null)
    val sessionClosed: StateFlow<String?> = _sessionClosed.asStateFlow()

    /** 一次读取只服务一个会话选择；旧回包不得覆盖用户后来打开的会话。 */
    private var openRevision = 0L
    private var restoringSession = false
    /** 读取历史期间的实时事件先排队，读完按 seq 回放，避免丢失流式增量。 */
    private val pendingLive = mutableListOf<JsonObject>()

    private val _approvals = MutableStateFlow<List<ApprovalUi>>(emptyList())
    val approvals: StateFlow<List<ApprovalUi>> = _approvals.asStateFlow()

    private val _questions = MutableStateFlow<List<QuestionUi>>(emptyList())
    val questions: StateFlow<List<QuestionUi>> = _questions.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    val connection: StateFlow<ConnState> = client.state

    /** 已绑定电脑列表与当前电脑：界面据此切换、解绑。 */
    private val _hosts = MutableStateFlow(prefs.hosts)
    val hosts: StateFlow<List<PairedHost>> = _hosts.asStateFlow()

    private val _activeHostId = MutableStateFlow(prefs.activeHost?.hostId)
    val activeHostId: StateFlow<String?> = _activeHostId.asStateFlow()

    private var lastConnected = false

    init {
        restoreSelection()

        scope.launch {
            selectedModel.collect { model ->
                _runSettings.update { current ->
                    val efforts = model?.reasoningEfforts.orEmpty()
                    val remembered = model?.let { prefs.reasoningFor(it.provider, it.id) }
                    val reasoning = when {
                        efforts.isEmpty() -> ""
                        remembered != null && (remembered.isEmpty() || efforts.contains(remembered)) -> remembered
                        model?.defaultReasoning in efforts -> model?.defaultReasoning.orEmpty()
                        else -> ""
                    }
                    current.copy(reasoning = reasoning)
                }
            }
        }
        scope.launch {
            client.events.collect(::handleEvent)
        }
        scope.launch {
            client.state.collect { state ->
                val connected = state is ConnState.Connected
                if (connected && !lastConnected) {
                    rememberActiveHost(state)
                    if (_models.value.isEmpty()) loadModels()
                    refreshSessions()
                    refreshActiveRuns()
                    reconcileRunningState()
                    loadWorkspace()
                    refreshScheduleQuietly()
                    val resume = prefs.lastSessionId
                    if (!resume.isNullOrBlank()) {
                        _resumedSession.value = resume
                        openSession(resume, remember = true)
                    }
                }
                lastConnected = connected
            }
        }
    }

    fun connect() {
        client.start()
    }

    suspend fun pair(link: PairingLink) {
        // 绑到另一台电脑时先清掉上一台的内存状态，避免会话/模型串台。
        if (prefs.activeHost?.hostId != link.hostId) clearHostScopedState()
        client.pair(link)
        refreshHosts()
        restoreSelection()
        loadModels()
        refreshSessions()
        loadWorkspace()
    }

    /** 切换到另一台已绑定电脑：清空上一台的内存状态后重连，数据由连接回调重新拉取。 */
    fun switchHost(hostId: String) {
        if (prefs.activeHost?.hostId == hostId) return
        clearHostScopedState()
        client.switchTo(hostId)
        refreshHosts()
        restoreSelection()
    }

    /** 解绑一台电脑；解绑当前电脑时自动连到下一台（没有则回到未配对状态）。 */
    fun removeHost(hostId: String) {
        val wasActive = prefs.activeHost?.hostId == hostId
        if (wasActive) client.stop()
        prefs.removeHost(hostId)
        if (wasActive) {
            clearHostScopedState()
            restoreSelection()
            if (prefs.hasPairing) client.start()
        }
        refreshHosts()
    }

    /** 兼容旧入口：解绑当前电脑。 */
    fun unpair() {
        prefs.activeHost?.hostId?.let(::removeHost)
    }

    private fun refreshHosts() {
        _hosts.value = prefs.hosts
        _activeHostId.value = prefs.activeHost?.hostId
    }

    /** 连接成功后用宿主自报的名字刷新列表，并记下最后连接时间。 */
    private fun rememberActiveHost(state: ConnState) {
        val hostId = prefs.activeHost?.hostId ?: return
        val name = (state as? ConnState.Connected)?.hostName?.takeIf { it.isNotBlank() }
        prefs.updateHost(hostId) { host ->
            host.copy(
                name = name ?: host.name,
                lastConnectedAt = System.currentTimeMillis(),
            )
        }
        refreshHosts()
    }

    /** 每台电脑记住自己的模型选择；切换后按新主机的记录恢复。 */
    private fun restoreSelection() {
        val provider = prefs.lastProvider
        val model = prefs.lastModel
        _selectedModel.value = if (!provider.isNullOrBlank() && !model.isNullOrBlank()) {
            ModelInfo(provider, model)
        } else {
            null
        }
    }

    private fun clearHostScopedState() {
        openRevision += 1
        restoringSession = false
        pendingLive.clear()
        _models.value = emptyList()
        _selectedModel.value = null
        _runSettings.value = RunSettings(mode = prefs.lastMode)
        _sessions.value = emptyList()
        _chat.value = ChatState()
        _workspace.value = null
        _settings.value = null
        _usage.value = null
        _approvals.value = emptyList()
        _questions.value = emptyList()
        _activeRuns.value = emptyList()
        _resumedSession.value = null
        _sessionClosed.value = null
        _error.value = null
        _schedule.value = emptyList()
        _artifacts.value = emptyList()
        _artifactDownloads.value = emptyMap()
        lastConnected = false
    }

    fun newChat() {
        openRevision += 1
        restoringSession = false
        pendingLive.clear()
        prefs.lastSessionId = null
        _chat.value = ChatState()
        _artifacts.value = emptyList()
        _artifactDownloads.value = emptyMap()
    }

    fun leaveChat() {
        openRevision += 1
        restoringSession = false
        pendingLive.clear()
        prefs.lastSessionId = null
        _artifacts.value = emptyList()
        _artifactDownloads.value = emptyMap()
    }

    suspend fun deleteSession(id: String) {
        client.rpc(Methods.SESSIONS_DELETE, buildJsonObject { put("sessionId", id) })
        removeSessionLocally(id)
    }

    /** 本机删除与远端广播走同一个收敛入口，避免两套清理逻辑。 */
    private fun removeSessionLocally(id: String) {
        _sessions.update { list -> list.filterNot { it.id == id } }
        _activeRuns.update { runs -> runs.filterNot { it.sessionId == id } }
        if (_chat.value.sessionId == id) {
            newChat()
            _sessionClosed.value = id
        }
    }

    fun selectModel(model: ModelInfo) {
        _selectedModel.value = model
        prefs.lastProvider = model.provider
        prefs.lastModel = model.id
    }

    fun selectRunMode(mode: String) {
        if (mode != "agent" && mode != "creator") return
        _runSettings.update { it.copy(mode = mode) }
        prefs.lastMode = mode
    }

    fun selectReasoning(effort: String) {
        val model = _selectedModel.value ?: return
        if (effort.isNotEmpty() && effort !in model.reasoningEfforts) return
        _runSettings.update { it.copy(reasoning = effort) }
        prefs.setReasoningFor(model.provider, model.id, effort)
    }

    fun clearError() {
        _error.value = null
    }

    // ---- 定时任务：数据在电脑端，手机端只做转发与展示 ----

    suspend fun refreshSchedule() {
        if (_scheduleLoading.value) return
        _scheduleLoading.value = true
        try {
            _schedule.value = fetchSchedule()
        } catch (error: Exception) {
            _error.value = error.message ?: "读取定时任务失败"
        } finally {
            _scheduleLoading.value = false
        }
    }

    /** 连接建立时静默预热：电脑端没装 schedule 插件只是空列表，不该弹错误。 */
    private suspend fun refreshScheduleQuietly() {
        runCatching { _schedule.value = fetchSchedule() }
    }

    private suspend fun fetchSchedule(): List<ScheduleTask> {
        val result = client.rpc(
            Methods.SCHEDULE_LIST,
            buildJsonObject {
                put("limit", 200)
                put("offset", 0)
            },
        )
        val items = (result as? JsonObject)?.arr("items") ?: JsonArray(emptyList())
        return items.mapNotNull { row -> (row as? JsonObject)?.let(::parseScheduleTask) }
    }

    suspend fun createSchedule(payload: JsonObject) {
        val result = client.rpc(Methods.SCHEDULE_CREATE, payload)
        // 电脑端会带回最新完整列表，不必再拉一遍。
        applyScheduleList(result)
    }

    suspend fun setScheduleActive(id: String, active: Boolean) {
        val result = client.rpc(
            Methods.SCHEDULE_EDIT,
            buildJsonObject {
                put("id", id)
                put("action", "update")
                put("active", active)
            },
        )
        applyScheduleList(result)
    }

    suspend fun deleteSchedule(id: String) {
        val result = client.rpc(
            Methods.SCHEDULE_EDIT,
            buildJsonObject {
                put("id", id)
                put("action", "delete")
            },
        )
        applyScheduleList(result)
    }

    /** 立即执行一次：不影响下一次发生时间，返回的是被更新的那条任务。 */
    suspend fun runSchedule(id: String) {
        client.rpc(Methods.SCHEDULE_RUN, buildJsonObject { put("id", id) })
        _schedule.value = fetchSchedule()
    }

    /** schedule.edit 返回单条任务，schedule.create 返回任务对象；都按单条处理后再重拉列表。 */
    private suspend fun applyScheduleList(result: kotlinx.serialization.json.JsonElement) {
        val obj = result as? JsonObject
        val items = obj?.arr("items")
        if (items != null) {
            _schedule.value = items.mapNotNull { row -> (row as? JsonObject)?.let(::parseScheduleTask) }
        } else {
            _schedule.value = fetchSchedule()
        }
    }

    // ---- 产物交付：清单在电脑端生成，字节分块读回后落到手机下载目录 ----

    /** 打开会话时拉一次清单；旧宿主没装 tool-deliver 插件时保持空列表，不打扰用户。 */
    suspend fun refreshArtifacts(sessionId: String) {
        val result = runCatching {
            client.rpc(Methods.ARTIFACTS_LIST, buildJsonObject { put("sessionId", sessionId) })
        }.onFailure {
            // 旧宿主没有该插件时这里是 unknownMethod；留痕方便排查「文件没出现」。
            Log.w(TAG, "读取产物清单失败: ${it.message}")
        }.getOrNull() ?: return
        val items = (result as? JsonArray)
            ?.mapNotNull { (it as? JsonObject)?.let(::parseArtifact) }
            ?: return
        // 回包期间用户可能已经切走，别把上一会话的产物贴到新会话上。
        if (_chat.value.sessionId != sessionId) return
        _artifacts.value = items
    }

    /** 下载并落盘；完成后条目变成「打开」，由界面决定是否拉起系统应用。 */
    fun downloadArtifact(item: ArtifactInfo) {
        if (_artifactDownloads.value[item.id] is ArtifactDownload.Running) return
        _artifactDownloads.update { it + (item.id to ArtifactDownload.Running(0L, item.size)) }
        scope.launch {
            try {
                val uri = downloader.download(
                    artifact = item,
                    onProgress = { sent, total ->
                        _artifactDownloads.update { it + (item.id to ArtifactDownload.Running(sent, total)) }
                    },
                ) { offset, length -> readArtifactChunk(item.path, offset, length) }
                _artifactDownloads.update { it + (item.id to ArtifactDownload.Done(uri)) }
            } catch (error: Exception) {
                _artifactDownloads.update {
                    it + (item.id to ArtifactDownload.Failed(error.message ?: "下载失败"))
                }
            }
        }
    }

    /** 已下载的直接打开，未下载的先下载（再点一次「打开」）。 */
    fun openArtifact(item: ArtifactInfo) {
        when (val state = _artifactDownloads.value[item.id]) {
            is ArtifactDownload.Done -> downloader.open(state.uri, item.name)
            is ArtifactDownload.Running -> Unit
            else -> downloadArtifact(item)
        }
    }

    private suspend fun readArtifactChunk(path: String, offset: Long, length: Int): ArtifactChunk {
        val result = client.rpc(
            Methods.ARTIFACTS_READ,
            buildJsonObject {
                put("path", path)
                put("offset", offset)
                put("length", length)
            },
        ) as? JsonObject ?: error("读取产物失败")
        val data = result.str("data").orEmpty()
        return ArtifactChunk(
            data = if (data.isEmpty()) ByteArray(0) else Base64.decode(data, Base64.DEFAULT),
            done = result.bool("done") == true,
            total = result.long("size") ?: 0L,
        )
    }

    suspend fun refreshSessions() {
        if (_sessionsLoading.value) return
        _sessionsLoading.value = true
        try {
            val result = client.rpc(
                Methods.SESSIONS_LIST,
                buildJsonObject {
                    put("limit", 50)
                    put("offset", 0)
                },
            )
            val items = (result as? JsonObject)?.arr("items") ?: JsonArray(emptyList())
            _sessions.value = items.mapNotNull { parseSession(it as? JsonObject ?: return@mapNotNull null) }
            refreshActiveRuns()
        } catch (error: Exception) {
            _error.value = error.message ?: "读取会话失败"
        } finally {
            _sessionsLoading.value = false
        }
    }

    suspend fun loadModels() {
        try {
            val result = client.rpc(Methods.MODELS_LIST) as? JsonArray ?: return
            val parsed = result.mapNotNull { row ->
                (row as? JsonObject)?.let(::parseModelInfo)
            }
            _models.value = parsed
            val current = _selectedModel.value
            val match = parsed.find { it.provider == current?.provider && it.id == current?.id }
            if (match != null) {
                _selectedModel.value = match
            } else if (parsed.isNotEmpty()) {
                selectModel(parsed.first())
            }
        } catch (error: Exception) {
            _error.value = error.message ?: "读取模型失败"
        }
    }

    /**
     * silent = true 用于任务运行中的补读：不清空界面、不覆盖当前 run 与流式文本，
     * 只在历史到达后把缺失的事件补上，避免运行中整页重绘。
     */
    suspend fun openSession(id: String, remember: Boolean = true, silent: Boolean = false) {
        val revision = ++openRevision
        val previous = _chat.value
        restoringSession = true
        pendingLive.clear()
        if (remember) prefs.lastSessionId = id
        if (!silent || previous.sessionId != id) _chat.value = ChatState(sessionId = id, loading = true)
        try {
            val result = client.rpc(
                Methods.SESSIONS_READ,
                buildJsonObject { put("sessionId", id) },
            ) as? JsonObject
            val events = result?.arr("events") ?: JsonArray(emptyList())
            // 即使 active 快照暂时失败，也不能让历史回包抹掉恢复期间的实时状态。
            val active = runCatching { fetchActiveRuns() }.getOrDefault(emptyList())
            if (revision != openRevision) return
            _activeRuns.value = active
            val restored = parseHistory(id, events)
            val run = active.firstOrNull { it.sessionId == id }
            val keepLive = silent && previous.sessionId == id && previous.running
            _chat.value = when {
                // 运行中的补读：保留前端的 run 与已收到的流式文本，只补历史缺的部分。
                keepLive -> restored.copy(
                    running = true,
                    runId = previous.runId ?: run?.runId,
                    streamingText = if (previous.streamingText.isNotBlank()) {
                        previous.streamingText
                    } else {
                        run?.streamingText.orEmpty()
                    },
                    streamingReasoning = if (previous.streamingReasoning.isNotBlank()) {
                        previous.streamingReasoning
                    } else {
                        run?.streamingReasoning.orEmpty()
                    },
                    lastSeq = maxOf(restored.lastSeq, previous.lastSeq),
                )
                run != null -> restored.copy(
                    running = true,
                    runId = run.runId,
                    streamingText = run.streamingText,
                    streamingReasoning = run.streamingReasoning,
                )
                else -> restored
            }
            if (revision == openRevision) refreshArtifacts(id)
        } catch (error: Exception) {
            if (revision != openRevision) return
            if (!silent) {
                _chat.value = ChatState(sessionId = id, loading = false, error = error.message ?: "读取会话失败")
            }
        } finally {
            if (revision == openRevision) {
                restoringSession = false
                // 读取期间收到的实时事件按 seq 回放；历史已包含的会被去重跳过。
                val buffered = pendingLive.toList()
                pendingLive.clear()
                Log.d(TAG, "flush buffered=${buffered.size} chat=${_chat.value.runId}/${_chat.value.sessionId}")
                for (event in buffered) handleAgentEvent(event)
            }
        }
    }

    /** 只刷新活动运行快照；恢复交给 openSession，运行中不在这里整页重读。 */
    suspend fun refreshActiveRuns() {
        _activeRuns.value = runCatching { fetchActiveRuns() }.getOrDefault(emptyList())
    }

    /**
     * 重连后对齐「本地这一轮还在跑」的状态：电脑端可能已经重启（例如热重启），
     * 原来的 run 早就不在了。不清理的话手机会一直转圈，发送也会被 running 直接挡掉。
     */
    private suspend fun reconcileRunningState() {
        val chat = _chat.value
        if (!chat.running) return
        val runs = runCatching { fetchActiveRuns() }.getOrNull() ?: return
        _activeRuns.value = runs
        val alive = runs.any { run ->
            (chat.runId != null && run.runId == chat.runId) ||
            (!chat.sessionId.isNullOrBlank() && run.sessionId == chat.sessionId)
        }
        if (alive) return
        clearLocalRun(chat.runId)
    }

    /** 电脑端已经没有这个 run：收起本地运行态，并按需补读一次历史（不整页重绘）。 */
    private suspend fun clearLocalRun(runId: String?) {
        val chat = _chat.value
        if (runId != null && chat.runId != null && chat.runId != runId) return
        val sessionId = chat.sessionId
        _chat.update {
            it.copy(
                running = false,
                runId = null,
                loading = false,
                streamingText = "",
                streamingReasoning = "",
            )
        }
        if (!sessionId.isNullOrBlank()) openSession(sessionId, remember = false, silent = true)
    }

    private suspend fun fetchActiveRuns(): List<ActiveRunInfo> =
        parseActiveRuns(client.rpc(Methods.AGENT_ACTIVE) as? JsonArray)

    /** 工作区状态以电脑端为准：手机只是显示与转发选择。 */
    suspend fun loadWorkspace() {
        _workspaceLoading.value = true
        try {
            val info = parseWorkspaceInfo(client.rpc(Methods.WORKSPACE_STATE) as? JsonObject)
            if (info != null) applyWorkspace(info)
        } finally {
            _workspaceLoading.value = false
        }
    }

    suspend fun selectWorkspace(path: String) {
        val info = parseWorkspaceInfo(
            client.rpc(Methods.WORKSPACE_SELECT, buildJsonObject { put("path", path) }) as? JsonObject,
        )
        if (info != null) applyWorkspace(info)
    }

    suspend fun addWorkspaceExtra(path: String) {
        val info = parseWorkspaceInfo(
            client.rpc(Methods.WORKSPACE_ADD_EXTRA, buildJsonObject { put("path", path) }) as? JsonObject,
        )
        if (info != null) applyWorkspace(info)
    }

    suspend fun removeWorkspaceExtra(path: String) {
        val info = parseWorkspaceInfo(
            client.rpc(Methods.WORKSPACE_REMOVE_EXTRA, buildJsonObject { put("path", path) }) as? JsonObject,
        )
        if (info != null) applyWorkspace(info)
    }

    /** 列出一个工作区目录：空串表示目标文件夹根目录。 */
    suspend fun listWorkDir(path: String): List<FileEntry> {
        val params = buildJsonObject { if (path.isNotEmpty()) put("path", path) }
        val result = client.rpc(Methods.FS_LIST, params) as? JsonObject
        return parseFileEntries(result?.arr("entries"))
    }

    /** 在电脑上浏览目录，用于选择目标文件夹或附加目录。 */
    suspend fun browseDirectories(path: String): BrowseInfo? {
        val params = buildJsonObject { if (path.isNotEmpty()) put("path", path) }
        return parseBrowseInfo(client.rpc(Methods.FS_BROWSE, params) as? JsonObject)
    }

    private fun applyWorkspace(info: WorkspaceInfo) {
        if (_workspace.value == info) return
        _workspace.value = info
        _workspaceVersion.update { it + 1 }
    }

    /** 设置页只读数据；打开设置页或点刷新时调用。 */
    suspend fun loadSettings() {
        _settingsLoading.value = true
        try {
            val snapshot = parseSettingsSnapshot(client.rpc(Methods.SETTINGS_DATA) as? JsonObject)
            _settings.value = snapshot
        } finally {
            _settingsLoading.value = false
        }
    }

    /** 厂商用量快照；打开用量页或点刷新时调用。 */
    suspend fun loadUsage() {
        if (_usageLoading.value) return
        _usageLoading.value = true
        try {
            val snapshot = parseUsageSnapshot(client.rpc(Methods.USAGE_SNAPSHOT) as? JsonObject)
            _usage.value = snapshot
        } catch (error: Exception) {
            // 电脑端未升级（没有 usage.snapshot）或查询失败：保留旧数据并提示，不让异常冒泡崩溃。
            _error.value = error.message ?: "读取用量失败"
        } finally {
            _usageLoading.value = false
        }
    }

    private fun parseActiveRuns(result: JsonArray?): List<ActiveRunInfo> {
        if (result == null) return emptyList()
        return result.mapNotNull { raw ->
            val obj = raw as? JsonObject ?: return@mapNotNull null
            val runId = obj.str("runId") ?: return@mapNotNull null
            ActiveRunInfo(
                runId = runId,
                sessionId = obj.str("sessionId"),
                origin = obj.str("origin"),
                startedAt = obj.str("startedAt"),
                streamingText = obj.str("streamingText").orEmpty(),
                streamingReasoning = obj.str("streamingReasoning").orEmpty(),
            )
        }
    }

    fun send(prompt: String, images: List<RemoteImage> = emptyList()) {
        val text = prompt.trim()
        if (text.isEmpty()) return
        val current = _chat.value
        if (current.running) return
        val runId = UUID.randomUUID().toString()
        val settings = _runSettings.value
        _chat.update {
            it.copy(
                running = true,
                runId = runId,
                streamingText = "",
                streamingReasoning = "",
                error = null,
            )
        }
        val params = buildJsonObject {
            put("runId", runId)
            put("prompt", text)
            current.sessionId?.let { put("sessionId", it) }
            put("mode", settings.mode)
            if (settings.reasoning.isNotEmpty()) put("reasoning", settings.reasoning)
            _selectedModel.value?.let {
                put("provider", it.provider)
                put("model", it.id)
            }
            if (images.isNotEmpty()) {
                put("images", buildJsonArray {
                    images.forEach { image ->
                        add(buildJsonObject {
                            put("mediaType", image.mediaType)
                            put("data", image.data)
                            image.name?.let { put("name", it) }
                        })
                    }
                })
            }
        }
        scope.launch {
            try {
                val result = client.rpc(Methods.AGENT_RUN, params) as? JsonObject
                val sessionId = result?.str("sessionId")
                val usage = parseUsage(result?.obj("usage"))
                _chat.update { chat ->
                    if (chat.runId != runId) return@update chat
                    val withSession = chat.copy(sessionId = chat.sessionId ?: sessionId)
                    withSession.sessionId?.let { prefs.lastSessionId = it }
                    // RPC 回复可能先于 turn/end：补 usage，但不提前结束服务端仍活动的 run。
                    val last = withSession.turns.lastOrNull()
                    if (usage != null && last != null && last.usage == null) {
                        withSession.replaceLast(last.copy(usage = usage))
                    } else {
                        withSession
                    }
                }
                refreshSessions()
                // 会话 id 到这一步才确定，补拉一次产物（含本轮改动兜底）。
                sessionId?.let { refreshArtifacts(it) }
            } catch (error: Exception) {
                _chat.update { chat ->
                    if (chat.runId != runId) return@update chat
                    closeTurn(chat, System.currentTimeMillis(), null).copy(
                        runId = null,
                        error = error.message ?: "发送失败",
                    )
                }
            }
        }
    }

    /**
     * 把附件字节分块上传到电脑端，返回落盘后的绝对路径。
     * 路径由 uploadId + 文件名推导，中途断线重连也能按 offset 续传。
     */
    suspend fun uploadAttachment(
        name: String,
        bytes: ByteArray,
        onProgress: (sent: Long, total: Long) -> Unit = { _, _ -> },
    ): String = withContext(Dispatchers.IO) {
        val uploadId = UUID.randomUUID().toString().replace("-", "")
        var offset = 0
        var path = ""
        while (true) {
            val end = minOf(offset + UPLOAD_CHUNK, bytes.size)
            val chunk = bytes.copyOfRange(offset, end)
            val result = client.rpc(
                Methods.FILES_UPLOAD,
                buildJsonObject {
                    put("uploadId", uploadId)
                    put("name", name)
                    put("offset", offset)
                    put("data", Base64.encodeToString(chunk, Base64.NO_WRAP))
                    put("done", end >= bytes.size)
                },
            ) as? JsonObject ?: error("上传失败：${name}")
            path = result.str("path") ?: error("上传失败：${name}")
            offset = end
            onProgress(offset.toLong(), bytes.size.toLong())
            if (offset >= bytes.size) break
        }
        path
    }

    /** 读取系统选择器 Uri 的字节；统一走 IO 线程，避免大文件卡 UI。 */
    suspend fun readAttachment(attachment: PendingAttachment): ByteArray =
        withContext(Dispatchers.IO) { readAttachmentBytes(appContext, attachment) }

    fun cancel() {
        val runId = _chat.value.runId ?: return
        // 服务端状态是最终事实：能取消就等 turn/end；取消不了说明这个 run 已经不在了
        // （例如电脑端重启过），本地必须收尾，否则会一直转圈。
        scope.launch {
            val cancelled = runCatching {
                (client.rpc(
                    Methods.AGENT_CANCEL,
                    buildJsonObject { put("runId", runId) },
                ) as? JsonObject)?.bool("cancelled") == true
            }.getOrDefault(false)
            if (!cancelled) clearLocalRun(runId)
        }
    }

    fun answerApproval(id: String, allow: Boolean) {
        _approvals.update { list -> list.filterNot { it.id == id } }
        scope.launch {
            runCatching {
                client.rpc(
                    Methods.APPROVALS_ANSWER,
                    buildJsonObject {
                        put("id", id)
                        put("allow", allow)
                    },
                )
            }
        }
    }

    fun answerQuestion(question: QuestionUi, selections: Map<String, Set<String>>, customs: Map<String, String>) {
        _questions.update { list -> list.filterNot { it.id == question.id } }
        val answers = buildJsonArray {
            for (item in question.questions) {
                val selected = selections[item.id].orEmpty()
                val custom = customs[item.id]?.trim().orEmpty()
                add(
                    buildJsonObject {
                        put("id", item.id)
                        put("selected", buildJsonArray { selected.forEach { add(kotlinx.serialization.json.JsonPrimitive(it)) } })
                        if (custom.isNotEmpty()) put("custom", custom)
                    },
                )
            }
        }
        val params = buildJsonObject {
            put("requestId", question.id)
            put("reply", buildJsonObject { put("answers", answers) })
        }
        scope.launch {
            runCatching { client.rpc(Methods.QUESTIONS_ANSWER, params) }
        }
    }

    private fun parseSession(obj: JsonObject): SessionSummary? {
        val id = obj.str("id") ?: return null
        val title = obj.str("title")?.takeIf { it.isNotBlank() } ?: "新会话"
        val updatedAt = obj.str("updatedAt") ?: ""
        // 新协议给 turnCount；旧服务端只有 messageCount（旧口径按条），退回它保持可用。
        val turnCount = obj.int("turnCount") ?: obj.int("messageCount") ?: 0
        return SessionSummary(
            id = id,
            title = title,
            updatedAt = updatedAt,
            updatedAtLabel = obj.str("updatedAtLabel")?.takeIf { it.isNotBlank() },
            turnCount = turnCount,
            status = parseSessionStatus(obj.str("status")),
            model = obj.str("model"),
            provider = obj.str("provider"),
        )
    }

    private fun parseHistory(sessionId: String, events: JsonArray): ChatState {
        var chat = ChatState(sessionId = sessionId, loading = false)
        for (raw in events) {
            val event = raw as? JsonObject ?: continue
            chat = applyEvent(chat, event)
        }
        val title = if (chat.title == "新会话") {
            chat.turns.firstOrNull { it.user.isNotBlank() }?.user?.take(40) ?: chat.title
        } else {
            chat.title
        }
        return chat.copy(
            title = title,
            loading = false,
            running = false,
            streamingText = "",
            streamingReasoning = "",
        )
    }

    private fun handleEvent(obj: JsonObject) {
        val topic = obj.str("topic") ?: return
        val payload = obj.obj("payload") ?: return
        when (topic) {
            "agent/event" -> if (restoringSession) pendingLive.add(payload) else handleAgentEvent(payload)
            "agent/delta" -> handleDelta(payload)
            "agent/state" -> handleRunState(payload)
            "approval/request" -> {
                val id = payload.str("id") ?: return
                val item = ApprovalUi(
                    id = id,
                    title = payload.str("title") ?: "需要确认",
                    detail = payload.str("detail"),
                    reason = payload.str("reason"),
                )
                _approvals.update { list -> list.filterNot { it.id == id } + item }
            }
            "approval/settled" -> {
                val id = payload.str("id") ?: return
                _approvals.update { list -> list.filterNot { it.id == id } }
            }
            "question/request", "question/pending" -> {
                val request = parseQuestion(payload) ?: return
                _questions.update { list -> list.filterNot { it.id == request.id } + request }
            }
            "question/settled" -> {
                val requestId = payload.str("requestId") ?: return
                _questions.update { list -> list.filterNot { it.id == requestId } }
            }
            "session/deleted" -> {
                val id = payload.str("id") ?: return
                removeSessionLocally(id)
            }
            "workspace/changed" -> {
                val info = parseWorkspaceInfo(payload) ?: return
                applyWorkspace(info)
                // 会话按目录归属，换了工作区列表也要跟着换。
                scope.launch { refreshSessions() }
            }
            "artifact/delivered" -> {
                val item = parseArtifact(payload) ?: return
                val sessionId = payload.str("sessionId")
                // 新会话首轮开始时会话 id 还没回到手机上，此时只认「正在运行」的那一轮。
                val current = _chat.value
                val mine = sessionId != null && sessionId == current.sessionId
                val pending = current.sessionId == null && current.running
                if (!mine && !pending) return
                // 同一文件重复交付只保留一条，最新的排在最前面。
                _artifacts.update { list -> listOf(item) + list.filterNot { it.id == item.id } }
            }
        }
    }

    private fun handleRunState(payload: JsonObject) {
        _activeRuns.value = parseActiveRuns(payload.arr("runs"))
        if (payload.bool("active") == true) return
        val chat = _chat.value
        val eventRun = payload.str("runId")
        val sessionId = payload.str("sessionId") ?: chat.sessionId
        scope.launch {
            // turn/end 正常到达时已经收尾；这里只兜底漏收（断线、进程重启），避免整页重读。
            if (chat.running && sessionId != null && sessionId == chat.sessionId &&
                (eventRun == null || chat.runId == eventRun)
            ) {
                openSession(sessionId, remember = false, silent = true)
            }
            // 列表状态要跟着变：运行中 → 绿勾 / 中断。
            refreshSessions()
            // 定时任务等后台跑完的会话不会走 send()，在这里补拉产物。
            _chat.value.sessionId?.let { refreshArtifacts(it) }
        }
    }

    private fun handleAgentEvent(payload: JsonObject) {
        val event = payload.obj("event") ?: return
        val eventRun = payload.str("runId") ?: return
        val eventSession = event.str("sessionId") ?: payload.str("sessionId")
        val current = _chat.value
        if (eventSession != null) {
            _activeRuns.update { runs ->
                runs.filterNot { it.runId == eventRun } + ActiveRunInfo(eventRun, eventSession, payload.str("origin"))
            }
        }
        val sameRun = current.runId != null && current.runId == eventRun
        val sameSession = current.sessionId != null && eventSession != null && current.sessionId == eventSession
        if (!sameRun && !sameSession) {
            Log.d(TAG, "skip ${event.str("type")} run=$eventRun session=$eventSession chat=${current.runId}/${current.sessionId}")
            return
        }
        val seq = event.long("seq") ?: 0L
        if (seq <= current.lastSeq) return
        _chat.update { chat ->
            if (chat.sessionId != null && eventSession != null && chat.sessionId != eventSession) return@update chat
            applyEvent(chat.copy(runId = eventRun, running = true), event)
        }
    }

    /** 历史回放与实时推送共用同一套事件解释，避免两处逻辑漂移。 */
    private fun applyEvent(chat: ChatState, event: JsonObject): ChatState {
        val type = event.str("type") ?: return chat
        val data = event.obj("data") ?: JsonObject(emptyMap())
        val at = parseTimestamp(event.str("ts")) ?: System.currentTimeMillis()
        val eventSession = event.str("sessionId")
        if (chat.sessionId != null && eventSession != null && chat.sessionId != eventSession) return chat
        val withSession = if (chat.sessionId == null && eventSession != null) {
            chat.copy(sessionId = eventSession)
        } else {
            chat
        }
        val seq = event.long("seq") ?: 0L
        val base = if (seq <= withSession.lastSeq) {
            return withSession
        } else {
            withSession.copy(lastSeq = seq)
        }

        return when (type) {
            "session/meta" -> {
                val title = data.str("title")?.takeIf { it.isNotBlank() }
                if (title != null) base.copy(title = title) else base
            }
            "message" -> {
                val message = data.obj("message")
                if (message != null) applyMessage(base, message, at) else base
            }
            "tool/start" -> {
                val callId = data.str("callId") ?: return base
                mutateLastTurn(base, at) { turn ->
                    upsertTool(
                        turn = turn,
                        callId = callId,
                        name = data.str("name"),
                        args = data.scalar("arguments"),
                        status = ToolStatus.Running,
                        output = null,
                    )
                }
            }
            "tool/progress" -> {
                val callId = data.str("callId") ?: return base
                val progress = data.str("message").orEmpty()
                mutateLastTurn(base, at) { turn ->
                    val tool = toolOf(turn, callId)
                    val output = listOfNotNull(
                        tool?.output?.takeIf { it.isNotBlank() },
                        progress.takeIf { it.isNotBlank() },
                    ).joinToString("\n")
                    upsertTool(turn, callId, tool?.name, null, tool?.status, output)
                }
            }
            "tool/result" -> {
                val callId = data.str("callId") ?: return base
                mutateLastTurn(base, at) { turn ->
                    val status = if (data.bool("ok") == false) ToolStatus.Failed else ToolStatus.Done
                    val withTool = upsertTool(
                        turn = turn,
                        callId = callId,
                        name = data.str("name"),
                        args = null,
                        status = status,
                        output = data.str("content").orEmpty(),
                    )
                    if (status == ToolStatus.Failed) return@mutateLastTurn withTool
                    val changes = parseChanges(data.obj("data"))
                    collectChanges(attachToolChanges(withTool, callId, changes), changes)
                }
            }
            "turn/start" -> {
                val opened = if (base.turns.isEmpty() || base.turns.last().endedAt != null) {
                    openTurn(base, at)
                } else {
                    base
                }
                opened.copy(running = true).replaceLast(
                    opened.turns.last().copy(
                        modelId = data.str("model") ?: opened.turns.last().modelId,
                        contextWindow = data.int("contextWindow") ?: opened.turns.last().contextWindow,
                    ),
                )
            }
            "turn/end" -> closeTurn(base, at, parseUsage(data.obj("usage")))
            "error" -> {
                val message = data.str("message") ?: "运行失败"
                val opened = if (base.turns.isEmpty()) openTurn(base, at) else base
                opened.replaceLast(opened.turns.last().copy(error = message)).copy(
                    running = false,
                    streamingText = "",
                    streamingReasoning = "",
                )
            }
            else -> base
        }
    }

    private fun parseTimestamp(value: String?): Long? {
        if (value.isNullOrBlank()) return null
        return runCatching { java.time.Instant.parse(value).toEpochMilli() }.getOrNull()
    }

    private fun openTurn(chat: ChatState, at: Long): ChatState = chat.copy(
        turns = chat.turns + ChatTurn(
            key = (chat.turns.lastOrNull()?.key ?: 0L) + 1,
            startedAt = at,
        ),
        streamingText = "",
        streamingReasoning = "",
    )

    private fun ChatState.replaceLast(turn: ChatTurn): ChatState =
        copy(turns = turns.dropLast(1) + turn)

    private fun mutateLastTurn(chat: ChatState, at: Long, transform: (ChatTurn) -> ChatTurn): ChatState {
        val opened = if (chat.turns.isEmpty()) openTurn(chat, at) else chat
        return opened.replaceLast(transform(opened.turns.last()))
    }

    /** 收尾：结束当前轮、补上 usage，并把没有返回结果的工具标成失败，避免一直转圈。 */
    private fun closeTurn(chat: ChatState, at: Long, usage: TurnUsage?): ChatState {
        val last = chat.turns.lastOrNull()
        val cleared = chat.copy(running = false, streamingText = "", streamingReasoning = "")
        if (last == null) return cleared
        val mergedUsage = usage ?: last.usage
        if (last.endedAt != null) {
            val updated = if (mergedUsage != null && last.usage == null) last.copy(usage = mergedUsage) else last
            return cleared.replaceLast(updated)
        }
        val settled = last.copy(
            endedAt = at,
            usage = mergedUsage,
            steps = last.steps.map { step ->
                if (step is ChatStep.Tool && step.tool.status == ToolStatus.Running) {
                    ChatStep.Tool(step.tool.copy(status = ToolStatus.Failed, output = unfinishedToolNote(step.tool.output)))
                } else {
                    step
                }
            },
        )
        return cleared.replaceLast(settled)
    }

    private fun unfinishedToolNote(output: String): String {
        val note = "这次工具调用没有返回结果（本轮已结束）。"
        return if (output.isBlank()) note else "$output\n$note"
    }

    private fun toolOf(turn: ChatTurn, callId: String): ChatTool? =
        turn.steps.lastOrNull { it is ChatStep.Tool && it.tool.callId == callId }
            ?.let { (it as ChatStep.Tool).tool }

    private fun upsertTool(
        turn: ChatTurn,
        callId: String,
        name: String?,
        args: String?,
        status: ToolStatus?,
        output: String?,
    ): ChatTurn {
        val steps = turn.steps.toMutableList()
        val index = steps.indexOfLast { it is ChatStep.Tool && it.tool.callId == callId }
        if (index >= 0) {
            val old = (steps[index] as ChatStep.Tool).tool
            steps[index] = ChatStep.Tool(
                old.copy(
                    name = name ?: old.name,
                    args = args ?: old.args,
                    status = status ?: old.status,
                    output = output ?: old.output,
                ),
            )
        } else {
            steps.add(
                ChatStep.Tool(
                    ChatTool(
                        callId = callId,
                        name = name ?: "tool",
                        args = args.orEmpty(),
                        status = status ?: ToolStatus.Running,
                        output = output.orEmpty(),
                    ),
                ),
            )
        }
        return turn.copy(steps = steps)
    }

    private fun sumCount(left: Int?, right: Int?): Int? =
        if (left == null) right else if (right == null) left else left + right

    /** 同一文件多次写盘要累加，结尾统计只展示一行。 */
    private fun mergeChanges(existing: List<FileChange>, incoming: List<FileChange>): List<FileChange> {
        if (incoming.isEmpty()) return existing
        val merged = LinkedHashMap<String, FileChange>()
        existing.forEach { merged[it.full] = it }
        for (change in incoming) {
            val previous = merged[change.full]
            merged[change.full] = FileChange(
                path = previous?.path ?: change.path,
                full = change.full,
                added = sumCount(previous?.added, change.added),
                removed = sumCount(previous?.removed, change.removed),
                created = previous?.created == true || change.created,
            )
        }
        return merged.values.toList()
    }

    private fun collectChanges(turn: ChatTurn, changes: List<FileChange>): ChatTurn =
        if (changes.isEmpty()) turn else turn.copy(changes = mergeChanges(turn.changes, changes))

    /** 工具行自己也要显示改动行数（write / edit 的数字），和回合结尾的改动卡同源。 */
    private fun attachToolChanges(turn: ChatTurn, callId: String, changes: List<FileChange>): ChatTurn {
        if (changes.isEmpty()) return turn
        val steps = turn.steps.toMutableList()
        val index = steps.indexOfLast { it is ChatStep.Tool && it.tool.callId == callId }
        if (index < 0) return turn
        val tool = (steps[index] as ChatStep.Tool).tool
        steps[index] = ChatStep.Tool(tool.copy(changes = mergeChanges(tool.changes, changes)))
        return turn.copy(steps = steps)
    }

    /** 无 source 标记的历史后台命令回执：按固定前缀识别，避免被当成用户发言。 */
    private val hostShellNotice = Regex("^\\s*\\[(?:后台命令已结束|命令已结束)\\]")

    private fun isHostShellNotice(text: String): Boolean = hostShellNotice.containsMatchIn(text)

    private fun applyMessage(chat: ChatState, message: JsonObject, at: Long): ChatState {
        val role = message.str("role") ?: return chat
        return when (role) {
            // source 标记的是宿主注入的上下文消息（如技能目录、回合预算），不对用户展示。
            "user" -> {
                val text = messageText(message)
                // 早期版本的后台命令回执没写 source：它们同样不是用户输入，
                // 否则会把正在进行的这一轮切断，看起来像任务中途重启。
                if (text.isBlank() || message["source"] != null || isHostShellNotice(text)) return chat
                val closed = closePreviousTurn(chat, at)
                closed.replaceLast(closed.turns.last().copy(user = text))
            }
            "assistant" -> applyAssistant(chat, message, at)
            "tool" -> {
                val callId = message.str("toolCallId") ?: return chat
                val status = if (message.bool("isError") == true) ToolStatus.Failed else ToolStatus.Done
                mutateLastTurn(chat, at) { turn ->
                    upsertTool(turn, callId, message.str("name"), null, status, messageText(message))
                }
            }
            else -> chat
        }
    }

    /** 用户消息开启新的一轮；上一轮还没结束（中断/异常）时在这里补上结束时间。 */
    private fun closePreviousTurn(chat: ChatState, at: Long): ChatState {
        val last = chat.turns.lastOrNull()
        val closed = when {
            last == null -> chat
            last.user.isBlank() && last.steps.isEmpty() && last.response.isBlank() -> chat.copy(
                turns = chat.turns.dropLast(1),
                streamingText = "",
                streamingReasoning = "",
            )
            last.endedAt == null -> chat.replaceLast(last.copy(endedAt = at))
            else -> chat
        }
        return openTurn(closed, at)
    }

    private fun applyAssistant(chat: ChatState, message: JsonObject, at: Long): ChatState {
        val opened = if (chat.turns.isEmpty() || chat.turns.last().endedAt != null) {
            openTurn(chat, at)
        } else {
            chat
        }
        var turn = opened.turns.last().copy(calls = opened.turns.last().calls + 1)
        for (block in assistantBlocks(message)) {
            turn = when (block) {
                is AssistantBlock.Reasoning -> turn.copy(steps = turn.steps + ChatStep.Reasoning(block.text))
                is AssistantBlock.Text -> if (block.hasToolAfter) {
                    turn.copy(steps = turn.steps + ChatStep.Narration(block.text))
                } else {
                    val response = listOf(turn.response, block.text)
                        .filter { it.isNotBlank() }
                        .joinToString("\n\n")
                    turn.copy(response = response)
                }
                is AssistantBlock.ToolCall -> upsertTool(
                    turn = turn,
                    callId = block.callId,
                    name = block.name,
                    args = block.arguments,
                    status = ToolStatus.Running,
                    output = null,
                )
            }
        }
        return opened.replaceLast(turn).copy(streamingText = "", streamingReasoning = "")
    }

    private fun handleDelta(payload: JsonObject) {
        val eventSession = payload.str("sessionId")
        val eventRun = payload.str("runId") ?: return
        val delta = payload.obj("delta") ?: return
        val kind = delta.str("kind") ?: return
        val text = delta.str("text") ?: return
        _chat.update { chat ->
            // 服务端对同一会话有互斥锁：会话相同即可认领这批流，不必等事件先建立 runId。
            val sameRun = chat.runId != null && chat.runId == eventRun
            val sameSession = chat.sessionId != null && eventSession != null && chat.sessionId == eventSession
            if (!sameRun && !sameSession) return@update chat
            val base = if (chat.runId == null) chat.copy(runId = eventRun, running = true) else chat
            when (kind) {
                "text" -> base.copy(streamingText = base.streamingText + text)
                "reasoning" -> base.copy(streamingReasoning = base.streamingReasoning + text)
                else -> base
            }
        }
    }

    private fun parseQuestion(payload: JsonObject): QuestionUi? {
        val id = payload.str("id") ?: return null
        val sessionId = payload.str("sessionId") ?: return null
        val questions = payload.arr("questions")?.mapNotNull { raw ->
            val obj = raw as? JsonObject ?: return@mapNotNull null
            val questionId = obj.str("id") ?: return@mapNotNull null
            QuestionItemUi(
                id = questionId,
                question = obj.str("question") ?: "",
                header = obj.str("header"),
                detail = obj.str("detail"),
                options = obj.arr("options")?.mapNotNull { optionRaw ->
                    val option = optionRaw as? JsonObject ?: return@mapNotNull null
                    QuestionOptionUi(
                        label = option.str("label") ?: return@mapNotNull null,
                        description = option.str("description"),
                    )
                }.orEmpty(),
                multiSelect = obj.bool("multiSelect") == true,
                required = obj.bool("required") != false,
            )
        }.orEmpty()
        return QuestionUi(id, sessionId, questions)
    }
}
