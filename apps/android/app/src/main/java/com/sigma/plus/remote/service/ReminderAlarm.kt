package com.sigma.plus.remote.service

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.SystemClock

/** 30 秒一次的精确唤醒；Doze 下系统会自动降级到约 9 分钟一次。 */
private const val ALARM_REQUEST_CODE = 2001
private const val ALARM_INTERVAL_MS = 30_000L
/** 拿不到精确闹钟权限时的退避间隔。 */
private const val INEXACT_DELAY_MS = 5 * 60_000L

/** 周期性唤醒：拉起前台服务补拉提醒。 */
object ReminderAlarm {

    fun schedule(context: Context) {
        val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        val pending = pendingIntent(context)
        val triggerAt = SystemClock.elapsedRealtime() + ALARM_INTERVAL_MS
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                manager.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pending)
            } else {
                @Suppress("DEPRECATION")
                manager.setExact(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt, pending)
            }
        } catch (_: SecurityException) {
            // Android 12+ 未授予「闹钟和提醒」权限：退回非精确闹钟，仍然能补拉提醒。
            manager.set(AlarmManager.ELAPSED_REALTIME_WAKEUP, triggerAt + INEXACT_DELAY_MS, pending)
        }
    }

    fun cancel(context: Context) {
        val manager = context.getSystemService(Context.ALARM_SERVICE) as AlarmManager
        manager.cancel(pendingIntent(context))
    }

    private fun pendingIntent(context: Context): PendingIntent {
        val intent = Intent(context, ReminderAlarmReceiver::class.java)
        return PendingIntent.getBroadcast(
            context,
            ALARM_REQUEST_CODE,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
