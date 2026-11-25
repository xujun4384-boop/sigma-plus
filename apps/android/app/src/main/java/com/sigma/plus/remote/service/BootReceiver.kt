package com.sigma.plus.remote.service

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/** 开机后恢复后台连接与闹钟。 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED) return
        RemoteBackgroundService.start(context)
        ReminderAlarm.schedule(context)
    }
}
