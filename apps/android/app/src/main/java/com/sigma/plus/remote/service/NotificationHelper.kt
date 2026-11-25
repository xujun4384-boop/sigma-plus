package com.sigma.plus.remote.service

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.sigma.plus.remote.MainActivity
import com.sigma.plus.remote.R

/**
 * 通知渠道与通知内容。
 *
 * 两条渠道：常驻服务通知（最低重要性，尽量不打扰）与定时任务提醒（高重要性，能横幅+响铃）。
 */
object NotificationHelper {

    const val CHANNEL_SERVICE = "sigma_service"
    const val CHANNEL_REMINDER = "sigma_reminder"
    const val NOTIFICATION_ID_SERVICE = 1
    /** 提醒的通知 id 从 10000 起：和常驻服务通知（id=1）分开，否则会互相覆盖。 */
    private const val NOTIFICATION_ID_REMINDER_BASE = 10_000

    fun createChannels(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        // 渠道只在缺失时创建：删除渠道会连带清掉该渠道下的通知，
        // 服务每次重启都重建会把还没看的提醒一起抹掉。
        if (manager.getNotificationChannel(CHANNEL_SERVICE) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_SERVICE, "后台连接", NotificationManager.IMPORTANCE_MIN).apply {
                    description = "保持与电脑端的连接，用于接收定时任务提醒"
                    setShowBadge(false)
                },
            )
        }
        if (manager.getNotificationChannel(CHANNEL_REMINDER) == null) {
            manager.createNotificationChannel(
                NotificationChannel(CHANNEL_REMINDER, "定时任务提醒", NotificationManager.IMPORTANCE_HIGH).apply {
                    description = "定时任务到点时的提醒"
                    enableVibration(true)
                    lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                    setShowBadge(true)
                },
            )
        }
    }

    fun canNotify(context: Context): Boolean = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        ContextCompat.checkSelfPermission(context, android.Manifest.permission.POST_NOTIFICATIONS) ==
            PackageManager.PERMISSION_GRANTED
    } else {
        true
    }

    fun buildServiceNotification(context: Context): Notification {
        val pending = openApp(context, 0)
        return NotificationCompat.Builder(context, CHANNEL_SERVICE)
            .setSmallIcon(R.drawable.sigma_logo)
            .setContentTitle("Sigma Plus")
            .setContentText("保持与电脑端的连接")
            .setContentIntent(pending)
            .setOngoing(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .build()
    }

    /** 用 seq 作为通知 id：同一条提醒重复投递时只会覆盖，不会叠出多条。 */
    fun showReminder(context: Context, seq: Long, title: String, body: String) {
        if (!canNotify(context)) {
            android.util.Log.w("SigmaRemote", "通知权限未授予，提醒被跳过: $title")
            return
        }
        val notification = NotificationCompat.Builder(context, CHANNEL_REMINDER)
            .setSmallIcon(R.drawable.sigma_logo)
            .setContentTitle(title)
            .setContentText(body.take(200))
            .setStyle(NotificationCompat.BigTextStyle().bigText(body.take(500)))
            .setContentIntent(openApp(context, 1))
            .setAutoCancel(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_REMINDER)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .build()
        val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val id = NOTIFICATION_ID_REMINDER_BASE + (seq % 1000).toInt()
        manager.notify(id, notification)
        android.util.Log.d("SigmaRemote", "已弹出提醒 id=$id seq=$seq title=$title")
    }

    private fun openApp(context: Context, requestCode: Int): PendingIntent {
        val intent = Intent(context, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        return PendingIntent.getActivity(
            context,
            requestCode,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }
}
