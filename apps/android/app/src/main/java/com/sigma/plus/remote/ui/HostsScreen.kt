package com.sigma.plus.remote.ui

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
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
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.DeleteOutline
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.sigma.plus.remote.data.ConnState
import com.sigma.plus.remote.data.PairedHost
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter

/**
 * 已绑定电脑列表：一台手机可以同时绑多台，点一下就切过去。
 * 会话、工作区、事件水位都跟着当前电脑走，所以切换是「换电脑」而不是「换账号」。
 */
@Composable
fun HostsScreen(
    hosts: List<PairedHost>,
    activeHostId: String?,
    connection: ConnState,
    onSwitch: (String) -> Unit,
    onRemove: (String) -> Unit,
    onAdd: () -> Unit,
) {
    var pendingRemove by remember { mutableStateOf<PairedHost?>(null) }

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 20.dp)) {
        Spacer(Modifier.height(20.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text("我的电脑", style = MaterialTheme.typography.headlineSmall, fontWeight = FontWeight.SemiBold)
                Text(
                    text = if (hosts.isEmpty()) "还没有绑定电脑" else "共 ${hosts.size} 台，点按切换",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            FilledTonalButton(onClick = onAdd) {
                Icon(Icons.Outlined.Add, contentDescription = null, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("添加")
            }
        }

        Spacer(Modifier.height(16.dp))

        if (hosts.isEmpty()) {
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text(
                    text = "在电脑端打开 设置 → 远程访问，生成配对码后添加",
                    style = MaterialTheme.typography.bodyMedium,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(hosts, key = { it.hostId }) { host ->
                    val active = host.hostId == activeHostId
                    Card(
                        modifier = Modifier.fillMaxWidth().clickable(enabled = !active) { onSwitch(host.hostId) },
                        colors = CardDefaults.cardColors(
                            containerColor = if (active) {
                                MaterialTheme.colorScheme.secondaryContainer
                            } else {
                                MaterialTheme.colorScheme.surfaceVariant
                            },
                        ),
                    ) {
                        Row(
                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Outlined.Computer, contentDescription = null)
                            Spacer(Modifier.width(12.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = host.displayName,
                                    style = MaterialTheme.typography.titleMedium,
                                    fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal,
                                )
                                Text(
                                    text = hostStatusText(host, active, connection),
                                    style = MaterialTheme.typography.bodySmall,
                                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            if (active) {
                                Text(
                                    text = "当前",
                                    style = MaterialTheme.typography.labelSmall,
                                    color = MaterialTheme.colorScheme.primary,
                                )
                                Spacer(Modifier.width(8.dp))
                            }
                            IconButton(onClick = { pendingRemove = host }) {
                                Icon(
                                    Icons.Outlined.DeleteOutline,
                                    contentDescription = "解除绑定",
                                    tint = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    pendingRemove?.let { host ->
        AlertDialog(
            onDismissRequest = { pendingRemove = null },
            title = { Text("解除绑定") },
            text = { Text("解除后这台手机将断开「${host.displayName}」，会话与工作区仍保留在电脑上。") },
            confirmButton = {
                TextButton(
                    onClick = {
                        pendingRemove = null
                        onRemove(host.hostId)
                    },
                ) { Text("解除") }
            },
            dismissButton = {
                TextButton(onClick = { pendingRemove = null }) { Text("取消") }
            },
        )
    }
}

private fun hostStatusText(host: PairedHost, active: Boolean, connection: ConnState): String {
    if (active) return connectionText(connection)
    val at = host.lastConnectedAt ?: return "未连接过"
    val formatter = DateTimeFormatter.ofPattern("MM-dd HH:mm")
    val label = Instant.ofEpochMilli(at).atZone(ZoneId.systemDefault()).format(formatter)
    return "上次连接 $label"
}

private fun connectionText(connection: ConnState): String = when (connection) {
    is ConnState.Connected -> "已连接 ${connection.hostName}"
    is ConnState.Connecting -> "连接中"
    is ConnState.Reconnecting -> "重连中"
    is ConnState.Failed -> "连接失败"
    ConnState.Disconnected -> "未连接"
}
