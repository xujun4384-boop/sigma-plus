package com.sigma.plus.remote.ui

import android.annotation.SuppressLint
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.outlined.Audiotrack
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.FolderZip
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Movie
import androidx.compose.material.icons.outlined.Schedule
import androidx.compose.material.icons.outlined.UnfoldMore
import androidx.compose.material.icons.rounded.ArrowUpward
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Stop
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilledIconButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.changedToDown
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.sigma.plus.remote.R
import com.sigma.plus.remote.data.ApprovalUi
import com.sigma.plus.remote.data.ArtifactDownload
import com.sigma.plus.remote.data.ArtifactInfo
import com.sigma.plus.remote.data.ChatState
import com.sigma.plus.remote.data.PendingAttachment
import com.sigma.plus.remote.data.QuestionItemUi
import com.sigma.plus.remote.data.describeAttachment
import com.sigma.plus.remote.data.ChatStep
import com.sigma.plus.remote.data.ChatTool
import com.sigma.plus.remote.data.ChatTurn
import com.sigma.plus.remote.data.ConnState
import com.sigma.plus.remote.data.FileChange
import com.sigma.plus.remote.data.ModelInfo
import com.sigma.plus.remote.data.QuestionUi
import com.sigma.plus.remote.data.RunSettings
import com.sigma.plus.remote.data.reasoningLabel
import com.sigma.plus.remote.data.ToolStatus
import com.sigma.plus.remote.data.TurnUsage
import com.sigma.plus.remote.data.toolEntriesOf
import com.sigma.plus.remote.data.toolKindOf
import com.sigma.plus.remote.data.toolLabelOf
import com.sigma.plus.remote.data.toolSummary
import com.sigma.plus.remote.data.toolTitle
import com.sigma.plus.remote.data.verb
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/** 手机上一条消息最多带几个附件：与桌面端保持一致的量级。 */
private const val MAX_PHONE_ATTACHMENTS = 8

/** 聊天消息保留日期与时分；同年不重复年份，跨年保留年份。 */
private val chatDateFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("MM-dd HH:mm", Locale.CHINA)
private val chatDateWithYearFormatter: DateTimeFormatter = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm", Locale.CHINA)

