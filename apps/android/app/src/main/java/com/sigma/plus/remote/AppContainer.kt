package com.sigma.plus.remote

import android.content.Context
import com.sigma.plus.remote.data.Prefs
import com.sigma.plus.remote.data.RemoteClient
import com.sigma.plus.remote.data.RemoteRepository
import com.sigma.plus.remote.data.SharedInbox
import com.sigma.plus.remote.service.NotificationCenter
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class AppContainer(context: Context) {
    val appContext: Context = context.applicationContext
    val prefs = Prefs(appContext)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    val client = RemoteClient(prefs, scope)
    val repository = RemoteRepository(prefs, client, scope, appContext)
    /** 系统分享面板进来的文本/文件，由界面消费。 */
    val sharedInbox = SharedInbox()
    /** 定时任务提醒：连接建立时补拉、实时事件到达时弹通知。 */
    val notifications = NotificationCenter(appContext, client)

    /** 界面是否在前台：用于决定是否把提醒转成系统通知（目前始终提示）。 */
    @Volatile
    var isForeground: Boolean = false

    private val _themeMode = MutableStateFlow(prefs.themeMode)
    /** 外观模式：auto / light / dark，设置页改完立即生效。 */
    val themeMode: StateFlow<String> = _themeMode.asStateFlow()

    /** 启动动画只在进程第一次进入时播；旋转/重建不重复播放。 */
    var splashShown: Boolean = false

    fun setThemeMode(mode: String) {
        prefs.themeMode = mode
        _themeMode.value = mode
    }
}
