package com.sigma.plus.pad.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.AccountCircle
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.sigma.plus.pad.data.ConnState
import com.sigma.plus.pad.data.SessionStatus
import com.sigma.plus.pad.data.SessionSummary
import kotlin.math.roundToInt
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SessionsScreen(
    sessions: List<SessionSummary>,
    loading: Boolean,
    connection: ConnState,
    runningSessionId: String?,
    runningSessionIds: Set<String> = emptySet(),
    selectedSessionId: String? = null,
    deviceName: String,
    hostName: String?,
    relayUrl: String?,
    hostId: String?,
    onOpen: (SessionSummary) -> Unit,
    onNewChat: () -> Unit,
    onRefresh: () -> Unit,
    onDelete: (String) -> Unit,
    onReconnect: () -> Unit,
    onUnpair: () -> Unit,
) {
    var searchOpen by rememberSaveable { mutableStateOf(false) }
    var search by rememberSaveable { mutableStateOf("") }
    var settingsOpen by remember { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<SessionSummary?>(null) }
    // 当前划开（露出删除按钮）的条目：同一时间只允许一张卡片展开。
    var revealedId by remember { mutableStateOf<String?>(null) }
    val filtered = remember(sessions, search) {
        if (search.isBlank()) sessions else sessions.filter { it.title.contains(search, ignoreCase = true) }
    }

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        // 外层首页 Scaffold 已经处理系统栏留白，内层再来一次会顶出一大片空白。
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        floatingActionButton = {
            FloatingActionButton(
                onClick = onNewChat,
                containerColor = MaterialTheme.colorScheme.primary,
                contentColor = MaterialTheme.colorScheme.onPrimary,
                shape = RoundedCornerShape(20.dp),
            ) {
                Icon(Icons.Rounded.Add, contentDescription = "新建会话")
            }
        },
    ) { padding ->
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding),
        ) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "全部会话",
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "${sessions.size} 个会话",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                IconButton(onClick = { searchOpen = !searchOpen }) {
                    Icon(Icons.Outlined.Search, contentDescription = "搜索")
                }
                IconButton(onClick = { settingsOpen = true }) {
                    Icon(Icons.Outlined.AccountCircle, contentDescription = "设置")
                }
            }

            if (searchOpen) {
                OutlinedTextField(
                    value = search,
                    onValueChange = { search = it },
                    placeholder = { Text("搜索会话") },
                    singleLine = true,
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp),
                )
            }

            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 20.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                AssistChip(
                    onClick = { settingsOpen = true },
                    label = { Text("已配对设备") },
                )
                AssistChip(
                    onClick = onReconnect,
                    label = { Text("重新连接") },
                    leadingIcon = { Icon(Icons.Outlined.Refresh, contentDescription = null, modifier = Modifier.size(18.dp)) },
                )
                Spacer(Modifier.weight(1f))
            }

            ConnectionBanner(connection = connection, onRetry = onReconnect)

            when {
                loading && sessions.isEmpty() -> Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator()
                }
                filtered.isEmpty() -> Box(
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("还没有会话", style = MaterialTheme.typography.titleMedium)
                        Text(
                            "点右下角开始一个新任务",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
                else -> LazyColumn(
                    modifier = Modifier.fillMaxSize(),
                    contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 96.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(filtered, key = { it.id }) { session ->
                        SwipeToDeleteCard(
                            revealed = revealedId == session.id,
                            onReveal = { revealedId = session.id },
                            onDelete = {
                                revealedId = null
                                pendingDelete = session
                            },
                        ) {
                            SessionCard(
                                session = session,
                                isRunning = session.id == runningSessionId || runningSessionIds.contains(session.id),
                                selected = session.id == selectedSessionId,
                                onClick = { onOpen(session) },
                            )
                        }
                    }
                }
            }
        }
    }

    if (settingsOpen) {
        ModalBottomSheet(onDismissRequest = { settingsOpen = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text("设备", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                InfoRow("设备名称", deviceName)
                InfoRow("当前电脑", hostName ?: "-")
                InfoRow("中转地址", relayUrl ?: "未配置")
                InfoRow("Host ID", hostId ?: "-")
                InfoRow("连接状态", connectionText(connection))
                Button(onClick = { onReconnect(); settingsOpen = false }, modifier = Modifier.fillMaxWidth()) {
                    Text("重新连接")
                }
                OutlinedButton(onClick = { onUnpair(); settingsOpen = false }, modifier = Modifier.fillMaxWidth()) {
                    Text("解除当前电脑配对")
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }

    pendingDelete?.let { session ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text("删除会话") },
            text = { Text("「${session.title}」将被永久删除，无法恢复。") },
            confirmButton = {
                TextButton(onClick = {
                    onDelete(session.id)
                    pendingDelete = null
                }) {
                    Text("删除", color = MaterialTheme.colorScheme.error)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDelete = null }) { Text("取消") }
            },
        )
    }
}

