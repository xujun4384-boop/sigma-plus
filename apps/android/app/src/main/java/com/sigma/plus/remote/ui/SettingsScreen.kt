package com.sigma.plus.remote.ui

import androidx.compose.foundation.layout.Arrangement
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sigma.plus.remote.data.ConnState
import com.sigma.plus.remote.data.McpServerInfo
import com.sigma.plus.remote.data.SettingsSnapshot
import com.sigma.plus.remote.data.SkillInfo
import com.sigma.plus.remote.data.ToolInfo

private val themeOptions = listOf(
    "auto" to "自动",
    "light" to "浅色",
    "dark" to "深色",
)

/**
 * 设置页：外观（三档，与电脑端一致）+ 电脑端能力的只读展示。
 * 技能 / MCP / 内核工具都不在这里修改，只反映电脑端当前状态。
 */
@Composable
fun SettingsScreen(
    themeMode: String,
    onThemeMode: (String) -> Unit,
    settings: SettingsSnapshot?,
    loading: Boolean,
    connection: ConnState,
    onRefresh: () -> Unit,
) {
    LaunchedEffect(Unit) { onRefresh() }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 24.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        item(key = "head") {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "设置",
                        style = MaterialTheme.typography.headlineSmall,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        text = "外观与电脑端能力",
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
            }
        }

        item(key = "theme") {
            SectionCard(title = "外观") {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    themeOptions.forEach { (value, label) ->
                        FilterChip(
                            selected = themeMode == value,
                            onClick = { onThemeMode(value) },
                            label = { Text(label) },
                        )
                    }
                }
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "自动：跟随系统深浅色；与电脑端一样共三档。",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        }

        if (connection !is ConnState.Connected) {
            item(key = "offline") {
                Text(
                    text = "未连接电脑端，以下内容不可用",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            }
        }

        val snapshot = settings
        item(key = "skills-title") {
            SectionTitle("技能", snapshot?.skills?.size)
        }
        if (snapshot == null) {
            item(key = "skills-loading") { EmptyHint("正在读取…") }
        } else if (snapshot.skills.isEmpty()) {
            item(key = "skills-empty") { EmptyHint("电脑端没有发现技能") }
        } else {
            items(snapshot.skills, key = { "skill:${it.name}" }) { skill ->
                SkillRow(skill)
            }
        }

        item(key = "mcp-title") { SectionTitle("MCP 服务", snapshot?.mcp?.size) }
        if (snapshot == null) {
            item(key = "mcp-loading") { EmptyHint("正在读取…") }
        } else if (snapshot.mcp.isEmpty()) {
            item(key = "mcp-empty") { EmptyHint("电脑端没有配置 MCP 服务") }
        } else {
            items(snapshot.mcp, key = { "mcp:${it.id}" }) { server ->
                McpRow(server)
            }
        }

        item(key = "tools-title") { SectionTitle("内核工具", snapshot?.tools?.size) }
        if (snapshot == null) {
            item(key = "tools-loading") { EmptyHint("正在读取…") }
        } else if (snapshot.tools.isEmpty()) {
            item(key = "tools-empty") { EmptyHint("电脑端没有注册工具") }
        } else {
            items(snapshot.tools, key = { "tool:${it.name}" }) { tool ->
                ToolRow(tool)
            }
        }
    }
}

@Composable
private fun SectionTitle(title: String, count: Int?) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(top = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            text = title,
            style = MaterialTheme.typography.labelLarge,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (count != null) {
            Spacer(Modifier.width(6.dp))
            Text(
                text = "$count",
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

@Composable
private fun EmptyHint(text: String) {
    Text(
        text = text,
        style = MaterialTheme.typography.bodySmall,
        color = MaterialTheme.colorScheme.onSurfaceVariant,
        modifier = Modifier.padding(start = 4.dp, bottom = 4.dp),
    )
}

@Composable
private fun SectionCard(title: String, content: @Composable () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
    ) {
        Column(modifier = Modifier.padding(16.dp)) {
            Text(
                text = title,
                style = MaterialTheme.typography.labelLarge,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))
            content()
        }
    }
}

@Composable
private fun SkillRow(skill: SkillInfo) {
    SectionCard(title = skill.name) {
        Text(
            text = skill.description,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        Spacer(Modifier.height(4.dp))
        Text(
            text = if (skill.enabled) "已启用" else "已停用",
            style = MaterialTheme.typography.labelSmall,
            color = if (skill.enabled) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.error,
        )
    }
}

@Composable
private fun McpRow(server: McpServerInfo) {
    SectionCard(title = server.id) {
        val detail = buildString {
            append(server.transport)
            if (server.tools.isNotEmpty()) append(" · ${server.tools.size} 个工具")
        }
        Text(
            text = detail,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
        )
        if (server.error != null) {
            Spacer(Modifier.height(4.dp))
            Text(
                text = server.error,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.error,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        } else if (server.tools.isNotEmpty()) {
            Spacer(Modifier.height(4.dp))
            Text(
                text = server.tools.joinToString("、"),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun ToolRow(tool: ToolInfo) {
    SectionCard(title = tool.name) {
        Text(
            text = tool.description,
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            maxLines = 4,
            overflow = TextOverflow.Ellipsis,
        )
    }
}
