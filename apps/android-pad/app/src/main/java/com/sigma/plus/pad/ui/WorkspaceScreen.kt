package com.sigma.plus.pad.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sigma.plus.pad.data.BrowseInfo
import com.sigma.plus.pad.data.ConnState
import com.sigma.plus.pad.data.FileEntry
import com.sigma.plus.pad.data.WorkspaceInfo
import kotlinx.coroutines.launch

private enum class PickerMode(val title: String) {
    Select("选择目标文件夹"),
    Extra("添加附加目录"),
}

private data class TreeRow(
    val key: String,
    val name: String,
    val depth: Int,
    val directory: Boolean,
    val expanded: Boolean,
)

/**
 * 工作区页：目标文件夹与附加目录都以电脑端为准，手机只做展示和转发选择。
 * 文件树只读，不提供右键菜单。
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WorkspaceScreen(
    workspace: WorkspaceInfo?,
    version: Int,
    connection: ConnState,
    loading: Boolean,
    recentWorkspacePaths: List<String>,
    onRefresh: () -> Unit,
    onSelectWorkspace: suspend (String) -> Unit,
    onAddExtra: suspend (String) -> Unit,
    onRemoveExtra: suspend (String) -> Unit,
    loadDir: suspend (String) -> List<FileEntry>,
    browse: suspend (String) -> BrowseInfo?,
) {
    val scope = rememberCoroutineScope()
    var children by remember(version) { mutableStateOf<Map<String, List<FileEntry>>>(emptyMap()) }
    var expanded by remember(version) { mutableStateOf<Set<String>>(emptySet()) }
    var picker by remember { mutableStateOf<PickerMode?>(null) }
    var recentPicker by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }

    val rootTokens = remember(workspace) {
        val info = workspace
        if (info == null) emptyList() else listOf("") + info.extras
    }

    // 工作区变化（本机或电脑端）后重新展开根目录并重读一层。
    LaunchedEffect(version, rootTokens) {
        expanded = rootTokens.toSet()
        children = emptyMap()
        if (rootTokens.isEmpty()) return@LaunchedEffect
        val loaded = mutableMapOf<String, List<FileEntry>>()
        for (token in rootTokens) {
            runCatching { loadDir(token) }.onSuccess { loaded[token] = it }
        }
        children = loaded
    }

    fun toggle(token: String) {
        if (expanded.contains(token)) {
            expanded = expanded - token
            return
        }
        expanded = expanded + token
        if (!children.containsKey(token)) {
            scope.launch {
                runCatching { loadDir(token) }.onSuccess { list ->
                    children = children + (token to list)
                }
            }
        }
    }

    fun perform(action: suspend () -> Unit) {
        if (busy) return
        busy = true
        notice = null
        scope.launch {
            runCatching { action() }
                .onFailure { notice = it.message ?: "操作失败" }
            busy = false
        }
    }

    val rows = remember(workspace, children, expanded) {
        val result = mutableListOf<TreeRow>()
        fun walk(token: String, depth: Int) {
            val entries = children[token] ?: return
            for (entry in entries) {
                val open = entry.isDirectory && expanded.contains(entry.path)
                result += TreeRow(entry.path, entry.name, depth, entry.isDirectory, open)
                if (open) walk(entry.path, depth + 1)
            }
        }
        workspace?.let { info ->
            result += TreeRow("", info.rootName, 0, true, expanded.contains(""))
            if (expanded.contains("")) walk("", 1)
            for (extra in info.extras) {
                result += TreeRow(extra, WorkspaceInfo.nameOf(extra), 0, true, expanded.contains(extra))
                if (expanded.contains(extra)) walk(extra, 1)
            }
        }
        result
    }

    Column(
        modifier = Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "工作区",
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "与电脑端同一份目标文件夹",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            if (loading || busy) {
                CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
            } else {
                IconButton(onClick = onRefresh) {
                    Icon(Icons.Outlined.Refresh, contentDescription = "刷新工作区")
                }
            }
        }

        when (connection) {
            is ConnState.Connected -> Unit
            else -> Text(
                text = "未连接电脑端，工作区不可用",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp),
            )
        }

        if (workspace == null) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("正在读取工作区…", color = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            return@Column
        }

        Card(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp, vertical = 6.dp),
            shape = RoundedCornerShape(16.dp),
            colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        ) {
            Column(modifier = Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(
                        Icons.Outlined.FolderOpen,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = workspace.rootName,
                        style = MaterialTheme.typography.titleMedium,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                }
                Spacer(Modifier.height(4.dp))
                Text(
                    text = workspace.root,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Button(
                        onClick = { recentPicker = true },
                        enabled = !busy,
                    ) {
                        Text("更换目标文件夹")
                    }
                    AssistChip(
                        onClick = { picker = PickerMode.Extra },
                        label = { Text("添加附加目录") },
                        leadingIcon = { Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(16.dp)) },
                    )
                }
            }
        }

        if (workspace.extras.isNotEmpty()) {
            Text(
                text = "附加目录",
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.padding(start = 24.dp, top = 10.dp, bottom = 2.dp),
            )
            for (extra in workspace.extras) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 20.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        Icons.Outlined.Folder,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = extra,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    IconButton(
                        onClick = { perform { onRemoveExtra(extra) } },
                        modifier = Modifier.size(32.dp),
                    ) {
                        Icon(
                            Icons.Outlined.Delete,
                            contentDescription = "移除附加目录",
                            modifier = Modifier.size(16.dp),
                            tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        )
                    }
                }
            }
        }

        notice?.let { message ->
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                modifier = Modifier.padding(horizontal = 20.dp, vertical = 6.dp),
            )
        }

        Text(
            text = "文件",
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(start = 24.dp, top = 12.dp, bottom = 2.dp),
        )
        LazyColumn(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth(),
            contentPadding = PaddingValues(start = 12.dp, end = 12.dp, bottom = 16.dp),
        ) {
            items(rows, key = { it.key }) { row ->
                TreeRowView(
                    row = row,
                    onToggle = { if (row.directory) toggle(row.key) },
                )
            }
        }
    }

    picker?.let { mode ->
        DirectoryPickerSheet(
            mode = mode,
            initialPath = workspace?.root.orEmpty(),
            browse = browse,
            onDismiss = { picker = null },
            onConfirm = { path ->
                picker = null
                perform {
                    if (mode == PickerMode.Select) onSelectWorkspace(path) else onAddExtra(path)
                }
            },
        )
    }

    if (recentPicker) {
        RecentWorkspaceSheet(
            paths = recentWorkspacePaths,
            currentRoot = workspace?.root.orEmpty(),
            onDismiss = { recentPicker = false },
            onPick = { path ->
                recentPicker = false
                perform { onSelectWorkspace(path) }
            },
            onBrowse = {
                recentPicker = false
                picker = PickerMode.Select
            },
        )
    }
}

/** 更换目标文件夹的快捷入口：先列出最近选过的文件夹，不在其中再进入完整目录浏览。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun RecentWorkspaceSheet(
    paths: List<String>,
    currentRoot: String,
    onDismiss: () -> Unit,
    onPick: (String) -> Unit,
    onBrowse: () -> Unit,
) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp),
        ) {
            Text("更换目标文件夹", style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(4.dp))
            Text(
                text = if (paths.isEmpty()) "还没有最近使用的文件夹，可手动浏览选择" else "最近使用过的文件夹",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            if (paths.isNotEmpty()) {
                LazyColumn(modifier = Modifier.fillMaxWidth().heightIn(max = 320.dp)) {
                    items(paths, key = { it }) { path ->
                        val current = path == currentRoot
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { onPick(path) }
                                .padding(vertical = 10.dp, horizontal = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                Icons.Outlined.Folder,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = WorkspaceInfo.nameOf(path),
                                    style = MaterialTheme.typography.bodyMedium,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = if (current) "当前 · $path" else path,
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(onClick = onBrowse)
                    .padding(vertical = 12.dp, horizontal = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(
                    Icons.Outlined.FolderOpen,
                    contentDescription = null,
                    tint = MaterialTheme.colorScheme.primary,
                    modifier = Modifier.size(16.dp),
                )
                Spacer(Modifier.width(8.dp))
                Text("浏览其他文件夹…", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.primary)
            }
            Spacer(Modifier.height(16.dp))
        }
    }
}

@Composable
private fun TreeRowView(row: TreeRow, onToggle: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .clickable(enabled = row.directory, onClick = onToggle)
            .padding(start = (8 + row.depth * 16).dp, top = 7.dp, bottom = 7.dp, end = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (row.directory) {
            Icon(
                if (row.expanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(14.dp),
            )
            Spacer(Modifier.width(4.dp))
            Icon(
                Icons.Outlined.Folder,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.primary,
                modifier = Modifier.size(16.dp),
            )
        } else {
            Spacer(Modifier.width(18.dp))
            Icon(
                Icons.Outlined.Description,
                contentDescription = null,
                tint = MaterialTheme.colorScheme.onSurfaceVariant,
                modifier = Modifier.size(15.dp),
            )
        }
        Spacer(Modifier.width(7.dp))
        Text(
            text = row.name,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = if (row.depth == 0) FontWeight.Medium else FontWeight.Normal,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** 电脑端目录选择器：逐级浏览，选中当前目录作为目标文件夹或附加目录。 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DirectoryPickerSheet(
    mode: PickerMode,
    initialPath: String,
    browse: suspend (String) -> BrowseInfo?,
    onDismiss: () -> Unit,
    onConfirm: (String) -> Unit,
) {
    val scope = rememberCoroutineScope()
    var info by remember { mutableStateOf<BrowseInfo?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var loading by remember { mutableStateOf(false) }

    fun load(path: String) {
        if (loading) return
        loading = true
        error = null
        scope.launch {
            runCatching { browse(path) }
                .onSuccess { if (it != null) info = it else error = "无法读取该目录" }
                .onFailure { error = it.message ?: "读取目录失败" }
            loading = false
        }
    }

    LaunchedEffect(Unit) { load(initialPath) }

    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 20.dp),
        ) {
            Text(mode.title, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.SemiBold)
            Spacer(Modifier.height(4.dp))
            Text(
                text = info?.path ?: initialPath,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .horizontalScroll(rememberScrollState())
                    .padding(vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                info?.roots?.forEach { root ->
                    AssistChip(onClick = { load(root) }, label = { Text(root) })
                }
            }
            info?.parent?.let { parent ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { load(parent) }
                        .padding(vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        Icons.Outlined.Folder,
                        contentDescription = null,
                        tint = MaterialTheme.colorScheme.onSurfaceVariant,
                        modifier = Modifier.size(16.dp),
                    )
                    Spacer(Modifier.width(8.dp))
                    Text("上级目录", style = MaterialTheme.typography.bodyMedium)
                }
            }
            if (loading) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(120.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(modifier = Modifier.size(24.dp), strokeWidth = 2.dp)
                }
            } else {
                LazyColumn(modifier = Modifier.heightIn(max = 320.dp)) {
                    items(info?.dirs.orEmpty(), key = { it.path }) { dir ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(8.dp))
                                .clickable { load(dir.path) }
                                .padding(vertical = 10.dp, horizontal = 4.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                Icons.Outlined.Folder,
                                contentDescription = null,
                                tint = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.size(16.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = dir.name,
                                style = MaterialTheme.typography.bodyMedium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
            }
            error?.let {
                Text(
                    text = it,
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                    modifier = Modifier.padding(top = 6.dp),
                )
            }
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 12.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                TextButton(onClick = onDismiss, modifier = Modifier.weight(1f)) { Text("取消") }
                Button(
                    onClick = { info?.path?.let(onConfirm) },
                    enabled = info != null && !loading,
                    modifier = Modifier.weight(1f),
                ) {
                    Text("选择此目录")
                }
            }
            Spacer(Modifier.height(12.dp))
        }
    }
}