/**
 * 左滑露出右半边的删除按钮，松手停在半开位置；再点按钮才进入确认流程，
 * 向右滑回原位即取消，不改变任何状态。
 */
@Composable
private fun SwipeToDeleteCard(
    revealed: Boolean,
    onReveal: () -> Unit,
    onDelete: () -> Unit,
    content: @Composable () -> Unit,
) {
    BoxWithConstraints(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(20.dp))
            .clipToBounds(),
    ) {
        val revealWidth = maxWidth / 2
        val revealPx = with(LocalDensity.current) { revealWidth.toPx() }
        val scope = rememberCoroutineScope()
        val offsetX = remember { Animatable(0f) }
        val opened by remember { derivedStateOf { offsetX.value < -1f } }

        // 父级收回（删除、取消、划开了别的条目）时滑回原位。
        LaunchedEffect(revealed) {
            if (!revealed) offsetX.animateTo(0f, tween(180))
        }

        // 删除区只占右半边，卡片未滑开时把它完全盖住。
        Box(Modifier.matchParentSize(), contentAlignment = Alignment.CenterEnd) {
            Row(
                modifier = Modifier
                    .fillMaxHeight()
                    .width(revealWidth)
                    .background(MaterialTheme.colorScheme.error)
                    .clickable(onClick = onDelete),
                horizontalArrangement = Arrangement.Center,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Outlined.Delete,
                    contentDescription = "删除会话",
                    tint = MaterialTheme.colorScheme.onError,
                    modifier = Modifier.size(18.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = "删除",
                    color = MaterialTheme.colorScheme.onError,
                    style = MaterialTheme.typography.labelLarge,
                )
            }
        }

        Box(
            modifier = Modifier
                .offset { IntOffset(offsetX.value.roundToInt(), 0) }
                .pointerInput(revealPx) {
                    detectHorizontalDragGestures(
                        onDragEnd = {
                            scope.launch {
                                if (offsetX.value <= -revealPx * 0.5f) {
                                    offsetX.animateTo(-revealPx, tween(180))
                                    onReveal()
                                } else {
                                    offsetX.animateTo(0f, tween(180))
                                }
                            }
                        },
                        onHorizontalDrag = { change, dragAmount ->
                            change.consume()
                            scope.launch {
                                offsetX.snapTo((offsetX.value + dragAmount).coerceIn(-revealPx, 0f))
                            }
                        },
                    )
                },
        ) {
            content()
            // 滑开时点卡片本体只负责收回，不打开会话。
            if (opened) {
                Box(
                    modifier = Modifier
                        .matchParentSize()
                        .clickable(
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) {
                            scope.launch { offsetX.animateTo(0f, tween(180)) }
                        },
                )
            }
        }
    }
}

