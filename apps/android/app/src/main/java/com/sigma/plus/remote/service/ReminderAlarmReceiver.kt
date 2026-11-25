package com.sigma.plus.remote.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.PowerManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

/**
 * 闹钟到点：短时间内直接拉一次提醒，不启动前台服务。
 *
 * Android 14+ / 15 不允许后台启动 dataSync 前台服务，硬起会崩掉整个进程；
 * 这里用 goAsync 让广播存活到拉取完成，配合 WakeLock 保证休眠时也能跑完。
 */
class ReminderAlarmReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
        val wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "sigma:reminder_alarm")
        wakeLock.acquire(60_000L)
        val appContext = context.applicationContext
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            try {
                ReminderPuller.pullOnce(appContext)
            } catch (_: Exception) {
                // 网络不可用、没配对等情况都留到下一次唤醒再试。
            } finally {
                wakeLock.release()
                pending.finish()
            }
        }
        // 先排好下一次唤醒，避免本次异常导致闹钟彻底断掉。
        ReminderAlarm.schedule(context)
    }
}
