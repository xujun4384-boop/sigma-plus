package com.sigma.plus.remote.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.sigma.plus.remote.R
import com.sigma.plus.remote.data.PairingLink
import com.sigma.plus.remote.data.parsePairingLink

@Composable
fun PairingScreen(
    pairing: Boolean,
    error: String?,
    onPair: (PairingLink) -> Unit,
) {
    var linkText by rememberSaveable { mutableStateOf("") }
    var manual by rememberSaveable { mutableStateOf(false) }
    var relay by rememberSaveable { mutableStateOf("") }
    var host by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var localError by remember { mutableStateOf<String?>(null) }
    val scroll = rememberScrollState()

    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Spacer(Modifier.height(36.dp))
            Image(
                painter = painterResource(R.drawable.sigma_logo),
                contentDescription = null,
                modifier = Modifier.size(64.dp),
            )
            Text(
                text = "Sigma Plus",
                style = MaterialTheme.typography.headlineLarge,
                fontWeight = FontWeight.Bold,
            )
            Text(
                text = "连接电脑上的 Sigma Plus",
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
            Spacer(Modifier.height(8.dp))

            OutlinedTextField(
                value = linkText,
                onValueChange = {
                    linkText = it
                    localError = null
                },
                label = { Text("配对链接") },
                placeholder = { Text("sigma-remote://pair?...") },
                minLines = 3,
                modifier = Modifier.fillMaxWidth(),
            )

            Button(
                onClick = {
                    val parsed = parsePairingLink(linkText)
                    if (parsed != null) onPair(parsed)
                    else localError = "请粘贴电脑端生成的完整配对链接"
                },
                enabled = !pairing,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp),
            ) {
                if (pairing) {
                    CircularProgressIndicator(modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
                } else {
                    Text("连接")
                }
            }

            TextButton(onClick = { manual = !manual }) {
                Text(if (manual) "收起手动填写" else "手动填写")
            }

            if (manual) {
                OutlinedTextField(
                    value = relay,
                    onValueChange = { relay = it },
                    label = { Text("中转地址") },
                    placeholder = { Text("wss://relay...") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = host,
                    onValueChange = { host = it },
                    label = { Text("Host ID") },
                    modifier = Modifier.fillMaxWidth(),
                )
                OutlinedTextField(
                    value = code,
                    onValueChange = { code = it },
                    label = { Text("配对码") },
                    modifier = Modifier.fillMaxWidth(),
                )
                Button(
                    onClick = {
                        if (relay.isBlank() || host.isBlank() || code.isBlank()) {
                            localError = "请填写完整的中转地址、Host ID 和配对码"
                        } else {
                            onPair(PairingLink(relay.trim(), host.trim(), code.trim()))
                        }
                    },
                    enabled = !pairing,
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text("使用配对码连接")
                }
            }

            val message = localError ?: error
            if (message != null) {
                Text(text = message, color = MaterialTheme.colorScheme.error)
            }

            Text(
                text = "电脑端：设置 → 远程访问 → 生成配对码 → 复制配对链接。首版先用手动粘贴，扫码下一步补上。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
    }
}
