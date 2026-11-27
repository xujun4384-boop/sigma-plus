package com.sigma.plus.remote

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.core.content.ContextCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.lifecycleScope
import com.sigma.plus.remote.data.SharedInbox
import com.sigma.plus.remote.data.cachedAttachment
import com.sigma.plus.remote.ui.AppRoot
import com.sigma.plus.remote.ui.SigmaTheme
import com.sigma.plus.remote.ui.SplashScreen
import java.io.File
import java.io.InputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {

    private companion object {
        /** 分享进来的文件上限：超过就不接，避免占满缓存。 */
        const val MAX_SHARED_FILE_BYTES = 100L * 1024 * 1024
    }

    /** Android 13+ 需要运行时授予通知权限，否则定时任务提醒弹不出来。 */
    private val requestNotifications = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    /** 深链接配对：启动与「App 已在运行」两种情况都要能拿到最新的链接。 */
    private val pairingLink = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        // 只有通过 VIEW 深链接进入时才当作配对请求；普通启动不重复解析旧 intent。
        pairingLink.value = intent?.takeIf { it.action == Intent.ACTION_VIEW }?.dataString
        val container = (application as SigmaRemoteApp).container
        ensureNotificationPermission(container.prefs.hasPairing)
        handleShareIntent(intent, container.sharedInbox)
        setContent {
            val themeMode by container.themeMode.collectAsStateWithLifecycle()
            var splashVisible by remember { mutableStateOf(!container.splashShown) }
            SigmaTheme(mode = themeMode) {
                Box(modifier = Modifier.fillMaxSize()) {
                    // 主界面在动画播放期间已经在后台完成连接与首屏加载。
                    AppRoot(initialLink = pairingLink.value)
                    AnimatedVisibility(
                        visible = splashVisible,
                        exit = fadeOut(tween(260)),
                    ) {
                        SplashScreen(
                            onFinished = {
                                container.splashShown = true
                                splashVisible = false
                            },
                        )
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        when (intent.action) {
            Intent.ACTION_VIEW -> pairingLink.value = intent.dataString
            else -> handleShareIntent(intent, (application as SigmaRemoteApp).container.sharedInbox)
        }
    }

    /**
     * 系统分享面板：文字/链接直接进暂存区，文件先复制到应用缓存再当附件发。
     * 文件必须当场读出——content URI 的读权限只在本次 intent 内有效。
     */
    private fun handleShareIntent(intent: Intent?, inbox: SharedInbox) {
        if (intent == null || intent.action != Intent.ACTION_SEND) return
        val text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        if (!text.isNullOrBlank()) {
            inbox.shareText(text)
            return
        }
        val uri = incomingFileUri(intent) ?: return
        copySharedFile(uri, inbox)
    }

    /** 兼容 EXTRA_STREAM 与 clipData 两种携带方式。 */
    private fun incomingFileUri(intent: Intent): Uri? {
        val stream: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra(Intent.EXTRA_STREAM)
        }
        return stream ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri
    }

    private fun copySharedFile(uri: Uri, inbox: SharedInbox) {
        lifecycleScope.launch {
            val attachment = withContext(Dispatchers.IO) {
                runCatching {
                    val name = queryDisplayName(uri)
                        ?: uri.lastPathSegment?.substringAfterLast('/').orEmpty().ifBlank { "分享的文件" }
                    val mime = contentResolver.getType(uri) ?: "application/octet-stream"
                    val dir = File(cacheDir, "shared").apply { mkdirs() }
                    // 缓存只服务一次发送，顺手清掉上一次留下的文件。
                    dir.listFiles()?.forEach { it.delete() }
                    val safeName = name.replace(Regex("[\\\\/:*?\"<>|]"), "_")
                    val target = File(dir, safeName)
                    contentResolver.openInputStream(uri)?.use { input ->
                        target.outputStream().use { output ->
                            if (!copyLimited(input, output)) {
                                target.delete()
                                return@runCatching null
                            }
                        }
                    } ?: return@runCatching null
                    cachedAttachment(target, name, mime)
                }.getOrNull()
            }
            if (attachment == null) {
                Toast.makeText(this@MainActivity, "无法读取分享的文件（可能过大或已被移除）", Toast.LENGTH_SHORT).show()
                return@launch
            }
            inbox.shareAttachment(attachment)
        }
    }

    /** 超过上限就停止复制，返回 false 让调用方清理半成品。 */
    private fun copyLimited(input: InputStream, output: java.io.OutputStream): Boolean {
        val buffer = ByteArray(64 * 1024)
        var total = 0L
        while (true) {
            val count = input.read(buffer)
            if (count < 0) return true
            total += count
            if (total > MAX_SHARED_FILE_BYTES) return false
            output.write(buffer, 0, count)
        }
    }

    private fun queryDisplayName(uri: Uri): String? = runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
            if (index >= 0 && cursor.moveToFirst()) cursor.getString(index) else null
        }
    }.getOrNull()

    private fun ensureNotificationPermission(paired: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (!paired) return
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        if (!granted) requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}
