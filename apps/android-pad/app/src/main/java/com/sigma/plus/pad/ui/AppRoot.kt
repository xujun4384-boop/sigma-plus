package com.sigma.plus.pad.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.togetherWith
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.DataUsage
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.material3.VerticalDivider
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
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
import com.sigma.plus.pad.data.parsePairingLink
import kotlinx.coroutines.launch

private sealed interface Screen {
    data object Home : Screen
    data object Chat : Screen
    data object AddHost : Screen
}

private enum class HomeTab(val label: String, val icon: ImageVector) {
    Tasks("任务", Icons.Outlined.ChatBubbleOutline),
    Schedule("定时任务", Icons.Outlined.Schedule),
    Usage("用量", Icons.Outlined.DataUsage),
    Workspace("工作区", Icons.Outlined.FolderOpen),
    Hosts("电脑", Icons.Outlined.Computer),
    Settings("设置", Icons.Outlined.Settings),
}

@Composable
fun AppRoot(initialLink: String? = null, onPaired: () -> Unit = {}) {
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
    val runSettings by vm.runSettings.collectAsStateWithLifecycle()
    val approvals by vm.approvals.collectAsStateWithLifecycle()
    val questions by vm.questions.collectAsStateWithLifecycle()
    val workspace by vm.workspace.collectAsStateWithLifecycle()
    val workspaceVersion by vm.workspaceVersion.collectAsStateWithLifecycle()
    val workspaceLoading by vm.workspaceLoading.collectAsStateWithLifecycle()
    val recentWorkspacePaths by vm.recentWorkspacePaths.collectAsStateWithLifecycle()
    val settings by vm.settings.collectAsStateWithLifecycle()
    val settingsLoading by vm.settingsLoading.collectAsStateWithLifecycle()
    val usage by vm.usage.collectAsStateWithLifecycle()
    val usageLoading by vm.usageLoading.collectAsStateWithLifecycle()
    val schedule by vm.schedule.collectAsStateWithLifecycle()
    val scheduleLoading by vm.scheduleLoading.collectAsStateWithLifecycle()
    val artifacts by vm.artifacts.collectAsStateWithLifecycle()
    val artifactDownloads by vm.artifactDownloads.collectAsStateWithLifecycle()
    val attachmentStatus by vm.attachmentStatus.collectAsStateWithLifecycle()
    val sharedText by vm.sharedText.collectAsStateWithLifecycle()
    val sharedAttachment by vm.sharedAttachment.collectAsStateWithLifecycle()
    val themeMode by vm.themeMode.collectAsStateWithLifecycle()
    val hosts by vm.hosts.collectAsStateWithLifecycle()
    val activeHostId by vm.activeHostId.collectAsStateWithLifecycle()
    val addedHostId by vm.addedHostId.collectAsStateWithLifecycle()
    val activeHost = remember(hosts, activeHostId) {
        hosts.firstOrNull { it.hostId == activeHostId } ?: hosts.firstOrNull()
    }

    var screenName by rememberSaveable { mutableStateOf("Home") }
    val screen = when (screenName) {
        "Chat" -> Screen.Chat
        "AddHost" -> Screen.AddHost
        else -> Screen.Home
    }
    var tab by rememberSaveable { mutableStateOf(HomeTab.Tasks) }
    var handledLink by rememberSaveable { mutableStateOf<String?>(null) }
    var pairedFromLink by rememberSaveable { mutableStateOf(false) }
    val focusManager = LocalFocusManager.current
    val scope = rememberCoroutineScope()
    val backToHome: () -> Unit = {
        vm.leaveChat()
        vm.refreshSessions()
        tab = HomeTab.Tasks
        screenName = "Home"
    }

    LaunchedEffect(resumedSession) {
        if (resumedSession != null) {
            tab = HomeTab.Tasks
            screenName = "Chat"
        }
    }
    LaunchedEffect(sessionClosed) {
        if (sessionClosed != null) backToHome()
    }
    LaunchedEffect(sharedText, sharedAttachment, paired) {
        if (sharedText == null && sharedAttachment == null) return@LaunchedEffect
        if (!paired) return@LaunchedEffect
        if (chat.sessionId == null) vm.newChat()
        tab = HomeTab.Tasks
        screenName = "Chat"
    }
    LaunchedEffect(initialLink, paired) {
        val raw = initialLink ?: return@LaunchedEffect
        if (raw == handledLink) return@LaunchedEffect
        val link = parsePairingLink(raw) ?: run {
            android.util.Log.w("SigmaRemote", "配对链接无法解析: $raw")
            return@LaunchedEffect
        }
        handledLink = raw
        pairedFromLink = paired
        vm.pair(link)
    }
    LaunchedEffect(addedHostId) {
        if (addedHostId == null) return@LaunchedEffect
        onPaired()
        if (screen == Screen.AddHost || pairedFromLink) {
            screenName = "Home"
            tab = HomeTab.Hosts
        }
        pairedFromLink = false
        vm.consumeAddedHost()
    }
    LaunchedEffect(activeHostId) {
        if (screen != Screen.AddHost) {
            vm.leaveChat()
            vm.refreshSessions()
            tab = HomeTab.Tasks
            screenName = "Home"
        }
    }

    if (!paired) {
        PairingScreen(pairing = pairing, error = error, onPair = vm::pair)
        return
    }

    // 系统返回（含从屏幕边缘滑动的手势）按应用内层级回退，而不是直接退出程序；
    // 根页没有上一级，交回系统处理。
    BackHandler(enabled = screen != Screen.Home) {
        when (screen) {
            Screen.Chat -> backToHome()
            Screen.AddHost -> screenName = "Home"
            Screen.Home -> Unit
        }
    }

    BoxWithConstraints(modifier = Modifier.fillMaxSize()) {
        val wide = maxWidth >= 840.dp
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(MaterialTheme.colorScheme.background)
                .pointerInput(Unit) { detectTapGestures(onTap = { focusManager.clearFocus() }) }
                .pointerInput(screen, wide) {
                    if (screen != Screen.Chat || wide) return@pointerInput
                    var dragged = 0f
                    detectHorizontalDragGestures(
                        onDragStart = { dragged = 0f },
                        onHorizontalDrag = { _, amount -> dragged += amount },
                        onDragEnd = { if (dragged > 96.dp.toPx()) backToHome() },
                    )
                },
        ) {
            val chatContent: @Composable () -> Unit = {
                ChatScreen(
                    chat = chat,
                    models = models,
                    selectedModel = selectedModel,
                    runSettings = runSettings,
                    connection = connection,
                    approvals = approvals,
                    questions = questions,
                    artifacts = artifacts,
                    downloads = artifactDownloads,
                    attachmentStatus = attachmentStatus,
                    sharedText = sharedText,
                    sharedAttachment = sharedAttachment,
                    onConsumeSharedText = vm::consumeSharedText,
                    onConsumeSharedAttachment = vm::consumeSharedAttachment,
                    onBack = if (wide) null else backToHome,
                    onSend = vm::send,
                    onCancel = vm::cancel,
                    onSelectModel = vm::selectModel,
                    onSelectMode = vm::selectRunMode,
                    onSelectReasoning = vm::selectReasoning,
                    onApproval = vm::answerApproval,
                    onQuestion = vm::answerQuestion,
                    onDownload = vm::downloadArtifact,
                    onOpenArtifact = vm::openArtifact,
                    onLoadOlder = vm::loadOlder,
                )
            }
            val sessionsContent: @Composable () -> Unit = {
                SessionsScreen(
                    sessions = sessions,
                    loading = sessionsLoading,
                    connection = connection,
                    runningSessionId = if (chat.running) chat.sessionId else null,
                    runningSessionIds = activeRuns.mapNotNull { it.sessionId }.toSet(),
                    selectedSessionId = if (screen == Screen.Chat) chat.sessionId else null,
                    deviceName = vm.deviceName,
                    hostName = activeHost?.displayName,
                    relayUrl = activeHost?.relayUrl,
                    hostId = activeHost?.hostId,
                    onOpen = {
                        vm.openSession(it.id)
                        screenName = "Chat"
                    },
                    onNewChat = {
                        vm.newChat()
                        screenName = "Chat"
                    },
                    onRefresh = vm::refreshSessions,
                    onDelete = vm::deleteSession,
                    onReconnect = vm::reconnect,
                    onUnpair = {
                        activeHost?.hostId?.let(vm::removeHost)
                        screenName = "Home"
                    },
                )
            }
            val homeContent: @Composable () -> Unit = {
                when (tab) {
                    HomeTab.Tasks -> sessionsContent()
                    HomeTab.Workspace -> WorkspaceScreen(
                        workspace = workspace,
                        version = workspaceVersion,
                        connection = connection,
                        loading = workspaceLoading,
                        recentWorkspacePaths = recentWorkspacePaths,
                        onRefresh = { scope.launch { runCatching { vm.refreshWorkspace() } } },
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
                        onRefresh = { scope.launch { runCatching { vm.refreshSettings() } } },
                    )
                    HomeTab.Schedule -> ScheduleScreen(
                        tasks = schedule,
                        loading = scheduleLoading,
                        connection = connection,
                        onRefresh = { scope.launch { vm.refreshSchedule() } },
                        onCreate = { vm.createSchedule(it) },
                        onToggle = { id, active -> scope.launch { vm.setScheduleActive(id, active) } },
                        onRun = { id -> scope.launch { vm.runSchedule(id) } },
                        onDelete = { id -> scope.launch { vm.deleteSchedule(id) } },
                    )
                    HomeTab.Usage -> UsageScreen(
                        usage = usage,
                        loading = usageLoading,
                        connection = connection,
                        onRefresh = { scope.launch { vm.refreshUsage() } },
                    )
                    HomeTab.Hosts -> HostsScreen(
                        hosts = hosts,
                        activeHostId = activeHostId,
                        connection = connection,
                        onSwitch = vm::switchHost,
                        onRemove = vm::removeHost,
                        onAdd = { screenName = "AddHost" },
                    )
                }
            }

            if (wide) {
                Row(modifier = Modifier.fillMaxSize().statusBarsPadding()) {
                    PadNavigation(tab = tab, onSelect = {
                        // 回到任务页时顺手拉一次列表：并行跑完的会话的未读数在这里更新。
                        if (it == HomeTab.Tasks) vm.refreshSessions()
                        tab = it
                        screenName = "Home"
                    })
                    Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                        if (tab == HomeTab.Tasks) {
                            Row(modifier = Modifier.fillMaxSize()) {
                                Box(modifier = Modifier.width(340.dp).fillMaxHeight()) { sessionsContent() }
                                VerticalDivider()
                                Box(modifier = Modifier.weight(1f).fillMaxHeight()) {
                                    if (screen == Screen.Chat) chatContent() else EmptyChatDetail()
                                }
                            }
                        } else {
                            Box(
                                modifier = Modifier.fillMaxSize().widthIn(max = 1120.dp),
                                contentAlignment = Alignment.TopCenter,
                            ) { homeContent() }
                        }
                    }
                }
                if (screen == Screen.AddHost) {
                    PairingScreen(
                        pairing = pairing,
                        error = error,
                        onPair = vm::pair,
                        onBack = { screenName = "Home" },
                    )
                }
            } else {
                AnimatedContent(
                    targetState = screen,
                    transitionSpec = {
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
                                            // 回到任务页时顺手拉一次列表：并行跑完的会话的未读数在这里更新。
                                            onClick = {
                                                if (item == HomeTab.Tasks) vm.refreshSessions()
                                                tab = item
                                            },
                                            icon = { Icon(item.icon, contentDescription = null) },
                                            label = { Text(item.label, fontSize = 11.sp) },
                                        )
                                    }
                                }
                            },
                        ) { padding -> Box(Modifier.fillMaxSize().padding(padding)) { homeContent() } }
                        Screen.Chat -> chatContent()
                        Screen.AddHost -> PairingScreen(
                            pairing = pairing,
                            error = error,
                            onPair = vm::pair,
                            onBack = { screenName = "Home" },
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun PadNavigation(tab: HomeTab, onSelect: (HomeTab) -> Unit) {
    NavigationRail(
        containerColor = MaterialTheme.colorScheme.surface,
        windowInsets = WindowInsets.statusBars.only(WindowInsetsSides.Bottom),
    ) {
        HomeTab.entries.forEach { item ->
            NavigationRailItem(
                selected = tab == item,
                onClick = { onSelect(item) },
                icon = { Icon(item.icon, contentDescription = item.label) },
                label = { Text(item.label, fontSize = 11.sp) },
            )
        }
    }
}

@Composable
private fun EmptyChatDetail() {
    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
        Text(
            text = "选择会话，或新建一个任务",
            style = MaterialTheme.typography.titleMedium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}