private fun chatTimestamp(timestamp: Long?): String {
    if (timestamp == null || timestamp <= 0L) return ""
    val zone = ZoneId.systemDefault()
    val date = Instant.ofEpochMilli(timestamp).atZone(zone)
    val formatter = if (date.year == java.time.LocalDate.now(zone).year) {
        chatDateFormatter
    } else {
        chatDateWithYearFormatter
    }
    return formatter.format(date)
}
/** 分享文本里的首条 http(s) 链接；没有就按纯文本预览。 */

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(
    chat: ChatState,
    models: List<ModelInfo>,
    selectedModel: ModelInfo?,
    runSettings: RunSettings,
    connection: ConnState,
    approvals: List<ApprovalUi>,
    questions: List<QuestionUi>,
    artifacts: List<ArtifactInfo>,
    downloads: Map<String, ArtifactDownload>,
    attachmentStatus: String?,
    sharedText: String?,
    sharedAttachment: PendingAttachment?,
    onConsumeSharedText: () -> Unit,
    onConsumeSharedAttachment: () -> Unit,
    onBack: () -> Unit,
    onSend: (String, List<PendingAttachment>) -> Unit,
    onCancel: () -> Unit,
    onSelectModel: (ModelInfo) -> Unit,
    onSelectMode: (String) -> Unit,
    onSelectReasoning: (String) -> Unit,
    onApproval: (String, Boolean) -> Unit,
    onQuestion: (QuestionUi, Map<String, Set<String>>, Map<String, String>) -> Unit,
    onDownload: (ArtifactInfo) -> Unit,
    onOpenArtifact: (ArtifactInfo) -> Unit,
    onLoadOlder: () -> Unit = {},
) {
    var input by rememberSaveable { mutableStateOf("") }
    var modelSheet by remember { mutableStateOf(false) }
    var modeSheet by remember { mutableStateOf(false) }
    var reasoningSheet by remember { mutableStateOf(false) }
    var attachSheet by remember { mutableStateOf(false) }
    val listState = rememberLazyListState()
    val context = LocalContext.current
    val attachments = remember { mutableStateListOf<PendingAttachment>() }

    // 照片选择器在 Android 13+ 用系统 Photo Picker，更低版本自动回退到文档选择，不需要存储权限。
    val imagePicker = rememberLauncherForActivityResult(
        ActivityResultContracts.PickMultipleVisualMedia(MAX_PHONE_ATTACHMENTS),
    ) { uris ->
        for (uri in uris) {
            val item = describeAttachment(context, uri) ?: continue
            if (attachments.none { it.uri == item.uri }) attachments += item
        }
    }
    val filePicker = rememberLauncherForActivityResult(
        ActivityResultContracts.OpenMultipleDocuments(),
    ) { uris ->
        for (uri in uris) {
            val item = describeAttachment(context, uri) ?: continue
            if (attachments.none { it.uri == item.uri }) attachments += item
        }
    }

    // 从系统分享面板进来的内容：链接/文本弹预览层，文件直接进附件列表。
    var shareDraft by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(sharedText) {
        val text = sharedText ?: return@LaunchedEffect
        if (text.isNotBlank()) shareDraft = text
        onConsumeSharedText()
    }
    LaunchedEffect(sharedAttachment) {
        val item = sharedAttachment ?: return@LaunchedEffect
        if (attachments.none { it.uri == item.uri } && attachments.size < MAX_PHONE_ATTACHMENTS) {
            attachments += item
        }
        onConsumeSharedAttachment()
    }

    val liveReasoning = if (chat.running) chat.streamingReasoning else ""
    val liveText = if (chat.running) chat.streamingText else ""
    val typing = chat.running && chat.streamingText.isBlank() && chat.streamingReasoning.isBlank()
    val extra = (if (typing) 1 else 0) +
        approvals.size + questions.size + (if (artifacts.isEmpty()) 0 else 1) +
        (if (chat.error != null) 1 else 0)
    val leadingItems = if (chat.hasMore || chat.loadingOlder) 1 else 0
    val contentItems = chat.turns.size + extra
    // 尾部锚点：流式时滚到它才是「滚到底」，否则 item 顶部对齐会把新内容顶出屏幕。
    val tailIndex = contentItems + leadingItems

    // 只在用户没有向上翻看时才自动跟随底部，否则自动滚动会一直和手指抢。
    var followTail by remember { mutableStateOf(true) }
    val dragging by listState.interactionSource.collectIsDraggedAsState()
    LaunchedEffect(dragging) { if (dragging) followTail = false }
    LaunchedEffect(listState) {
        snapshotFlow { listState.canScrollForward }.collect { canScroll ->
            if (!canScroll) followTail = true
        }
    }

    // 新增条目和流式增量共用一条滚动路径：requestScrollToItem 在下一帧测量时才落地，
    // 和内容长高发生在同一帧，不会出现「先长高、再跳一下」的闪；也不会打断正在进行的滚动。
    LaunchedEffect(contentItems, chat.streamingText.length, chat.streamingReasoning.length) {
        if (contentItems > 0 && followTail) listState.requestScrollToItem(tailIndex)
    }

    // 滑到顶附近就自动取更早的一页：只在还有更早历史、且没有请求在飞时触发。
    // 用 derivedStateOf 读 firstVisibleItemIndex，避免每一像素滚动都重组。
    val nearTop by remember {
        derivedStateOf {
            val first = listState.firstVisibleItemIndex
            first <= 1 || (first == 0 && listState.firstVisibleItemScrollOffset < 200)
        }
    }
    LaunchedEffect(nearTop, chat.hasMore, chat.loadingOlder, chat.turns.size) {
        if (nearTop && chat.hasMore && !chat.loadingOlder && chat.turns.isNotEmpty()) onLoadOlder()
    }

    val focusManager = LocalFocusManager.current

    Scaffold(
        containerColor = MaterialTheme.colorScheme.background,
        topBar = {
            ChatTopBar(chat = chat, connection = connection, onBack = onBack)
        },
        bottomBar = {
            ChatInputBar(
                input = input,
                onInputChange = { input = it },
                selectedModel = selectedModel,
                running = chat.running,
                attachments = attachments,
                attachmentStatus = attachmentStatus,
                attachmentsFull = attachments.size >= MAX_PHONE_ATTACHMENTS,
                onAddClick = {
                    focusManager.clearFocus()
                    attachSheet = true
                },
                onRemoveAttachment = { item -> attachments.removeAll { it.id == item.id } },
                onModelClick = { modelSheet = true },
                mode = runSettings.mode,
                reasoning = runSettings.reasoning,
                reasoningEfforts = selectedModel?.reasoningEfforts.orEmpty(),
                onModeClick = {
                    focusManager.clearFocus()
                    modeSheet = true
                },
                onReasoningClick = {
                    focusManager.clearFocus()
                    reasoningSheet = true
                },
                onSend = {
                    val text = input.trim()
                    if (text.isEmpty() && attachments.isEmpty()) return@ChatInputBar
                    val outgoing = attachments.toList()
                    input = ""
                    attachments.clear()
                    onSend(text, outgoing)
                },
                onCancel = onCancel,
            )
        },
    ) { padding ->
        // 点正文（Markwon 的原生 TextView 会吃掉普通点击）也要能收起键盘：
        // 在 Initial 阶段旁听事件，不消费，只区分「点击」和「滚动」。
        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .pointerInput(Unit) {
                    val slop = viewConfiguration.touchSlop
                    awaitPointerEventScope {
                        while (true) {
                            val down = awaitPointerEvent(PointerEventPass.Initial)
                                .changes.firstOrNull { it.changedToDown() } ?: continue
                            val start = down.position
                            var moved = false
                            while (true) {
                                val event = awaitPointerEvent(PointerEventPass.Initial)
                                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                                if ((change.position - start).getDistance() > slop) moved = true
                                if (!change.pressed) break
                            }
                            if (!moved) focusManager.clearFocus()
                        }
                    }
                },
        ) {
            when {
                chat.loading -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator()
                }
                chat.turns.isEmpty() && contentItems == 0 -> Greeting()
                else -> LazyColumn(
                    state = listState,
                    modifier = Modifier.weight(1f),
                    contentPadding = PaddingValues(horizontal = 20.dp, vertical = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(20.dp),
                ) {
                    if (chat.hasMore || chat.loadingOlder) {
                        item(key = "older") {
                            OlderHistoryRow(
                                loading = chat.loadingOlder,
                                onLoad = onLoadOlder,
                            )
                        }
                    }
                    itemsIndexed(chat.turns, key = { _, turn -> turn.key }) { index, turn ->
                        val isLast = index == chat.turns.lastIndex
                        TurnBlock(
                            turn = turn,
                            liveReasoning = if (isLast) liveReasoning else "",
                            liveText = if (isLast) liveText else "",
                        )
                    }
                    if (typing) {
                        item { TypingIndicator() }
                    }
                    items(approvals, key = { it.id }) { approval ->
                        ApprovalCard(
                            approval = approval,
                            onAllow = { onApproval(approval.id, true) },
                            onDeny = { onApproval(approval.id, false) },
                        )
                    }
                    items(questions, key = { it.id }) { question ->
                        QuestionCard(
                            question = question,
                            onSubmit = onQuestion,
                        )
                    }
                    if (artifacts.isNotEmpty()) {
                        item(key = "artifacts") {
                            ArtifactSection(
                                artifacts = artifacts,
                                downloads = downloads,
                                onDownload = onDownload,
                                onOpen = onOpenArtifact,
                            )
                        }
                    }
                    chat.error?.let { message ->
                        item { ErrorCard(message) }
                    }
                    // 1dp 尾部锚点：只用于把列表滚到真正的最底部。
                    item(key = "tail") { Spacer(Modifier.height(1.dp)) }
                }
            }
        }
    }

    shareDraft?.let { text ->
        ShareSheet(
            sharedText = text,
            onDismiss = { shareDraft = null },
            onSend = { message ->
                shareDraft = null
                val outgoing = attachments.toList()
                attachments.clear()
                onSend(message, outgoing)
            },
        )
    }

    if (attachSheet) {
        ModalBottomSheet(onDismissRequest = { attachSheet = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    text = "添加附件",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 8.dp, vertical = 8.dp),
                )
                AttachOption(
                    icon = Icons.Outlined.Image,
                    title = "照片",
                    hint = "选择图片，随消息一起发给模型",
                ) {
                    attachSheet = false
                    imagePicker.launch(
                        PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly),
                    )
                }
                AttachOption(
                    icon = Icons.Outlined.AttachFile,
                    title = "文件",
                    hint = "文档、表格、PDF、压缩包等，上传后由模型读取",
                ) {
                    attachSheet = false
                    filePicker.launch(arrayOf("*/*"))
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }

    if (modeSheet) {
        ModalBottomSheet(onDismissRequest = { modeSheet = false }) {
            ModeChoiceSheet(
                selectedMode = runSettings.mode,
                onSelect = {
                    onSelectMode(it)
                    modeSheet = false
                },
            )
        }
    }

    if (reasoningSheet) {
        ModalBottomSheet(onDismissRequest = { reasoningSheet = false }) {
            ReasoningChoiceSheet(
                efforts = selectedModel?.reasoningEfforts.orEmpty(),
                selected = runSettings.reasoning,
                onSelect = {
                    onSelectReasoning(it)
                    reasoningSheet = false
                },
            )
        }
    }

    if (modelSheet) {
        // 两级选择：先选厂商，再选该厂商下的模型（与电脑端输入区一致）。
        var pickingProvider by remember { mutableStateOf<String?>(null) }
        ModalBottomSheet(onDismissRequest = { modelSheet = false }) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 24.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                val providers = remember(models) { models.map { it.provider }.distinct() }
                val provider = pickingProvider
                when {
                    models.isEmpty() -> {
                        Text("选择模型", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                        Text("正在读取模型…", color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                    provider == null -> {
                        Text("选择厂商", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
                        LazyColumn(modifier = Modifier.heightIn(max = 420.dp)) {
                            items(providers, key = { it }) { id ->
                                val label = models.firstOrNull { it.provider == id }?.providerLabel ?: id
                                val count = models.count { it.provider == id }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable { pickingProvider = id }
                                        .padding(vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(label, style = MaterialTheme.typography.bodyLarge)
                                        Text(
                                            "$count 个模型",
                                            style = MaterialTheme.typography.bodySmall,
                                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                                        )
                                    }
                                    if (selectedModel?.provider == id) {
                                        Icon(
                                            Icons.Outlined.CheckCircle,
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.primary,
                                        )
                                    }
                                }
                            }
                        }
                    }
                    else -> {
                        // 返回行同时充当标题：一眼能看出当前在哪个厂商的模型列表里。
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clickable { pickingProvider = null }
                                .padding(vertical = 8.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                Icons.AutoMirrored.Rounded.ArrowBack,
                                contentDescription = "返回厂商",
                                modifier = Modifier.size(20.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = models.firstOrNull { it.provider == provider }?.providerLabel ?: provider,
                                style = MaterialTheme.typography.titleLarge,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        LazyColumn(modifier = Modifier.heightIn(max = 420.dp)) {
                            items(
                                models.filter { it.provider == provider },
                                key = { "${it.provider}/${it.id}" },
                            ) { model ->
                                val selected =
                                    model.provider == selectedModel?.provider && model.id == selectedModel?.id
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clickable {
                                            onSelectModel(model)
                                            modelSheet = false
                                        }
                                        .padding(vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Column(modifier = Modifier.weight(1f)) {
                                        Text(model.label, style = MaterialTheme.typography.bodyLarge)
                                        if (model.name != null && model.name != model.id) {
                                            Text(
                                                model.id,
                                                style = MaterialTheme.typography.bodySmall,
                                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                            )
                                        }
                                    }
                                    if (selected) {
                                        Icon(
                                            Icons.Outlined.CheckCircle,
                                            contentDescription = null,
                                            tint = MaterialTheme.colorScheme.primary,
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
                Spacer(Modifier.height(24.dp))
            }
        }
    }
}

@Composable
private fun ModeChoiceSheet(selectedMode: String, onSelect: (String) -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text("运行模式", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
        Text(
            "每次发送时生效，与电脑端使用相同模式。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        ModeChoice(
            id = "agent",
            title = "Agent",
            detail = "使用默认工具集处理任务",
            selected = selectedMode == "agent",
            onSelect = onSelect,
        )
        ModeChoice(
            id = "creator",
            title = "Creator",
            detail = "开放插件管理能力，让模型扩展自身",
            selected = selectedMode == "creator",
            onSelect = onSelect,
        )
        Spacer(Modifier.height(20.dp))
    }
}

@Composable
private fun ModeChoice(id: String, title: String, detail: String, selected: Boolean, onSelect: (String) -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable { onSelect(id) }
            .padding(vertical = 14.dp, horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium)
            Text(detail, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (selected) {
            Icon(Icons.Outlined.CheckCircle, contentDescription = "已选择", tint = MaterialTheme.colorScheme.primary)
        }
    }
}

@Composable
private fun ReasoningChoiceSheet(efforts: List<String>, selected: String, onSelect: (String) -> Unit) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 24.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text("思考档位", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
        Text(
            "档位来自当前模型，按模型记住上次选择。",
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        for (effort in listOf("") + efforts) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .clickable { onSelect(effort) }
                    .padding(vertical = 14.dp, horizontal = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    reasoningLabel(effort),
                    style = MaterialTheme.typography.bodyLarge,
                    modifier = Modifier.weight(1f),
                )
                if (selected == effort) {
                    Icon(Icons.Outlined.CheckCircle, contentDescription = "已选择", tint = MaterialTheme.colorScheme.primary)
                }
            }
        }
        Spacer(Modifier.height(20.dp))
    }
}

@Composable
private fun ArtifactSection(
    artifacts: List<ArtifactInfo>,
    downloads: Map<String, ArtifactDownload>,
    onDownload: (ArtifactInfo) -> Unit,
    onOpen: (ArtifactInfo) -> Unit,
) {
    // 每一轮产物默认收起，点标题行展开；列表更新（新的一轮）后重新收起。
    var expanded by remember(artifacts) { mutableStateOf(false) }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
    ) {
        Column(modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable { expanded = !expanded },
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Outlined.Description,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = "可下载文件",
                    style = MaterialTheme.typography.labelLarge,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.weight(1f))
                Text(
                    text = "${artifacts.size} 个",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
                Icon(
                    imageVector = if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    contentDescription = if (expanded) "收起" else "展开",
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(18.dp),
                )
            }
            if (expanded) {
                Spacer(Modifier.height(4.dp))
                for (item in artifacts) {
                    ArtifactRow(
                        artifact = item,
                        state = downloads[item.id] ?: ArtifactDownload.Idle,
                        onDownload = { onDownload(item) },
                        onOpen = { onOpen(item) },
                    )
                }
            }
        }
    }
}

@Composable
private fun ArtifactRow(
    artifact: ArtifactInfo,
    state: ArtifactDownload,
    onDownload: () -> Unit,
    onOpen: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(34.dp)
                .clip(RoundedCornerShape(10.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = artifactIcon(artifact.kind),
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(18.dp),
            )
        }
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = artifact.label,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Text(
                text = when (state) {
                    is ArtifactDownload.Failed -> state.message
                    is ArtifactDownload.Done -> "已保存到下载目录"
                    else -> "${artifact.sizeLabel} · ${artifactKindLabel(artifact.kind)}"
                },
                style = MaterialTheme.typography.bodySmall,
                color = if (state is ArtifactDownload.Failed) {
                    MaterialTheme.colorScheme.error
                } else {
                    MaterialTheme.colorScheme.onSurfaceVariant
                },
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Spacer(Modifier.width(8.dp))
        when (state) {
            is ArtifactDownload.Running -> Row(verticalAlignment = Alignment.CenterVertically) {
                CircularProgressIndicator(
                    progress = { state.percent / 100f },
                    modifier = Modifier.size(16.dp),
                    strokeWidth = 2.dp,
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = "${state.percent}%",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            is ArtifactDownload.Done -> OutlinedButton(
                onClick = onOpen,
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
            ) {
                Text("打开", fontSize = 13.sp)
            }
            else -> OutlinedButton(
                onClick = onDownload,
                contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
            ) {
                Text(if (state is ArtifactDownload.Failed) "重试" else "下载", fontSize = 13.sp)
            }
        }
    }
}

private fun artifactIcon(kind: String): ImageVector = when (kind) {
    "image" -> Icons.Outlined.Image
    "video" -> Icons.Outlined.Movie
    "audio" -> Icons.Outlined.Audiotrack
    "archive" -> Icons.Outlined.FolderZip
    else -> Icons.Outlined.Description
}

private fun artifactKindLabel(kind: String): String = when (kind) {
    "image" -> "图片"
    "video" -> "视频"
    "audio" -> "音频"
    "archive" -> "压缩包"
    else -> "文档"
}

@Composable
private fun ChatTopBar(chat: ChatState, connection: ConnState, onBack: () -> Unit) {
    Surface(color = MaterialTheme.colorScheme.background) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .statusBarsPadding()
                .padding(horizontal = 8.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            IconButton(onClick = onBack) {
                Icon(Icons.AutoMirrored.Rounded.ArrowBack, contentDescription = "返回")
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = chat.title,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        modifier = Modifier
                            .size(7.dp)
                            .clip(CircleShape)
                            .background(connectionColor(connection)),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = connectionLabel(connection),
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ChatInputBar(
    input: String,
    onInputChange: (String) -> Unit,
    selectedModel: ModelInfo?,
    running: Boolean,
    attachments: List<PendingAttachment>,
    attachmentStatus: String?,
    attachmentsFull: Boolean,
    onAddClick: () -> Unit,
    onRemoveAttachment: (PendingAttachment) -> Unit,
    onModelClick: () -> Unit,
    mode: String,
    reasoning: String,
    reasoningEfforts: List<String>,
    onModeClick: () -> Unit,
    onReasoningClick: () -> Unit,
    onSend: () -> Unit,
    onCancel: () -> Unit,
) {
    Box(
        modifier = Modifier
            .fillMaxWidth()
            .imePadding()
            .navigationBarsPadding()
            .padding(horizontal = 16.dp, vertical = 8.dp),
    ) {
        Surface(
            modifier = Modifier.fillMaxWidth(),
            shape = RoundedCornerShape(24.dp),
            color = MaterialTheme.colorScheme.surface,
            border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline),
            shadowElevation = 8.dp,
        ) {
            Column(modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                // 待发送附件：与桌面端一致地贴在输入框上方，发送后一起清空。
                if (attachments.isNotEmpty()) {
                    FlowRow(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 2.dp, vertical = 2.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        attachments.forEach { item ->
                            AttachmentChip(item = item, onRemove = { onRemoveAttachment(item) })
                        }
                    }
                    Spacer(Modifier.height(4.dp))
                }
                if (attachmentStatus != null) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 6.dp, vertical = 2.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        CircularProgressIndicator(
                            modifier = Modifier.size(12.dp),
                            strokeWidth = 1.5.dp,
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = attachmentStatus,
                            fontSize = 12.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
                BasicTextField(
                    value = input,
                    onValueChange = onInputChange,
                    textStyle = TextStyle(
                        fontSize = 14.sp,
                        lineHeight = 22.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                    ),
                    maxLines = 5,
                    cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                    decorationBox = { inner ->
                        Box {
                            if (input.isEmpty()) {
                                Text(
                                    text = "描述你的任务…",
                                    fontSize = 14.sp,
                                    lineHeight = 22.sp,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 1,
                                )
                            }
                            inner()
                        }
                    },
                )
                // 模式单独占一行：不与输入文本或发送按钮挤在一起，窄屏也不会叠字。
                Spacer(Modifier.height(2.dp))
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    verticalArrangement = Arrangement.spacedBy(2.dp),
                ) {
                    ModeChip(
                        label = if (mode == "creator") "Creator" else "Agent",
                        onClick = onModeClick,
                        enabled = !running,
                    )
                    if (reasoningEfforts.isNotEmpty()) {
                        ModeChip(
                            label = reasoningLabel(reasoning),
                            onClick = onReasoningClick,
                            enabled = !running,
                        )
                    }
                }
                Spacer(Modifier.height(4.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    // 附件入口：图标与桌面输入区的加号一致，点击从底部选择照片或文件。
                    Box(
                        modifier = Modifier
                            .size(28.dp)
                            .clip(RoundedCornerShape(8.dp))
                            .border(
                                1.dp,
                                MaterialTheme.colorScheme.outline,
                                RoundedCornerShape(8.dp),
                            )
                            .background(MaterialTheme.colorScheme.surfaceVariant)
                            .clickable(enabled = !running && !attachmentsFull, onClick = onAddClick),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            Icons.Rounded.Add,
                            contentDescription = "添加附件",
                            tint = if (running || attachmentsFull) {
                                MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.4f)
                            } else {
                                MaterialTheme.colorScheme.onSurfaceVariant
                            },
                            modifier = Modifier.size(16.dp),
                        )
                    }
                    Spacer(Modifier.width(6.dp))
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(8.dp))
                            .clickable(onClick = onModelClick)
                            .padding(horizontal = 6.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            Icons.Outlined.AutoAwesome,
                            contentDescription = null,
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                            modifier = Modifier.size(14.dp),
                        )
                        Spacer(Modifier.width(4.dp))
                        Text(
                            text = selectedModel?.label ?: "模型",
                            fontSize = 13.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 180.dp),
                        )
                    }
                    Spacer(Modifier.weight(1f))
                    if (running) {
                        FilledIconButton(
                            onClick = onCancel,
                            modifier = Modifier
                                .size(34.dp)
                                .border(1.dp, MaterialTheme.colorScheme.outline, CircleShape),
                            colors = IconButtonDefaults.filledIconButtonColors(
                                containerColor = MaterialTheme.colorScheme.surfaceVariant,
                                contentColor = MaterialTheme.colorScheme.onSurface,
                            ),
                        ) {
                            Icon(
                                Icons.Rounded.Stop,
                                contentDescription = "停止",
                                modifier = Modifier.size(16.dp),
                            )
                        }
                    } else {
                        FilledIconButton(
                            onClick = onSend,
                            enabled = (input.isNotBlank() || attachments.isNotEmpty()) && attachmentStatus == null,
                            modifier = Modifier.size(34.dp),
                            colors = IconButtonDefaults.filledIconButtonColors(
                                containerColor = MaterialTheme.colorScheme.primary,
                                contentColor = MaterialTheme.colorScheme.onPrimary,
                                disabledContainerColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.4f),
                                disabledContentColor = MaterialTheme.colorScheme.onPrimary.copy(alpha = 0.6f),
                            ),
                        ) {
                            Icon(
                                Icons.Rounded.ArrowUpward,
                                contentDescription = "发送",
                                modifier = Modifier.size(16.dp),
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ModeChip(label: String, onClick: () -> Unit, enabled: Boolean) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(8.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.55f))
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            Icons.Outlined.Psychology,
            contentDescription = null,
            tint = if (enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
            modifier = Modifier.size(14.dp),
        )
        Spacer(Modifier.width(4.dp))
        Text(
            label,
            fontSize = 12.sp,
            color = if (enabled) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.5f),
            maxLines = 1,
        )
        Spacer(Modifier.width(2.dp))
        Icon(
            Icons.Outlined.UnfoldMore,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(13.dp),
        )
    }
}

/** 分享文本里的首条 http(s) 链接；没有就按纯文本预览。 */
private fun extractShareUrl(text: String): String? = Regex("""https?://\S+""")
    .find(text)
    ?.value
    ?.trimEnd { it in ",.;:!?、，。；：！？）)】]》>\"'" }

/**
 * 分享进来的内容预览：链接先渲染网页（失败回退纯文本），
 * 下方可以让用户补一句「要它做什么」，留空就只发原文。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ShareSheet(
    sharedText: String,
    onDismiss: () -> Unit,
    onSend: (String) -> Unit,
) {
    val url = remember(sharedText) { extractShareUrl(sharedText) }
    var instruction by remember(sharedText) { mutableStateOf("") }
    var renderFailed by remember(url) { mutableStateOf(false) }
    var loading by remember(url) { mutableStateOf(url != null) }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp)
                .padding(bottom = 24.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "分享到 Sigma Plus",
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = if (url != null) "链接" else "文本",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .heightIn(max = 240.dp)
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant)
                    .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(12.dp)),
            ) {
                if (url != null && !renderFailed) {
                    ShareWebPreview(
                        url = url,
                        onLoaded = { loading = false },
                        onFailed = {
                            loading = false
                            renderFailed = true
                        },
                    )
                } else {
                    Text(
                        text = sharedText,
                        fontSize = 13.sp,
                        lineHeight = 20.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 6,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.padding(14.dp),
                    )
                }
                if (loading && url != null && !renderFailed) {
                    CircularProgressIndicator(
                        modifier = Modifier
                            .align(Alignment.Center)
                            .size(22.dp),
                        strokeWidth = 2.dp,
                    )
                }
            }
            Text(
                text = url ?: sharedText,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            BasicTextField(
                value = instruction,
                onValueChange = { instruction = it },
                textStyle = TextStyle(
                    fontSize = 14.sp,
                    lineHeight = 22.sp,
                    color = MaterialTheme.colorScheme.onSurface,
                ),
                cursorBrush = SolidColor(MaterialTheme.colorScheme.primary),
                maxLines = 3,
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(12.dp))
                    .background(MaterialTheme.colorScheme.surface)
                    .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(12.dp))
                    .padding(horizontal = 12.dp, vertical = 10.dp),
                decorationBox = { inner ->
                    Box {
                        if (instruction.isEmpty()) {
                            Text(
                                text = "需要它做什么？可留空直接发送",
                                fontSize = 14.sp,
                                color = MaterialTheme.colorScheme.onSurfaceVariant,
                                maxLines = 1,
                            )
                        }
                        inner()
                    }
                },
            )
            Button(
                onClick = {
                    val message = buildString {
                        if (instruction.isNotBlank()) {
                            append(instruction.trim())
                            append("\n\n")
                        }
                        append(sharedText.trim())
                    }
                    onSend(message)
                },
                modifier = Modifier.fillMaxWidth(),
            ) {
                Text("发送")
            }
        }
    }
}

/** 网页预览：只关心主文档是否加载失败，子资源失败不影响回退判定。 */
@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun ShareWebPreview(
    url: String,
    onLoaded: () -> Unit,
    onFailed: () -> Unit,
) {
    AndroidView(
        modifier = Modifier
            .fillMaxWidth()
            .height(220.dp),
        factory = { ctx ->
            WebView(ctx).apply {
                settings.javaScriptEnabled = true
                settings.domStorageEnabled = true
                webViewClient = object : WebViewClient() {
                    override fun onPageFinished(view: WebView?, loadedUrl: String?) {
                        onLoaded()
                    }

                    override fun onReceivedError(
                        view: WebView?,
                        request: WebResourceRequest?,
                        error: WebResourceError?,
                    ) {
                        if (request?.isForMainFrame == true) onFailed()
                    }
                }
                loadUrl(url)
            }
        },
        onRelease = { view ->
            view.stopLoading()
            view.loadUrl("about:blank")
            view.destroy()
        },
    )
}

/** 输入区里的附件条目：名称 + 大小 + 移除，图片与文件用不同图标区分。 */
@Composable
private fun AttachmentChip(item: PendingAttachment, onRemove: () -> Unit) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(10.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .border(1.dp, MaterialTheme.colorScheme.outline, RoundedCornerShape(10.dp))
            .padding(start = 8.dp, end = 4.dp, top = 5.dp, bottom = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = if (item.isImage) Icons.Outlined.Image else Icons.Outlined.AttachFile,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(14.dp),
        )
        Spacer(Modifier.width(5.dp))
        Column(modifier = Modifier.widthIn(max = 150.dp)) {
            Text(
                text = item.name,
                fontSize = 12.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (item.sizeLabel.isNotEmpty()) {
                Text(
                    text = item.sizeLabel,
                    fontSize = 10.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }
        Spacer(Modifier.width(4.dp))
        Box(
            modifier = Modifier
                .size(18.dp)
                .clip(CircleShape)
                .clickable(onClick = onRemove),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                Icons.Outlined.Close,
                contentDescription = "移除附件",
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(12.dp),
            )
        }
    }
}

/** 附件选择弹层里的一行：图标 + 标题 + 说明。 */
@Composable
private fun AttachOption(
    icon: ImageVector,
    title: String,
    hint: String,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(12.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 8.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(20.dp),
        )
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(
                text = hint,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun Greeting() {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(24.dp),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Text(
            text = "Hey，Landis",
            fontSize = 20.sp,
            fontWeight = FontWeight.SemiBold,
            color = MaterialTheme.colorScheme.onBackground,
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = "输入任务，Enter 发送",
            fontSize = 13.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun TurnBlock(turn: ChatTurn, liveReasoning: String, liveText: String) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        if (turn.user.isNotBlank()) {
            Column(
                modifier = Modifier.fillMaxWidth(),
                horizontalAlignment = Alignment.End,
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                UserBubble(turn.user)
                MessageTimestamp(chatTimestamp(turn.startedAt))
            }
        }
        if (turn.steps.isNotEmpty() || liveReasoning.isNotBlank()) {
            ProcessSection(turn = turn, liveReasoning = liveReasoning)
        }
        if (turn.response.isNotBlank()) {
            AssistantBubble(turn.response)
            MessageTimestamp(chatTimestamp(turn.respondedAt))
        }
        if (liveText.isNotBlank()) StreamingAssistantBubble(liveText)
        turn.error?.let { ErrorCard(it) }
        if (turn.endedAt != null) TurnFooter(turn)
    }
}

/**
 * 一轮的过程区：思考、旁白、工具调用都收在这里。
 * 运行中默认展开，本轮结束后自动折叠，和电脑端一致。
 */
@Composable
private fun ProcessSection(turn: ChatTurn, liveReasoning: String) {
    var expanded by remember(turn.key, turn.endedAt) { mutableStateOf(turn.endedAt == null) }
    val blocks = remember(turn.steps) { buildProcessBlocks(turn.steps) }
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .clickable { expanded = !expanded },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = "过程",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.weight(1f))
            Text(
                text = processMeta(turn),
                fontSize = 12.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        if (expanded) {
            Column(
                modifier = Modifier.padding(start = 20.dp, top = 4.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                blocks.forEachIndexed { index, block ->
                    when (block) {
                        is ProcessBlock.Reasoning -> ReasoningCard(
                            text = block.text,
                            streaming = false,
                            cardKey = "${turn.key}-r$index",
                        )
                        is ProcessBlock.Narration -> NarrationRow(block.text)
                        is ProcessBlock.Tools -> ToolGroupBlock(
                            block = block,
                            groupKey = "${turn.key}-g$index",
                        )
                    }
                }
                if (liveReasoning.isNotBlank()) {
                    ReasoningCard(
                        text = liveReasoning,
                        streaming = true,
                        cardKey = "${turn.key}-live",
                    )
                }
            }
        }
    }
}

/** 过程块：连续的工具调用归一组，旁白打断分组，思考并入相邻那一组。 */
private sealed interface ProcessBlock {
    data class Reasoning(val text: String) : ProcessBlock
    data class Narration(val text: String) : ProcessBlock
    data class Tools(val tools: List<ChatTool>, val reasoning: List<String>) : ProcessBlock
}

private fun buildProcessBlocks(steps: List<ChatStep>): List<ProcessBlock> {
    val blocks = mutableListOf<ProcessBlock>()
    val tools = mutableListOf<ChatTool>()
    val reasoning = mutableListOf<String>()
    fun flush() {
        if (tools.isEmpty() && reasoning.isEmpty()) return
        blocks += ProcessBlock.Tools(tools.toList(), reasoning.toList())
        tools.clear()
        reasoning.clear()
    }
    for (step in steps) {
        when (step) {
            is ChatStep.Tool -> tools += step.tool
            is ChatStep.Reasoning -> reasoning += step.text
            is ChatStep.Narration -> {
                flush()
                blocks += ProcessBlock.Narration(step.text)
            }
        }
    }
    flush()
    return blocks
}

/**
 * 一组工具调用：摘要行照电脑端的口径统计（写入 / 编辑 / 读取按文件去重，其余按次数），
 * 默认收起，点一下看逐条明细；运行中在摘要下面显示当前这一条在做什么。
 */
@Composable
private fun ToolGroupBlock(block: ProcessBlock.Tools, groupKey: String) {
    var expanded by remember(groupKey) { mutableStateOf(false) }
    val running = block.tools.lastOrNull { it.status == ToolStatus.Running }
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(8.dp))
                .clickable { expanded = !expanded },
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = toolSummary(block.tools, block.reasoning.size).ifBlank { "处理中…" },
                fontSize = 12.5.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }
        if (running != null) {
            Row(
                modifier = Modifier.padding(start = 20.dp, top = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                CircularProgressIndicator(
                    modifier = Modifier.size(11.dp),
                    strokeWidth = 1.6.dp,
                    color = MaterialTheme.colorScheme.primary,
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = "正在${toolKindOf(running.name).verb} ${toolLabelOf(running)}",
                    fontSize = 12.sp,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
        if (expanded) {
            Column(
                modifier = Modifier.padding(start = 20.dp, top = 4.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                block.reasoning.forEachIndexed { index, text ->
                    ReasoningCard(
                        text = text,
                        streaming = false,
                        cardKey = "$groupKey-t$index",
                    )
                }
                block.tools.forEach { tool -> ToolRow(tool) }
            }
        }
    }
}

/** 摘要里的「N 次调用 · Xs」：调用次数按 assistant 消息计，和桌面端一致。 */
private fun processMeta(turn: ChatTurn): String {
    val seconds = turn.durationMs?.let { (it / 1000.0).roundToLong() }
    return if (seconds != null && seconds > 0) {
        "${turn.calls} 次调用 · ${seconds}s"
    } else {
        "${turn.calls} 次调用"
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TurnFooter(turn: ChatTurn) {
    val usage = turn.usage
    val durationMs = turn.durationMs ?: 0L
    val totalTokens = usage?.totalTokens ?: 0
    val window = turn.contextWindow ?: 0
    if (turn.changes.isEmpty() && durationMs <= 0 && totalTokens <= 0 && window <= 0) return

    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        if (turn.changes.isNotEmpty()) ChangesCard(turn.changes)
        FlowRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (durationMs > 0) {
                StatChip(formatDuration(durationMs)) {
                    Icon(
                        Icons.Outlined.Schedule,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(12.dp),
                    )
                }
            }
            if (usage != null && totalTokens > 0) {
                StatChip(tokenLabel(usage))
            }
            if (usage != null && usage.outputTokens > 0 && durationMs >= 300) {
                val speed = (usage.outputTokens / (durationMs / 1000.0)).roundToInt()
                StatChip("$speed tok/s")
            }
            if (window > 0 && totalTokens > 0) {
                ContextRing(percent = totalTokens.toFloat() / window * 100f)
            }
        }
    }
}

@Composable
private fun StatChip(text: String, icon: (@Composable () -> Unit)? = null) {
    Row(
        modifier = Modifier
            .height(22.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            icon()
            Spacer(Modifier.width(5.dp))
        }
        Text(
            text = text,
            fontSize = 11.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
        )
    }
}

/** 上下文占用环：正常蓝、60% 以上橙、85% 以上红。 */
@Composable
private fun ContextRing(percent: Float) {
    val clamped = percent.coerceIn(0f, 100f)
    val color = when {
        clamped >= 85f -> Color(0xFFEF5350)
        clamped >= 60f -> Color(0xFFF0A94C)
        else -> MaterialTheme.colorScheme.primary
    }
    val track = MaterialTheme.colorScheme.outline
    Row(
        modifier = Modifier
            .height(22.dp)
            .clip(RoundedCornerShape(999.dp))
            .background(MaterialTheme.colorScheme.surfaceVariant)
            .padding(start = 5.dp, end = 9.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Canvas(modifier = Modifier.size(14.dp)) {
            val stroke = 2.4.dp.toPx()
            val radius = (size.minDimension - stroke) / 2f
            drawCircle(color = track, radius = radius, style = Stroke(stroke))
            if (clamped > 0f) {
                drawArc(
                    color = color,
                    startAngle = -90f,
                    sweepAngle = 360f * clamped / 100f,
                    useCenter = false,
                    style = Stroke(width = stroke, cap = StrokeCap.Round),
                    topLeft = Offset((size.width - radius * 2) / 2f, (size.height - radius * 2) / 2f),
                    size = Size(radius * 2, radius * 2),
                )
            }
        }
        Spacer(Modifier.width(6.dp))
        Text(
            text = "${clamped.roundToInt()}%",
            fontSize = 11.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

/** 本轮改动：默认折叠成一行，展开后逐个文件列出增删行数。 */
@Composable
private fun ChangesCard(changes: List<FileChange>) {
    var expanded by remember { mutableStateOf(false) }
    val withStats = changes.filter { it.added != null || it.removed != null }
    val totalAdded = withStats.sumOf { it.added ?: 0 }
    val totalRemoved = withStats.sumOf { it.removed ?: 0 }
    val shape = RoundedCornerShape(12.dp)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(MaterialTheme.colorScheme.surfaceVariant.copy(alpha = 0.45f))
            .border(1.dp, MaterialTheme.colorScheme.outline, shape),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable { expanded = !expanded }
                .padding(horizontal = 12.dp, vertical = 9.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(26.dp)
                    .clip(RoundedCornerShape(7.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    Icons.Outlined.Description,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    modifier = Modifier.size(15.dp),
                )
            }
            Spacer(Modifier.width(10.dp))
            Text(
                text = "${changes.size} 个文件已更改",
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                color = MaterialTheme.colorScheme.onSurface,
            )
            Spacer(Modifier.weight(1f))
            if (withStats.isNotEmpty()) {
                Text("+$totalAdded", fontSize = 12.sp, color = Color(0xFF3FB950))
                Spacer(Modifier.width(8.dp))
                Text("-$totalRemoved", fontSize = 12.sp, color = Color(0xFFF85149))
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier
                        .width(1.dp)
                        .height(16.dp)
                        .background(MaterialTheme.colorScheme.outline),
                )
                Spacer(Modifier.width(8.dp))
            }
            Icon(
                if (expanded) Icons.Outlined.Close else Icons.Outlined.UnfoldMore,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
            )
        }
        if (expanded) {
            HorizontalDivider(color = MaterialTheme.colorScheme.outline)
            for (change in changes) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = changeName(change.path),
                        fontSize = 12.5.sp,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = change.path,
                        fontSize = 11.5.sp,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    if (change.added != null || change.removed != null) {
                        change.added?.let {
                            Spacer(Modifier.width(6.dp))
                            Text("+$it", fontSize = 11.5.sp, color = Color(0xFF3FB950))
                        }
                        change.removed?.let {
                            Spacer(Modifier.width(6.dp))
                            Text("-$it", fontSize = 11.5.sp, color = Color(0xFFF85149))
                        }
                    } else {
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = if (change.created) "新增" else "已修改",
                            fontSize = 11.5.sp,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }
    }
}

private fun changeName(path: String): String =
    path.split('/', '\\').lastOrNull { it.isNotBlank() } ?: path

private fun formatTokens(value: Int): String = when {
    value >= 1_000_000 -> String.format(Locale.US, "%.1fM", value / 1_000_000.0)
    value >= 1000 -> String.format(Locale.US, "%.1fk", value / 1000.0)
    else -> value.toString()
}

private fun formatDuration(ms: Long): String {
    val seconds = ms / 1000.0
    return when {
        seconds < 1 -> "${ms.coerceAtLeast(1)}ms"
        seconds < 10 -> String.format(Locale.US, "%.1fs", seconds)
        else -> "${seconds.roundToLong()}s"
    }
}

private fun tokenLabel(usage: TurnUsage): String {
    val parts = buildList {
        if (usage.promptTokens > 0) add("↑${formatTokens(usage.promptTokens)}")
        if (usage.outputTokens > 0) add("↓${formatTokens(usage.outputTokens)}")
    }
    return parts.joinToString(" ")
}

@Composable
private fun NarrationRow(text: String) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(IntrinsicSize.Min),
    ) {
        Box(
            modifier = Modifier
                .width(2.dp)
                .fillMaxHeight()
                .background(MaterialTheme.colorScheme.outline),
        )
        Spacer(Modifier.width(8.dp))
        MarkdownText(
            markdown = text,
            modifier = Modifier.weight(1f),
            textColor = MaterialTheme.colorScheme.onSurfaceVariant.toArgb(),
            textSizeSp = 13f,
        )
    }
}

@Composable
private fun UserBubble(text: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.End,
    ) {
        Surface(
            color = MaterialTheme.colorScheme.surfaceVariant,
            contentColor = MaterialTheme.colorScheme.onSurface,
            shape = RoundedCornerShape(20.dp),
            modifier = Modifier.widthIn(max = 320.dp),
        ) {
            Text(
                text = text,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 10.dp),
                style = TextStyle(fontSize = 14.sp, lineHeight = 22.sp),
            )
        }
    }
}

@Composable
private fun AssistantBubble(text: String) {
    Column(modifier = Modifier.fillMaxWidth()) {
        BrandHeader()
        Spacer(Modifier.height(4.dp))
        MarkdownText(
            markdown = text,
            modifier = Modifier.fillMaxWidth(),
            textColor = MaterialTheme.colorScheme.onSurface.toArgb(),
        )
    }
}

/**
 * 流式正文：用 Compose 文本而不是 Markwon。
 * Markwon 每次渲染都会整段重排，逐 token 调用会让整屏不停闪；文本模型则只做增量排版，
 * 滚到底时视觉是连续生长的。落盘后由 AssistantBubble 接管，做一次 Markdown 格式化。
 */
@Composable
private fun StreamingAssistantBubble(text: String) {
    Column(modifier = Modifier.fillMaxWidth()) {
        BrandHeader()
        Spacer(Modifier.height(4.dp))
        Text(
            text = text,
            modifier = Modifier.fillMaxWidth(),
            style = TextStyle(
                fontSize = 14.sp,
                lineHeight = 22.sp,
                color = MaterialTheme.colorScheme.onSurface,
            ),
        )
    }
}

@Composable
private fun BrandHeader() {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Image(
            painter = painterResource(R.drawable.sigma_logo),
            contentDescription = null,
            modifier = Modifier.size(18.dp),
        )
        Spacer(Modifier.width(6.dp))
        Text(
            text = "SIGMA",
            fontSize = 11.sp,
            fontWeight = FontWeight.SemiBold,
            letterSpacing = 1.2.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
    }
}

@Composable
private fun ReasoningCard(text: String, streaming: Boolean, cardKey: Any) {
    // 展开状态要绑在稳定标识上：用正文当 key 会在流式时被重置，点开立刻就收回。
    var expanded by remember(cardKey) { mutableStateOf(false) }
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { expanded = !expanded },
    ) {
        Row(
            modifier = Modifier.padding(vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = if (streaming) "思考中" else "思考",
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = text.replace("\n", " ").trim(),
                fontSize = 13.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
        }
        if (expanded) {
            MarkdownText(
                markdown = text,
                modifier = Modifier.padding(start = 20.dp, top = 4.dp),
                textColor = MaterialTheme.colorScheme.onSurfaceVariant.toArgb(),
                textSizeSp = 12.5f,
            )
        }
    }
}

/** 分组里的一条工具调用：动作标签 + 名称 + 路径，点开看参数与输出。 */
@Composable
private fun ToolRow(tool: ChatTool) {
    var expanded by remember(tool.callId) { mutableStateOf(false) }
    val entry = remember(tool.name, tool.args) { toolEntriesOf(tool.name, tool.args).firstOrNull() }
    val failed = tool.status == ToolStatus.Failed
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clickable { expanded = !expanded },
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            ToolState(tool.status)
            Spacer(Modifier.width(6.dp))
            entry?.let {
                Text(
                    text = it.type,
                    fontSize = 10.sp,
                    fontWeight = FontWeight.Medium,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.width(38.dp),
                    maxLines = 1,
                )
            }
            Text(
                text = entry?.name ?: toolTitle(tool.name),
                fontSize = 12.5.sp,
                color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Icon(
                if (expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
            )
        }
        entry?.detail?.let { detail ->
            Text(
                text = detail,
                fontSize = 11.sp,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.padding(start = 20.dp),
            )
        }
        if (tool.changes.isNotEmpty()) {
            Column(
                modifier = Modifier.padding(start = 20.dp, top = 2.dp, bottom = 2.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                for (change in tool.changes) ToolChangeRow(change)
            }
        }
        if (expanded) {
            Column(
                modifier = Modifier.padding(start = 20.dp, top = 4.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (tool.args.isNotBlank()) ToolSection("参数", tool.args, false)
                if (tool.output.isNotBlank()) {
                    ToolSection(if (failed) "错误" else "输出", tool.output, failed)
                }
            }
        }
    }
}

@Composable
private fun ToolChangeRow(change: FileChange) {
    val name = changeName(change.path)
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (name != change.path) {
            Text(
                text = name,
                fontSize = 12.5.sp,
                color = MaterialTheme.colorScheme.onSurface,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.width(8.dp))
        }
        Text(
            text = change.path,
            fontSize = 11.5.sp,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        change.added?.let {
            Spacer(Modifier.width(6.dp))
            Text("+$it", fontSize = 11.5.sp, color = Color(0xFF3FB950))
        }
        change.removed?.let {
            Spacer(Modifier.width(6.dp))
            Text("-$it", fontSize = 11.5.sp, color = Color(0xFFF85149))
        }
    }
}

@Composable
private fun ToolState(status: ToolStatus) {
    when (status) {
        ToolStatus.Running -> CircularProgressIndicator(
            modifier = Modifier.size(12.dp),
            strokeWidth = 1.5.dp,
        )
        ToolStatus.Done -> Icon(
            Icons.Outlined.CheckCircle,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.size(14.dp),
        )
        ToolStatus.Failed -> Icon(
            Icons.Outlined.ErrorOutline,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.error,
            modifier = Modifier.size(14.dp),
        )
    }
}

@Composable
private fun ToolSection(label: String, content: String, isError: Boolean) {
    Column {
        Text(
            text = label,
            fontSize = 10.5.sp,
            fontWeight = FontWeight.Medium,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(4.dp))
        Text(
            text = content,
            fontFamily = FontFamily.Monospace,
            fontSize = 12.5.sp,
            lineHeight = 20.sp,
            color = if (isError) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface,
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(10.dp))
                .background(MaterialTheme.colorScheme.surfaceVariant)
                .padding(horizontal = 12.dp, vertical = 10.dp),
            maxLines = 30,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

@Composable
private fun ApprovalCard(approval: ApprovalUi, onAllow: () -> Unit, onDeny: () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text("需要确认", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary)
            Text(approval.title, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
            approval.detail?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, fontFamily = FontFamily.Monospace)
            }
            approval.reason?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = onDeny, modifier = Modifier.weight(1f)) { Text("拒绝") }
                Button(onClick = onAllow, modifier = Modifier.weight(1f)) { Text("允许一次") }
            }
        }
    }
}

@Composable
private fun QuestionCard(
    question: QuestionUi,
    onSubmit: (QuestionUi, Map<String, Set<String>>, Map<String, String>) -> Unit,
) {
    var selections by remember(question.id) { mutableStateOf<Map<String, Set<String>>>(emptyMap()) }
    var customs by remember(question.id) { mutableStateOf<Map<String, String>>(emptyMap()) }
    var index by remember(question.id) { mutableStateOf(0) }

    val total = question.questions.size.coerceAtLeast(1)
    // 与桌面端同一判定：有选择或有自定义输入即已作答；非必答题可以留空。
    fun answered(item: QuestionItemUi): Boolean {
        if (selections[item.id].orEmpty().isNotEmpty()) return true
        if (customs[item.id].orEmpty().isNotBlank()) return true
        return !item.required
    }

    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = "需要你的确认",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = "${index + 1} / $total",
                    style = MaterialTheme.typography.labelMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            // 进度条：多题时能一眼看出还剩几题。
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(3.dp)
                    .clip(RoundedCornerShape(2.dp))
                    .background(MaterialTheme.colorScheme.outline.copy(alpha = 0.3f)),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth((index + 1).toFloat() / total)
                        .height(3.dp)
                        .clip(RoundedCornerShape(2.dp))
                        .background(MaterialTheme.colorScheme.primary),
                )
            }

            val item = question.questions.getOrNull(index)
            if (item != null) {
                item.header?.takeIf { it.isNotBlank() }?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Row(verticalAlignment = Alignment.Top) {
                    if (item.required) {
                        Text(
                            text = "*",
                            style = MaterialTheme.typography.titleSmall,
                            color = MaterialTheme.colorScheme.error,
                        )
                    }
                    Text(
                        text = item.question,
                        style = MaterialTheme.typography.titleSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
                item.detail?.takeIf { it.isNotBlank() }?.let {
                    Text(
                        text = it,
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                if (item.options.isNotEmpty()) {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        for (option in item.options) {
                            val selected = selections[item.id]?.contains(option.label) == true
                            FilterChip(
                                selected = selected,
                                onClick = {
                                    if (item.multiSelect) {
                                        val current = selections[item.id].orEmpty()
                                        val next = if (selected) {
                                            current - option.label
                                        } else {
                                            current + option.label
                                        }
                                        selections = selections + (item.id to next)
                                    } else {
                                        // 单选：选选项即清掉自定义输入，答案只有一个来源。
                                        selections = selections + (item.id to setOf(option.label))
                                        customs = customs - item.id
                                    }
                                },
                                label = { Text(option.label) },
                                modifier = Modifier.fillMaxWidth(),
                            )
                            option.description?.let {
                                Text(
                                    it,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.padding(start = 12.dp),
                                )
                            }
                        }
                    }
                }
                OutlinedTextField(
                    value = customs[item.id].orEmpty(),
                    onValueChange = { text ->
                        customs = customs + (item.id to text)
                        if (!item.multiSelect && text.isNotBlank()) {
                            selections = selections - item.id
                        }
                    },
                    label = { Text(if (item.options.isEmpty()) "回答" else "输入你的答案（覆盖选项）") },
                    modifier = Modifier.fillMaxWidth(),
                    maxLines = 3,
                )
            }

            Row(
                modifier = Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                OutlinedButton(
                    onClick = { if (index > 0) index -= 1 },
                    enabled = index > 0,
                    contentPadding = PaddingValues(horizontal = 12.dp, vertical = 0.dp),
                ) {
                    Text("上一题", fontSize = 13.sp)
                }
                Row(
                    modifier = Modifier.weight(1f),
                    horizontalArrangement = Arrangement.Center,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (dotIndex in question.questions.indices) {
                        Box(
                            modifier = Modifier
                                .padding(horizontal = 3.dp)
                                .size(7.dp)
                                .clip(CircleShape)
                                .background(
                                    if (dotIndex == index) {
                                        MaterialTheme.colorScheme.primary
                                    } else {
                                        MaterialTheme.colorScheme.outline.copy(alpha = 0.5f)
                                    },
                                )
                                .clickable { index = dotIndex },
                        )
                    }
                }
                Button(
                    onClick = {
                        if (index < total - 1) index += 1 else onSubmit(question, selections, customs)
                    },
                    enabled = item == null || answered(item),
                    contentPadding = PaddingValues(horizontal = 14.dp, vertical = 0.dp),
                ) {
                    Text(if (index < total - 1) "下一题" else "提交", fontSize = 13.sp)
                }
            }
        }
    }
}

@Composable
private fun TypingIndicator() {
    Row(verticalAlignment = Alignment.CenterVertically) {
        CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
        Spacer(Modifier.width(8.dp))
        Text("正在思考…", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}

/** 列表顶部：更早的历史还没取完时给一个入口，点了就取下一页。 */
@Composable
private fun OlderHistoryRow(loading: Boolean, onLoad: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .clickable(enabled = !loading) { onLoad() }
            .padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.Center,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (loading) {
            CircularProgressIndicator(modifier = Modifier.size(14.dp), strokeWidth = 2.dp)
            Spacer(Modifier.width(8.dp))
            Text(
                "正在加载更早的消息…",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        } else {
            Text(
                "查看更早的消息",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

/** 消息时间：灰色小字，放在气泡下方；时间为空时不渲染。 */
@Composable
private fun MessageTimestamp(text: String) {
    if (text.isBlank()) return
    Text(
        text = text,
        fontSize = 11.sp,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(horizontal = 6.dp),
    )
}

@Composable
private fun ErrorCard(message: String) {

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(10.dp))
            .background(Color(0x1FE8463A))
            .padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(
            Icons.Outlined.ErrorOutline,
            contentDescription = null,
            tint = MaterialTheme.colorScheme.error,
            modifier = Modifier.size(16.dp),
        )
        Spacer(Modifier.width(8.dp))
        Text(
            text = message,
            fontSize = 13.sp,
            lineHeight = 20.sp,
            color = MaterialTheme.colorScheme.error,
        )
    }
}

@Composable
private fun connectionColor(connection: ConnState): Color = when (connection) {
    is ConnState.Connected -> Color(0xFF22A06B)
    is ConnState.Connecting, is ConnState.Reconnecting -> Color(0xFFE6A23C)
    is ConnState.Failed -> MaterialTheme.colorScheme.error
    ConnState.Disconnected -> Color(0xFF9A9AA3)
}

private fun connectionLabel(connection: ConnState): String = when (connection) {
    is ConnState.Connected -> "已连接"
    is ConnState.Connecting -> "连接中"
    is ConnState.Reconnecting -> "重连中"
    is ConnState.Failed -> "连接失败"
    ConnState.Disconnected -> "未连接"
}
