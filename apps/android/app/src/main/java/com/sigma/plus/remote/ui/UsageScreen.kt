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
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.sigma.plus.remote.data.ConnState
import com.sigma.plus.remote.data.UsageMeter
import com.sigma.plus.remote.data.UsageResult
import com.sigma.plus.remote.data.UsageSnapshot

/** 用量页：展示各厂商余额 / 配额，数据来自电脑端 provider-usage 插件。 */
@Composable
fun UsageScreen(
    usage: UsageSnapshot?,
    loading: Boolean,
    connection: ConnState,
    onRefresh: () -> Unit,
) {
    LaunchedEffect(Unit) { onRefresh() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 24.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "用量",
                    style = MaterialTheme.typography.headlineSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    text = "各厂商余额与配额",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            }
            IconButton(onClick = onRefresh, enabled = !loading) {
                if (loading) {
                    CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                } else {
                    Icon(Icons.Outlined.Refresh, contentDescription = "刷新")
                }
            }
        }

        Spacer(modifier = Modifier.height(12.dp))

        when {
            usage == null || usage.items.isEmpty() -> {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(
                        text = if (connection is ConnState.Connected) "暂无用量数据" else "未连接",
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                }
            }
            else -> {
                LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    items(usage.items, key = { it.id }) { item ->
                        UsageCard(item = item)
                    }
                }
            }
        }
    }
}

@Composable
private fun UsageCard(item: UsageResult) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(12.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceVariant),
    ) {
        Column(modifier = Modifier.padding(12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(
                    text = item.label,
                    style = MaterialTheme.typography.titleMedium,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f),
                )
                if (item.missingKey) {
                    Text(
                        text = "未配置密钥",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.onSurfaceVariant,
                    )
                } else if (!item.ok) {
                    Text(
                        text = "查询失败",
                        style = MaterialTheme.typography.labelSmall,
                        color = MaterialTheme.colorScheme.error,
                    )
                }
            }

            Spacer(modifier = Modifier.height(8.dp))

            if (!item.ok && !item.missingKey) {
                Text(
                    text = item.error ?: "未知错误",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.error,
                )
            } else if (item.meters.isEmpty()) {
                Text(
                    text = "暂无指标",
                    style = MaterialTheme.typography.bodySmall,
                    color = MaterialTheme.colorScheme.onSurfaceVariant,
                )
            } else {
                item.meters.forEach { meter ->
                    UsageMeterRow(meter = meter)
                }
            }
        }
    }
}

@Composable
private fun UsageMeterRow(meter: UsageMeter) {
    Column(modifier = Modifier.padding(vertical = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                text = meter.label,
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Text(
                text = formatMeterValue(meter),
                style = MaterialTheme.typography.bodyMedium,
                fontWeight = FontWeight.Medium,
            )
        }

        if (meter.kind == "quota" && meter.used != null && meter.limit != null && meter.limit > 0) {
            Spacer(modifier = Modifier.height(4.dp))
            val progress = (meter.used / meter.limit).coerceIn(0.0, 1.0).toFloat()
            LinearProgressIndicator(
                progress = { progress },
                modifier = Modifier.fillMaxWidth(),
                color = when {
                    progress >= 0.9f -> MaterialTheme.colorScheme.error
                    progress >= 0.7f -> MaterialTheme.colorScheme.tertiary
                    else -> MaterialTheme.colorScheme.primary
                },
            )
        }

        if (meter.resetAt != null) {
            Spacer(modifier = Modifier.height(2.dp))
            Text(
                text = formatResetIn(meter.resetAt),
                style = MaterialTheme.typography.labelSmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}

private fun formatMeterValue(meter: UsageMeter): String {
    if (meter.kind == "amount" && meter.amount != null) {
        val text = if (meter.amount >= 100) meter.amount.toInt().toString() else "%.2f".format(meter.amount)
        return if (meter.currency?.uppercase() == "CNY") "¥$text" else "${meter.currency ?: ""} $text"
    }
    if (meter.kind == "quota" && meter.used != null && meter.limit != null) {
        val percent = if (meter.limit > 0) (meter.used / meter.limit * 100).toInt() else 0
        return "$percent%"
    }
    return "--"
}

private fun formatResetIn(resetAt: String): String {
    val diff = try {
        java.time.Instant.parse(resetAt).toEpochMilli() - System.currentTimeMillis()
    } catch (_: Exception) {
        return ""
    }
    if (diff <= 0) return "即将重置"
    val days = diff / 86400000
    val hours = (diff % 86400000) / 3600000
    val minutes = (diff % 3600000) / 60000
    return when {
        days > 0 -> "${days}天后重置"
        hours > 0 -> "${hours}小时后重置"
        minutes > 0 -> "${minutes}分钟后重置"
        else -> "即将重置"
    }
}