@Composable
private fun SessionCard(
    session: SessionSummary,
    isRunning: Boolean,
    selected: Boolean,
    onClick: () -> Unit,
) {
    Card(
        modifier = Modifier
            .fillMaxWidth()
            .clickable(onClick = onClick),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(
            containerColor = if (selected) {
                MaterialTheme.colorScheme.secondaryContainer
            } else {
                MaterialTheme.colorScheme.surface
            },
        ),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            // 左侧只保留状态：运行中转圈、完成绿勾、中断等待、失败叹号。
            Box(
                modifier = Modifier.width(22.dp),
                contentAlignment = Alignment.Center,
            ) {
                SessionStateIcon(
                    status = if (isRunning) SessionStatus.Running else session.status,
                )
            }
            Spacer(Modifier.width(10.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = session.title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.Medium,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(
                        text = session.model ?: "会话",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                    if (session.turnCount > 0) {
                        Text(
                            text = " · ${session.turnCount} 轮",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                if (session.unreadCount > 0) UnreadBadge(session.unreadCount)
                session.updatedAtLabel?.let { label ->
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = label,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

/** 未读回复数：和电脑端一样用主题色气泡，超过 99 只显示 99+。 */
@Composable
private fun UnreadBadge(count: Int) {
    Box(
        modifier = Modifier
            .heightIn(min = 18.dp)
            .widthIn(min = 18.dp)
            .clip(CircleShape)
            .background(MaterialTheme.colorScheme.primary)
            .padding(horizontal = 5.dp, vertical = 1.dp),
        contentAlignment = Alignment.Center,
    ) {
        Text(
            text = if (count > 99) "99+" else count.toString(),
            fontSize = 11.sp,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onPrimary,
            maxLines = 1,
        )
    }
}

/** 与电脑端会话列表一致的状态标识：运行中转圈、完成勾、中断等待、失败叹号。 */
@Composable
private fun SessionStateIcon(status: SessionStatus) {
    when (status) {
        SessionStatus.Running -> CircularProgressIndicator(
            modifier = Modifier.size(14.dp),
            strokeWidth = 1.8.dp,
            color = MaterialTheme.colorScheme.primary,
        )
        SessionStatus.Completed -> Icon(
            Icons.Outlined.CheckCircle,
            contentDescription = "已完成",
            tint = Color(0xFF3FB950),
            modifier = Modifier.size(14.dp),
        )
        SessionStatus.Interrupted -> Icon(
            Icons.Outlined.Schedule,
            contentDescription = "最近一轮中断",
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(14.dp),
        )
        SessionStatus.Failed -> Icon(
            Icons.Outlined.ErrorOutline,
            contentDescription = "最近一轮失败",
            tint = MaterialTheme.colorScheme.error,
            modifier = Modifier.size(14.dp),
        )
    }
}

@Composable
private fun ConnectionBanner(connection: ConnState, onRetry: () -> Unit) {
    val message = when (connection) {
        is ConnState.Connecting -> "正在连接电脑…"
        is ConnState.Reconnecting -> "连接断开，正在重连（第 ${connection.attempt} 次）"
        is ConnState.Failed -> connection.message
        else -> null
    } ?: return
    val isError = connection is ConnState.Failed
    Surface(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 20.dp, vertical = 4.dp),
        color = if (isError) MaterialTheme.colorScheme.errorContainer else MaterialTheme.colorScheme.surfaceVariant,
        shape = RoundedCornerShape(12.dp),
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = message,
                modifier = Modifier.weight(1f),
                style = MaterialTheme.typography.bodySmall,
                color = if (isError) MaterialTheme.colorScheme.onErrorContainer else MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (isError || connection is ConnState.Reconnecting) {
                Text(
                    text = "重试",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.clickable(onClick = onRetry),
                )
            }
        }
    }
}

@Composable
private fun InfoRow(label: String, value: String) {
    Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text(
            text = label,
            modifier = Modifier.width(84.dp),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Text(
            text = value,
            style = MaterialTheme.typography.bodyMedium,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

private fun connectionText(connection: ConnState): String = when (connection) {
    is ConnState.Connected -> "已连接 ${connection.hostName}"
    is ConnState.Connecting -> "连接中"
    is ConnState.Reconnecting -> "重连中"
    is ConnState.Failed -> "连接失败"
    ConnState.Disconnected -> "未连接"
}
