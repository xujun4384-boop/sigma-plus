package com.sigma.plus.remote.ui

import android.app.Application
import android.os.Build
import android.util.Base64
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.sigma.plus.remote.SigmaRemoteApp
import com.sigma.plus.remote.data.ArtifactInfo
import com.sigma.plus.remote.data.BrowseInfo
import com.sigma.plus.remote.data.PendingAttachment
import com.sigma.plus.remote.data.RemoteImage
import com.sigma.plus.remote.data.buildAttachmentPrompt
import com.sigma.plus.remote.data.ChatState
import com.sigma.plus.remote.data.FileEntry
import com.sigma.plus.remote.data.ModelInfo
import com.sigma.plus.remote.data.PairingLink
import com.sigma.plus.remote.data.QuestionUi
import com.sigma.plus.remote.data.SessionSummary
import com.sigma.plus.remote.service.RemoteBackgroundService
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private companion object {
        /** 内联发送的图片上限：超过就先上传再按路径引用，避免单帧过大。 */
        const val MAX_INLINE_IMAGE_BYTES = 8 * 1024 * 1024
        /** 只传附件不写文字时的默认提示词。 */
        const val DEFAULT_ATTACHMENT_PROMPT = "请查看我上传的附件"
    }

    private val container = (application as SigmaRemoteApp).container
    private val repository = container.repository
    private val prefs = container.prefs

    private val _paired = MutableStateFlow(prefs.hasPairing)
    val paired: StateFlow<Boolean> = _paired.asStateFlow()

    private val _pairing = MutableStateFlow(false)
    val pairing: StateFlow<Boolean> = _pairing.asStateFlow()

    /** 刚绑定成功的电脑：添加流程据此返回主机列表，而不是一直停在配对页。 */
    private val _addedHostId = MutableStateFlow<String?>(null)
    val addedHostId: StateFlow<String?> = _addedHostId.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    /** 附件上传进度：非空时输入区显示状态并禁止重复发送。 */
    private val _attachmentStatus = MutableStateFlow<String?>(null)
    val attachmentStatus: StateFlow<String?> = _attachmentStatus.asStateFlow()

    /** 系统分享面板送进来的文本与文件：界面消费后清空。 */
    val sharedText = container.sharedInbox.text
    val sharedAttachment = container.sharedInbox.attachment

    fun consumeSharedText() {
        container.sharedInbox.consumeText()
    }

    fun consumeSharedAttachment() {
        container.sharedInbox.consumeAttachment()
    }

    val connection = repository.connection
    val models = repository.models
    val selectedModel = repository.selectedModel
    val runSettings = repository.runSettings
    val sessions = repository.sessions
    val sessionsLoading = repository.sessionsLoading
    val chat: StateFlow<ChatState> = repository.chat
    val activeRuns = repository.activeRuns
    val resumedSession = repository.resumedSession
    val sessionClosed = repository.sessionClosed
    val approvals = repository.approvals
    val questions = repository.questions
    val workspace = repository.workspace
    val workspaceVersion = repository.workspaceVersion
    val workspaceLoading = repository.workspaceLoading
    val recentWorkspacePaths = repository.recentWorkspacePaths
    val settings = repository.settings
    val settingsLoading = repository.settingsLoading
    val usage = repository.usage
    val usageLoading = repository.usageLoading
    val schedule = repository.schedule
    val scheduleLoading = repository.scheduleLoading
    val artifacts = repository.artifacts
    val artifactDownloads = repository.artifactDownloads
    val themeMode: StateFlow<String> = container.themeMode
    val hosts = repository.hosts
    val activeHostId = repository.activeHostId

    val deviceName: String = prefs.deviceName ?: Build.MODEL ?: "Android"

    init {
        if (_paired.value) {
            repository.connect()
            container.notifications.start()
            RemoteBackgroundService.start(application)
        }
        viewModelScope.launch {
            repository.error.collect { _error.value = it }
        }
        viewModelScope.launch {
            repository.hosts.collect {
                _paired.value = it.isNotEmpty()
                // 解绑到一台不剩时不需要再常驻后台连接。
                if (it.isEmpty()) RemoteBackgroundService.stop(application)
            }
        }
    }

    fun pair(link: PairingLink) {
        if (_pairing.value) return
        _pairing.value = true
        _error.value = null
        viewModelScope.launch {
            try {
                repository.pair(link)
                _paired.value = true
                _addedHostId.value = link.hostId
                // 绑定成功即开启后台待命，关掉界面也能收到提醒。
                container.notifications.start()
                RemoteBackgroundService.start(getApplication())
            } catch (error: Exception) {
                _error.value = error.message ?: "配对失败"
            } finally {
                _pairing.value = false
            }
        }
    }

    fun switchHost(hostId: String) {
        repository.switchHost(hostId)
        refreshHostState()
    }

    fun removeHost(hostId: String) {
        repository.removeHost(hostId)
        refreshHostState()
    }

    private fun refreshHostState() {
        _paired.value = prefs.hasPairing
        _error.value = null
    }

    fun consumeAddedHost() {
        _addedHostId.value = null
    }

    fun unpair() {
        repository.unpair()
        refreshHostState()
    }

    fun reconnect() {
        repository.connect()
    }

    fun refreshSessions() {
        viewModelScope.launch { repository.refreshSessions() }
    }

    fun openSession(id: String) {
        viewModelScope.launch { repository.openSession(id) }
    }

    /** 滑到顶 / 点了顶部入口时取更早的一页。 */
    fun loadOlder() {
        viewModelScope.launch { repository.loadOlder() }
    }

    fun newChat() {
        repository.newChat()
    }

    fun leaveChat() {
        repository.leaveChat()
    }

    fun deleteSession(id: String) {
        viewModelScope.launch {
            try {
                repository.deleteSession(id)
            } catch (error: Exception) {
                _error.value = error.message ?: "删除会话失败"
            }
        }
    }

    fun send(text: String, attachments: List<PendingAttachment> = emptyList()) {
        if (attachments.isEmpty()) {
            repository.send(text)
            return
        }
        if (repository.chat.value.running || _attachmentStatus.value != null) return
        val prompt = text.trim()
        viewModelScope.launch {
            try {
                val images = mutableListOf<RemoteImage>()
                val paths = mutableListOf<String>()
                for ((index, item) in attachments.withIndex()) {
                    val prefix = "正在上传 ${index + 1}/${attachments.size}：${item.name}"
                    _attachmentStatus.value = prefix
                    val bytes = repository.readAttachment(item)
                    // 模型认的图片格式走 image parts；其它（含 heic 等）先上传再按路径引用。
                    if (item.isImage && bytes.size <= MAX_INLINE_IMAGE_BYTES) {
                        images += RemoteImage(
                            mediaType = item.mimeType,
                            data = Base64.encodeToString(bytes, Base64.NO_WRAP),
                            name = item.name,
                        )
                        continue
                    }
                    paths += repository.uploadAttachment(item.name, bytes) { sent, total ->
                        _attachmentStatus.value = if (total > 0) {
                            "$prefix ${(sent * 100 / total).coerceIn(0, 100)}%"
                        } else {
                            prefix
                        }
                    }
                }
                _attachmentStatus.value = "正在发送…"
                repository.send(
                    buildAttachmentPrompt(paths, prompt.ifBlank { DEFAULT_ATTACHMENT_PROMPT }),
                    images,
                )
            } catch (error: Exception) {
                _error.value = error.message ?: "附件发送失败"
            } finally {
                _attachmentStatus.value = null
            }
        }
    }

    fun cancel() {
        repository.cancel()
    }

    fun selectModel(model: ModelInfo) {
        repository.selectModel(model)
    }

    fun selectRunMode(mode: String) {
        repository.selectRunMode(mode)
    }

    fun selectReasoning(effort: String) {
        repository.selectReasoning(effort)
    }

    fun answerApproval(id: String, allow: Boolean) {
        repository.answerApproval(id, allow)
    }

    fun answerQuestion(question: QuestionUi, selections: Map<String, Set<String>>, customs: Map<String, String>) {
        repository.answerQuestion(question, selections, customs)
    }

    fun clearError() {
        _error.value = null
    }

    suspend fun refreshWorkspace() {
        repository.loadWorkspace()
    }

    suspend fun selectWorkspace(path: String) {
        repository.selectWorkspace(path)
    }

    suspend fun addWorkspaceExtra(path: String) {
        repository.addWorkspaceExtra(path)
    }

    suspend fun removeWorkspaceExtra(path: String) {
        repository.removeWorkspaceExtra(path)
    }

    suspend fun listWorkDir(path: String): List<FileEntry> = repository.listWorkDir(path)

    suspend fun browseDirectories(path: String): BrowseInfo? = repository.browseDirectories(path)

    suspend fun refreshSettings() {
        repository.loadSettings()
    }

    suspend fun refreshUsage() {
        repository.loadUsage()
    }

    suspend fun refreshSchedule() {
        repository.refreshSchedule()
    }

    /** 新建定时任务：字段与电脑端一致，手机只负责收集最简单的输入。 */
    suspend fun createSchedule(payload: kotlinx.serialization.json.JsonObject) {
        try {
            repository.createSchedule(payload)
        } catch (error: Exception) {
            _error.value = error.message ?: "创建定时任务失败"
        }
    }

    suspend fun setScheduleActive(id: String, active: Boolean) {
        try {
            repository.setScheduleActive(id, active)
        } catch (error: Exception) {
            _error.value = error.message ?: "更新定时任务失败"
        }
    }

    suspend fun deleteSchedule(id: String) {
        try {
            repository.deleteSchedule(id)
        } catch (error: Exception) {
            _error.value = error.message ?: "删除定时任务失败"
        }
    }

    suspend fun runSchedule(id: String) {
        try {
            repository.runSchedule(id)
        } catch (error: Exception) {
            _error.value = error.message ?: "执行定时任务失败"
        }
    }

    fun setThemeMode(mode: String) {
        container.setThemeMode(mode)
    }

    /** 产物下载 / 打开：状态由 repository 维护，界面只触发。 */
    fun downloadArtifact(item: ArtifactInfo) {
        repository.downloadArtifact(item)
    }

    fun openArtifact(item: ArtifactInfo) {
        repository.openArtifact(item)
    }

    fun sessionLabel(session: SessionSummary): String = session.title
}
