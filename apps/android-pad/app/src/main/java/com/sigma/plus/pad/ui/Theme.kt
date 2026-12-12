package com.sigma.plus.pad.ui

import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.graphics.Color

/**
 * 和桌面端的两套主题变量对齐：
 * light: --bg #ffffff, --surface #f7f7f8, --surface-muted #eeeeee,
 *        --text #1a1a1a, --text-muted #6b7280, --border #d0d0d0, --brand #0288d1
 * dark:  --bg #1a1b1e, --surface #202124, --surface-muted #282a2d,
 *        --text #e8eaed, --text-muted #9aa0a6, --border #3a3d42, --brand #4fc3f7
 */
private val SigmaLightColors = lightColorScheme(
    primary = Color(0xFF0288D1),
    onPrimary = Color.White,
    background = Color(0xFFFFFFFF),
    onBackground = Color(0xFF1A1A1A),
    surface = Color(0xFFF7F7F8),
    onSurface = Color(0xFF1A1A1A),
    surfaceVariant = Color(0xFFEEEEEE),
    onSurfaceVariant = Color(0xFF6B7280),
    outline = Color(0xFFD0D0D0),
    error = Color(0xFFE8463A),
    onError = Color.White,
    errorContainer = Color(0x1FE8463A),
    onErrorContainer = Color(0xFFE8463A),
)

private val SigmaDarkColors = darkColorScheme(
    primary = Color(0xFF4FC3F7),
    onPrimary = Color(0xFF0B1A22),
    background = Color(0xFF1A1B1E),
    onBackground = Color(0xFFE8EAED),
    surface = Color(0xFF202124),
    onSurface = Color(0xFFE8EAED),
    surfaceVariant = Color(0xFF282A2D),
    onSurfaceVariant = Color(0xFF9AA0A6),
    outline = Color(0xFF3A3D42),
    error = Color(0xFFEF6A5E),
    onError = Color.White,
    errorContainer = Color(0x33EF6A5E),
    onErrorContainer = Color(0xFFEF6A5E),
)

/** mode：auto 按时间（19:00–08:00 深色，其余浅色），与电脑端同一个规则；light / dark 固定。 */
@Composable
fun SigmaTheme(mode: String = "auto", content: @Composable () -> Unit) {
    val dark = when (mode) {
        "dark" -> true
        "light" -> false
        else -> isNightTime()
    }
    val colors = if (dark) SigmaDarkColors else SigmaLightColors
    MaterialTheme(
        colorScheme = colors,
        typography = Typography(),
    ) {
        // 没有被 Surface / Scaffold 包裹的普通页面（宽屏下的工作区、文件树、用量等）也要拿到
        // 正确的前景色：默认的 LocalContentColor 是黑色，深色主题下这些字会看不见。
        CompositionLocalProvider(LocalContentColor provides colors.onBackground, content = content)
    }
}

/** 自动模式按时段判断，不依赖各家 ROM 的夜间模式开关。 */
private fun isNightTime(): Boolean {
    val hour = java.time.LocalTime.now().hour
    return hour >= 19 || hour < 8
}
