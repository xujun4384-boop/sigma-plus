package com.sigma.plus.pad.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.FilterChip
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sigma.plus.pad.data.ConnState
import com.sigma.plus.pad.data.ScheduleTask
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** 新建任务的重复方式；手机只暴露最常用的四种，cron 留给电脑端。 */
private enum class RepeatKind(val label: String) {
    Once("一次"),
    Daily("每天"),
    Weekly("每周"),
    Interval("间隔"),
}

/**
 * 定时任务页：展示电脑端全部任务，并提供最简的创建入口。
 * 数据只存在电脑端，手机端不缓存到磁盘。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ScheduleScreen(
    tasks: List<ScheduleTask>,
    loading: Boolean,
    connection: ConnState,
    onRefresh: () -> Unit,
    onCreate: suspend (JsonObject) -> Unit,
    onToggle: (String, Boolean) -> Unit,
    onRun: (String) -> Unit,
    onDelete: (String) -> Unit,
) {
    var showForm by rememberSaveable { mutableStateOf(false) }
    var pendingDelete by remember { mutableStateOf<ScheduleTask?>(null) }

    LaunchedEffect(Unit) { onRefresh() }

    Box(modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        LazyColumn(
            modifier = Modifier.fillMaxSize(),
            contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 96.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            item(key = "head") {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "定时任务",
                            style = MaterialTheme.typography.headlineSmall,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = if (tasks.isEmpty()) "电脑端还没有任务" else "共 ${tasks.size} 条",
                            style = MaterialTheme.typography.bodySmall,
                            color = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                    if (loading) {
                        CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                    } else {
                        IconButton(onClick = onRefresh) {
                            Icon(Icons.Outlined.Refresh, contentDescription = "刷新")
                        }
                    }
                    Spacer(Modifier.width(4.dp))
                    FilledTonalButton(onClick = { showForm = true }) {
                        Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("新建")
                    }
                }
            }

            if (connection !is ConnState.Connected) {
                item(key = "offline") {
                    Text(
                        text = "未连接电脑端，任务列表不可用",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            } else if (tasks.isEmpty() && !loading) {
                item(key = "empty") {
                    Text(
                        text = "在电脑端或这里新建一条，到点会推送提醒。",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }

            items(tasks, key = { it.id }) { task ->
                ScheduleRow(
                    task = task,
                    onToggle = { onToggle(task.id, !task.active) },
                    onRun = { onRun(task.id) },
                    onDelete = { pendingDelete = task },
                )
            }
        }
    }

    if (showForm) {
        ScheduleEditor(
            onDismiss = { showForm = false },
            onSubmit = { payload -> onCreate(payload) },
        )
    }

    pendingDelete?.let { task ->
        AlertDialog(
            onDismissRequest = { pendingDelete = null },
            title = { Text("删除任务") },
            text = { Text("「${task.title}」会从电脑端删除，且不可恢复。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingDelete = null
                        onDelete(task.id)
                    },
                ) { Text("删除") }
            },
            dismissButton = { TextButton(onClick = { pendingDelete = null }) { Text("取消") } },
        )
    }
}

@Composable
private fun ScheduleRow(
    task: ScheduleTask,
    onToggle: () -> Unit,
    onRun: () -> Unit,
    onDelete: () -> Unit,
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = task.title,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                Text(
                    text = when {
                        !task.active -> "已暂停"
                        task.notify -> "提醒开"
                        else -> "静默"
                    },
                    style = MaterialTheme.typography.labelSmall,
                    color = if (task.active) {
                        MaterialTheme.colorScheme.primary
                    } else {
                        MaterialTheme.colorScheme.onSurfaceVariant
                    },
                )
            }
            Spacer(Modifier.height(4.dp))
            Text(
                text = "${task.timingText} · ${task.nextRunText}",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (task.prompt.isNotBlank()) {
                Spacer(Modifier.height(2.dp))
                Text(
                    text = task.prompt,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (task.lastStatus == "failed" && task.lastError != null) {
                Spacer(Modifier.height(2.dp))
                Text(
                    text = "上次失败：${task.lastError}",
                    style = MaterialTheme.typography.labelSmall,
                    color = MaterialTheme.colorScheme.error,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.height(6.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                TextButton(onClick = onToggle) {
                    Text(if (task.active) "暂停" else "启用")
                }
                TextButton(onClick = onRun) {
                    Icon(Icons.Outlined.PlayArrow, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("立即执行")
                }
                Spacer(Modifier.weight(1f))
                IconButton(onClick = onDelete) {
                    Icon(
                        Icons.Outlined.DeleteOutline,
                        contentDescription = "删除",
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
        }
    }
}

/**
 * 新建表单：只保留「叫什么是、什么时候、说什么」三件事。
 * 复杂规则（cron、指定会话、模型路由）仍然在电脑端做。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun ScheduleEditor(
    onDismiss: () -> Unit,
    onSubmit: suspend (JsonObject) -> Unit,
) {
    var title by rememberSaveable { mutableStateOf("") }
    var prompt by rememberSaveable { mutableStateOf("") }
    var repeat by rememberSaveable { mutableStateOf(RepeatKind.Daily) }
    var time by rememberSaveable { mutableStateOf("09:00") }
    var minutes by rememberSaveable { mutableStateOf("10") }
    var weekdays by rememberSaveable { mutableStateOf(setOf(1, 2, 3, 4, 5)) }
    var notify by rememberSaveable { mutableStateOf(true) }
    var saving by remember { mutableStateOf(false) }
    var localError by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()

    val timeValid = Regex("^([01]?\\d|2[0-3]):[0-5]\\d$").matches(time.trim())
    val minutesValue = minutes.trim().toIntOrNull() ?: 0
    val canSave = title.isNotBlank() && prompt.isNotBlank() &&
        (repeat == RepeatKind.Once || repeat == RepeatKind.Interval || timeValid) &&
        (repeat != RepeatKind.Interval || minutesValue >= 1) &&
        (repeat != RepeatKind.Once || minutesValue >= 1) &&
        (repeat != RepeatKind.Weekly || weekdays.isNotEmpty())

    ModalBottomSheet(onDismissRequest = { if (!saving) onDismiss() }) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text("新建定时任务", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)

            OutlinedTextField(
                value = title,
                onValueChange = { title = it.take(120); localError = null },
                label = { Text("名称") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
            OutlinedTextField(
                value = prompt,
                onValueChange = { prompt = it; localError = null },
                label = { Text("到点执行什么") },
                placeholder = { Text("例如：提醒我起来喝杯水") },
                minLines = 3,
                modifier = Modifier.fillMaxWidth(),
            )

            Text("什么时候", style = MaterialTheme.typography.labelLarge)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                RepeatKind.entries.forEach { kind ->
                    FilterChip(
                        selected = repeat == kind,
                        onClick = { repeat = kind },
                        label = { Text(kind.label) },
                    )
                }
            }

            when (repeat) {
                RepeatKind.Once -> OutlinedTextField(
                    value = minutes,
                    onValueChange = { minutes = it.filter(Char::isDigit).take(4) },
                    label = { Text("多少分钟后执行") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                )
                RepeatKind.Interval -> OutlinedTextField(
                    value = minutes,
                    onValueChange = { minutes = it.filter(Char::isDigit).take(4) },
                    label = { Text("每隔多少分钟") },
                    singleLine = true,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    modifier = Modifier.fillMaxWidth(),
                )
                RepeatKind.Daily, RepeatKind.Weekly -> {
                    OutlinedTextField(
                        value = time,
                        onValueChange = { time = it.take(5); localError = null },
                        label = { Text("时间（HH:mm）") },
                        singleLine = true,
                        isError = !timeValid,
                        modifier = Modifier.fillMaxWidth(),
                    )
                    if (repeat == RepeatKind.Weekly) {
                        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            listOf("一", "二", "三", "四", "五", "六", "日").forEachIndexed { index, label ->
                                val day = index + 1
                                FilterChip(
                                    selected = day in weekdays,
                                    onClick = {
                                        weekdays = if (day in weekdays) weekdays - day else weekdays + day
                                    },
                                    label = { Text(label) },
                                )
                            }
                        }
                    }
                }
            }

            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text("到点提醒", style = MaterialTheme.typography.bodyMedium)
                    Text(
                        text = "关闭后任务照常执行，但手机不会收到通知",
                        style = MaterialTheme.typography.bodySmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
                Switch(checked = notify, onCheckedChange = { notify = it })
            }

            localError?.let {
                Text(it, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
            }

            Button(
                enabled = canSave && !saving,
                onClick = {
                    val payload = buildPayload(title, prompt, repeat, time, minutesValue, weekdays, notify)
                    saving = true
                    localError = null
                    scope.launch {
                        try {
                            onSubmit(payload)
                            onDismiss()
                        } catch (error: Exception) {
                            localError = error.message ?: "创建失败"
                        } finally {
                            saving = false
                        }
                    }
                },
                modifier = Modifier
                    .fillMaxWidth()
                    .height(48.dp),
            ) {
                if (saving) {
                    CircularProgressIndicator(modifier = Modifier.size(18.dp), strokeWidth = 2.dp)
                } else {
                    Text("创建")
                }
            }
        }
    }
}

/** 把表单选择翻译成电脑端 schedule.create 的字段。 */
private fun buildPayload(
    title: String,
    prompt: String,
    repeat: RepeatKind,
    time: String,
    minutes: Int,
    weekdays: Set<Int>,
    notify: Boolean,
): JsonObject = buildJsonObject {
    put("title", title.trim())
    put("prompt", prompt.trim())
    // 目标统一为新会话：手机上不挑会话，避免引用一个不存在的 id。
    put("targetKind", "new")
    put("notify", notify)
    when (repeat) {
        RepeatKind.Once -> {
            put("kind", "after")
            put("afterSeconds", minutes * 60)
        }
        RepeatKind.Interval -> {
            put("kind", "every")
            put("everySeconds", minutes * 60)
        }
        RepeatKind.Daily -> {
            put("kind", "daily")
            put("time", time.trim())
        }
        RepeatKind.Weekly -> {
            put("kind", "weekly")
            put("time", time.trim())
            put("weekdays", buildJsonArray { weekdays.sorted().forEach { add(it) } })
        }
    }
}
