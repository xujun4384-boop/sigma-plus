package com.sigma.plus.remote.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.sigma.plus.remote.data.parsePairingLink
import kotlinx.coroutines.launch

private sealed interface Screen {
    data object Home : Screen
    data object Chat : Screen
}

private enum class HomeTab(
    val label: String,
    val icon: ImageVector,
    val hint: String,
) {
    Tasks("任务", Icons.Outlined.ChatBubbleOutline, ""),
    Schedule("定时任务", Icons.Outlined.Schedule, "定时任务正在开发"),
    Settings("设置", Icons.Outlined.Settings, "设置正在开发"),
    Workspace("工作区", Icons.Outlined.FolderOpen, ""),
    Profile("我的", Icons.Outlined.Person, "个人中心正在开发"),
}

@Composable
fun AppRoot(initialLink: String? = null) {
    val vm: AppViewModel = viewModel()
    val paired by vm.paired.collectAsStateWithLifecycle()
    val pairing by vm.pairing.collectAsStateWithLifecycle()
    val error by vm.error.collectAsStateWithLifecycle()
    val connection by vm.connection.collectAsStateWithLifecycle()
    val sessions by vm.sessions.collectAsStateWithLifecycle()
    val sessionsLoading by vm.sessionsLoading.collectAsStateWithLifecycle()
    val chat by vm.chat.collectAsStateWithLifecycle()
    val activeRuns by vm.activeRuns.collectAsStateWithLifecycle()
    val resumedSession by vm.resumedSession.collectAsStateWithLifecycle()
    val sessionClosed by vm.sessionClosed.collectAsStateWithLifecycle()
    val models by vm.models.collectAsStateWithLifecycle()
    val selectedModel by vm.selectedModel.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val questions by vm.questions.collectAsStateWithLifecycle()
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    val workspaceVersion by vm.workspaceVersion.collectAsStateWithLifecycle()
    val workspaceLoading by vm.workspaceLoading.collectAsStateWithLifecycle()
    val settings by vm.settings.collectAsStateWithLifecycle()
    val settingsLoading by vm.settingsLoading.collectAsStateWithLifecycle()
    val themeMode by vm.themeMode.collectAsStateWithLifecycle()

    var screen by remember { mutableStateOf<Screen>(Screen.Home) }
    var tab by remember { mutableStateOf(HomeTab.Tasks) }
    var autoPairHandled by remember { mutableStateOf(false) }
    val focusManager = LocalFocusManager.current
    val scope = rememberCoroutineScope()

    // 返回首页：顶栏返回键、左→右滑动、会话被删除都共用同一套收尾逻辑。
    val backToHome: () -> Unit = {
        vm.leaveChat()
        vm.refreshSessions()
        tab = HomeTab.Tasks
        screen = Screen.Home
    }

    LaunchedEffect(resumedSession) {
        if (resumedSession != null) screen = Screen.Chat
    }

    // 当前会话被删除（本机或电脑端）：退回列表，避免停留在已不存在的内容上。
    LaunchedEffect(sessionClosed) {
        if (sessionClosed != null) {
            vm.refreshSessions()
            tab = HomeTab.Tasks
            screen = Screen.Home
        }
    }

    LaunchedEffect(initialLink, paired) {
        if (!paired && !autoPairHandled) {
            val link = initialLink?.let(::parsePairingLink)
            if (link != null) {
                autoPairHandled = true
                vm.pair(link)
            }
        }
    }

    if (!paired) {
        PairingScreen(
            pairing = pairing,
            error = error,
            onPair = vm::pair,
        )
        return
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            // 点空白处收起键盘：子元素（按钮、输入框、卡片）先消费点击，不会误触发。
            .pointerInput(Unit) { detectTapGestures(onTap = { focusManager.clearFocus() }) }
            // 会话页从左向右滑返回列表；其它页没有上一级，不响应。
            .pointerInput(screen) {
                if (screen != Screen.Chat) return@pointerInput
                var dragged = 0f
                detectHorizontalDragGestures(
                    onDragStart = { dragged = 0f },
                    onHorizontalDrag = { _, amount -> dragged += amount },
                    onDragEnd = { if (dragged > 96.dp.toPx()) backToHome() },
                )
            },
    ) {
        AnimatedContent(
            targetState = screen,
            transitionSpec = {
                // 进入会话：新页从右侧推入，列表页向左让出一小段；
                // 返回列表：反过来，两页同时交接，避免直接闪切。
                if (targetState == Screen.Chat) {
                    (slideInHorizontally(tween(280)) { it } + fadeIn(tween(280))) togetherWith
                        (slideOutHorizontally(tween(280)) { -it / 4 } + fadeOut(tween(220)))
                } else {
                    (slideInHorizontally(tween(280)) { -it / 4 } + fadeIn(tween(280))) togetherWith
                        (slideOutHorizontally(tween(280)) { it } + fadeOut(tween(220)))
                }
            },
            label = "screen",
        ) { current ->
            when (current) {
                Screen.Home -> Scaffold(
                    containerColor = MaterialTheme.colorScheme.background,
                    bottomBar = {
                        NavigationBar(containerColor = MaterialTheme.colorScheme.surface) {
                            HomeTab.entries.forEach { item ->
                                NavigationBarItem(
                                    selected = tab == item,
                                    onClick = { tab = item },
                                    icon = { Icon(item.icon, contentDescription = null) },
                                    label = { Text(item.label, fontSize = 11.sp) },
                                )
                            }
                        }
                    },
                ) { padding ->
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(padding),
                    ) {
                        when (tab) {
                            HomeTab.Tasks -> SessionsScreen(
                                sessions = sessions,
                                loading = sessionsLoading,
                                connection = connection,
                                runningSessionId = if (chat.running) chat.sessionId else null,
                                runningSessionIds = activeRuns.mapNotNull { it.sessionId }.toSet(),
                                deviceName = vm.deviceName,
                                relayUrl = vm.relayUrl,
                                hostId = vm.hostId,
                                onOpen = { session ->
                                    vm.openSession(session.id)
                                    screen = Screen.Chat
                                },
                                onNewChat = {
                                    vm.newChat()
                                    screen = Screen.Chat
                                },
                                onRefresh = vm::refreshSessions,
                                onDelete = vm::deleteSession,
                                onReconnect = vm::reconnect,
                                onUnpair = {
                                    vm.unpair()
                                    screen = Screen.Home
                                },
                            )
                            HomeTab.Workspace -> WorkspaceScreen(
                                workspace = workspace,
                                version = workspaceVersion,
                                connection = connection,
                                loading = workspaceLoading,
                                onRefresh = {
                                    scope.launch { runCatching { vm.refreshWorkspace() } }
                                },
                                onSelectWorkspace = vm::selectWorkspace,
                                onAddExtra = vm::addWorkspaceExtra,
                                onRemoveExtra = vm::removeWorkspaceExtra,
                                loadDir = vm::listWorkDir,
                                browse = vm::browseDirectories,
                            )
                            HomeTab.Settings -> SettingsScreen(
                                themeMode = themeMode,
                                onThemeMode = vm::setThemeMode,
                                settings = settings,
                                loading = settingsLoading,
                                connection = connection,
                                onRefresh = {
                                    scope.launch { runCatching { vm.refreshSettings() } }
                                },
                            )
                            else -> PlaceholderTab(tab)
                        }
                    }
                }
                Screen.Chat -> ChatScreen(
                    chat = chat,
                    models = models,
                    selectedModel = selectedModel,
                    connection = connection,
                    approvals = approvals,
                    questions = questions,
                    onBack = backToHome,
                    onSend = vm::send,
                    onCancel = vm::cancel,
                    onSelectModel = vm::selectModel,
                    onApproval = vm::answerApproval,
                    onQuestion = vm::answerQuestion,
                )
            }
        }
    }
}

@Composable
private fun PlaceholderTab(tab: HomeTab) {
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(tab.label, style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(6.dp))
            Text(
                text = tab.hint,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
