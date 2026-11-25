package com.sigma.plus.remote.data

import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlinx.serialization.json.JsonObject

/** 定时任务在手机上的展示形态：时间描述在这里转成中文，界面不再解析 cron。 */
data class ScheduleTask(
    val id: String,
    val title: String,
    val prompt: String,
    val timingText: String,
    val status: String,
    val nextRun: String?,
    val notify: Boolean,
    val lastStatus: String?,
    val lastError: String?,
) {
    val active: Boolean get() = status == "active"

    /** 下次执行时间的可读文案；没有下一次时给出结束/暂停的解释。 */
    val nextRunText: String
        get() {
            if (status == "paused") return "已暂停"
            if (status == "ended") return "已结束"
            val at = parseIso(nextRun) ?: return "未安排"
            return "下次 " + at.atZone(ZoneId.systemDefault())
                .format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))
        }
}

private fun parseIso(raw: String?): Instant? {
    if (raw.isNullOrBlank()) return null
    return runCatching { OffsetDateTime.parse(raw).toInstant() }.getOrNull()
}

private val WEEKDAY_LABELS = listOf("一", "二", "三", "四", "五", "六", "日")

/**
 * 把电脑端的时间规则转成中文描述。
 * 电脑端不返回现成文案，但结构是稳定的（kind + 少量字段），所以在这里统一翻译。
 */
fun scheduleTimingText(timing: JsonObject?): String {
    if (timing == null) return "未知时间"
    return when (val kind = timing.str("kind")) {
        "at" -> "一次 · " + formatIso(timing.str("at"))
        "every" -> {
            val seconds = timing.int("everySeconds") ?: 0
            when {
                seconds % 3600 == 0 -> "每 ${seconds / 3600} 小时"
                seconds % 60 == 0 -> "每 ${seconds / 60} 分钟"
                else -> "每 $seconds 秒"
            }
        }
        "daily" -> "每天 " + shortTime(timing.str("time"))
        "weekly" -> {
            val days = timing.arr("weekdays")
                ?.mapNotNull { (it as? kotlinx.serialization.json.JsonPrimitive)?.content }
                ?.mapNotNull { it.toIntOrNull() }
                .orEmpty()
            val labels = days.sorted().mapNotNull { WEEKDAY_LABELS.getOrNull(it - 1) }.joinToString("、")
            "每周$labels " + shortTime(timing.str("time"))
        }
        "cron" -> "Cron " + (timing.str("expression") ?: "")
        else -> kind ?: "未知时间"
    }
}

private fun shortTime(raw: String?): String {
    if (raw.isNullOrBlank()) return "--:--"
    // 电脑端存的是 HH:mm:ss，手机上只显示到分钟。
    return raw.split(":").take(2).joinToString(":")
}

private fun formatIso(raw: String?): String {
    val at = parseIso(raw) ?: return "--"
    return at.atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("MM-dd HH:mm"))
}

fun parseScheduleTask(obj: JsonObject): ScheduleTask {
    return ScheduleTask(
        id = obj.str("id").orEmpty(),
        title = obj.str("title").orEmpty().ifBlank { "未命名任务" },
        prompt = obj.str("prompt").orEmpty(),
        timingText = scheduleTimingText(obj.obj("timing")),
        status = obj.str("status") ?: "active",
        nextRun = obj.str("nextRun"),
        // 老任务可能没有 notify 字段，缺省视为开启提醒。
        notify = obj.bool("notify") != false,
        lastStatus = obj.obj("lastRun")?.let { if (it.bool("ok") == true) "success" else "failed" },
        lastError = obj.obj("lastRun")?.str("error"),
    )
}
