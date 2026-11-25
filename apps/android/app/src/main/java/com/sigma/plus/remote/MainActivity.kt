package com.sigma.plus.remote

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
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
import com.sigma.plus.remote.ui.AppRoot
import com.sigma.plus.remote.ui.SigmaTheme
import com.sigma.plus.remote.ui.SplashScreen

class MainActivity : ComponentActivity() {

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
        if (intent.action != Intent.ACTION_VIEW) return
        setIntent(intent)
        pairingLink.value = intent.dataString
    }

    private fun ensureNotificationPermission(paired: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        if (!paired) return
        val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
        if (!granted) requestNotifications.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
}
