package com.sigma.plus.remote

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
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
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.sigma.plus.remote.ui.AppRoot
import com.sigma.plus.remote.ui.SigmaTheme
import com.sigma.plus.remote.ui.SplashScreen

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val initialLink = intent?.dataString
        val container = (application as SigmaRemoteApp).container
        setContent {
            val themeMode by container.themeMode.collectAsStateWithLifecycle()
            var splashVisible by remember { mutableStateOf(!container.splashShown) }
            SigmaTheme(mode = themeMode) {
                Box(modifier = Modifier.fillMaxSize()) {
                    // 主界面在动画播放期间已经在后台完成连接与首屏加载。
                    AppRoot(initialLink = initialLink)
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
}
