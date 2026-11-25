package com.sigma.plus.remote.service

import android.app.Service
import android.content.Context
import android.content.Intent
import android.os.IBinder
import androidx.core.content.ContextCompat
import com.sigma.plus.remote.SigmaRemoteApp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch

/**
 * 后台待命服务：保持一条到「当前电脑」的连接，定时任务到点就能弹提醒。
 *
 * 不强杀时由 START_STICKY 与闹钟共同维持；进程被系统清掉后，下一次闹钟会重新拉起它。
 */
class RemoteBackgroundService : Service() {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        NotificationHelper.createChannels(this)
        if (!enterForeground()) {
            // 后台被系统重启时不允许起前台服务：直接退出，交给闹钟的短连接补拉。
            stopSelf()
            return
        }
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val container = (application as SigmaRemoteApp).container
        if (!container.prefs.hasPairing) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (!enterForeground()) {
            stopSelf()
            return START_NOT_STICKY
        }
        // 进程可能是被闹钟拉起来的：这里确保连接与通知监听都在。
        container.client.start()
        container.notifications.start()
        scope.launch { container.notifications.pull() }
        ReminderAlarm.schedule(this)
        return START_STICKY
    }

    /**
     * Android 14+ 起，后台启动 dataSync 前台服务会抛 ForegroundServiceStartNotAllowedException。
     * 这里必须捕获：否则异常会直接终止进程，连带把提醒通道一起带走。
     */
    private fun enterForeground(): Boolean {
        return try {
            startForeground(
                NotificationHelper.NOTIFICATION_ID_SERVICE,
                NotificationHelper.buildServiceNotification(this),
            )
            true
        } catch (_: Exception) {
            false
        }
    }

    override fun onDestroy() {
        scope.cancel()
        super.onDestroy()
    }

    companion object {
        fun start(context: Context) {
            val intent = Intent(context, RemoteBackgroundService::class.java)
            try {
                ContextCompat.startForegroundService(context, intent)
            } catch (_: Exception) {
                // 后台启动前台服务受限时忽略；下次闹钟或回到前台会再试。
            }
        }

        fun stop(context: Context) {
            ReminderAlarm.cancel(context)
            context.stopService(Intent(context, RemoteBackgroundService::class.java))
        }
    }
}
