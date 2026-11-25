package com.sigma.plus.remote.ui

import android.app.Application
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.sigma.plus.remote.SigmaRemoteApp
import com.sigma.plus.remote.data.BrowseInfo
import com.sigma.plus.remote.data.ChatState
import com.sigma.plus.remote.data.FileEntry
import com.sigma.plus.remote.data.ModelInfo
import com.sigma.plus.remote.data.PairingLink
import com.sigma.plus.remote.data.QuestionUi
import com.sigma.plus.remote.data.SessionSummary
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class AppViewModel(application: Application) : AndroidViewModel(application) {
    private val container = (application as SigmaRemoteApp).container
    private val repository = container.repository
    private val prefs = container.prefs

    private val _paired = MutableStateFlow(prefs.hasPairing)
    val paired: StateFlow<Boolean> = _paired.asStateFlow()

    private val _pairing = MutableStateFlow(false)
    val pairing: StateFlow<Boolean> = _pairing.asStateFlow()

    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    val connection = repository.connection
    val models = repository.models
    val selectedModel = repository.selectedModel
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
    val settings = repository.settings
    val settingsLoading = repository.settingsLoading
    val themeMode: StateFlow<String> = container.themeMode

    val deviceName: String = prefs.deviceName ?: Build.MODEL ?: "Android"
    val relayUrl: String? = prefs.relayUrl
    val hostId: String? = prefs.hostId

    init {
        if (_paired.value) repository.connect()
        viewModelScope.launch {
            repository.error.collect { _error.value = it }
        }
    }

    fun pair(link: PairingLink) {
        if (_pairing.value) return
        _pairing.value = true
        _error.value = null
        viewModelScope.launch {
            try {
                repository.pair(link, deviceName)
                _paired.value = true
            } catch (error: Exception) {
                _error.value = error.message ?: "配对失败"
            } finally {
                _pairing.value = false
            }
        }
    }

    fun unpair() {
        repository.unpair()
        _paired.value = false
        _error.value = null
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

    fun send(text: String) {
        repository.send(text)
    }

    fun cancel() {
        repository.cancel()
    }

    fun selectModel(model: ModelInfo) {
        repository.selectModel(model)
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

    fun setThemeMode(mode: String) {
        container.setThemeMode(mode)
    }

    fun sessionLabel(session: SessionSummary): String = session.title
}
