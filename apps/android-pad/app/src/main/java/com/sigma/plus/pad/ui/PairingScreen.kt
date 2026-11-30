package com.sigma.plus.pad.ui

import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.QrCodeScanner
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilledTonalButton
import androidx.compose.material3.Icon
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
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.journeyapps.barcodescanner.ScanContract
import com.journeyapps.barcodescanner.ScanOptions
import com.sigma.plus.pad.R
import com.sigma.plus.pad.data.PairingLink
import com.sigma.plus.pad.data.parsePairingLink

@Composable
fun PairingScreen(
    pairing: Boolean,
    error: String?,
    onPair: (PairingLink) -> Unit,
    onBack: (() -> Unit)? = null,
) {
    var linkText by rememberSaveable { mutableStateOf("") }
    var manual by rememberSaveable { mutableStateOf(false) }
    var relay by rememberSaveable { mutableStateOf("") }
    var host by rememberSaveable { mutableStateOf("") }
    var code by rememberSaveable { mutableStateOf("") }
    var localError by remember { mutableStateOf<String?>(null) }
    val scroll = rememberScrollState()

    Surface(modifier = Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .widthIn(max = 560.dp)
                .statusBarsPadding()
                .verticalScroll(scroll)
                .padding(24.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (onBack != null) {
                TextButton(onClick = onBack, contentPadding = PaddingValues(0.dp)) {
                    Text("返回电脑列表")
                }
            }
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

            // 扫码是主路径：二维码里带着中转地址、hostId 与一次性配对码，不用手输。
            val scanner = rememberLauncherForActivityResult(ScanContract()) { result ->
                val contents = result.contents?.trim()
                if (!contents.isNullOrEmpty()) {
                    val parsed = parsePairingLink(contents)
                    if (parsed != null) {
                        linkText = contents
                        localError = null
                        onPair(parsed)
                    } else {
                        localError = "这不是 Sigma Plus 的配对二维码"
                    }
                }
            }

            FilledTonalButton(
                onClick = {
                    scanner.launch(
                        ScanOptions()
                            .setDesiredBarcodeFormats(ScanOptions.QR_CODE)
                            .setPrompt("对准电脑上的配对二维码")
                            .setBeepEnabled(false)
                            // 竖屏扫码：清单里已把 PortraitCaptureActivity 固定为 portrait，
                            // 这里再锁住方向，避免库把它改回跟随传感器。
                            .setOrientationLocked(true)
                            .setCaptureActivity(PortraitCaptureActivity::class.java)
                            .setBarcodeImageEnabled(false),
                    )
                },
                enabled = !pairing,
                modifier = Modifier
                    .fillMaxWidth()
                    .height(50.dp),
            ) {
                Icon(Icons.Outlined.QrCodeScanner, contentDescription = null, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(8.dp))
                Text("扫描电脑上的二维码")
            }

            OutlinedTextField(
                value = linkText,
                onValueChange = {
                    linkText = it
                    localError = null
                },
                label = { Text("或粘贴配对链接") },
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
                text = "电脑端：设置 → 远程访问 → 生成配对码 → 复制配对链接。每次添加一台电脑，已绑定的不会丢。",
                style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant,
            )
        }
        }
    }
}
