package com.sigma.plus.remote.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.toArgb
import kotlin.math.PI
import kotlin.math.sin

/** 与 sigma_splash.html 完全一致的时长与配色。 */
private const val SPLASH_DURATION = 5f
private val SplashAccent = Color(0xFF4FC3F7)
private val SplashBackground = Color(0xFF1A1B1E)

/**
 * 启动动画：逐帧复刻电脑端的 SVG 组装动画（机壳铺开 → 窗口冲压 → 凹口 → 卷盘 → Σ 描边 → 回弹 → 字标）。
 * 动画播完后回调，由调用方淡出切到主界面。
 */
@Composable
fun SplashScreen(onFinished: () -> Unit) {
    val progress = remember { Animatable(0f) }
    LaunchedEffect(Unit) {
        progress.animateTo(
            targetValue = SPLASH_DURATION,
            animationSpec = tween((SPLASH_DURATION * 1000).toInt(), easing = LinearEasing),
        )
        onFinished()
    }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(SplashBackground),
        contentAlignment = Alignment.Center,
    ) {
        Canvas(
            modifier = Modifier
                .fillMaxWidth(0.66f)
                .aspectRatio(114f / 142f),
        ) {
            drawSplashFrame(progress.value)
        }
    }
}

private fun clamp01(value: Float): Float = value.coerceIn(0f, 1f)

private fun norm(time: Float, start: Float, duration: Float): Float =
    clamp01((time - start) / duration)

private fun easeOutCubic(x: Float): Float {
    val inv = 1f - x
    return 1f - inv * inv * inv
}

private fun easeInOutCubic(x: Float): Float =
    if (x < 0.5f) 4f * x * x * x else 1f - (-2f * x + 2f).let { it * it * it } / 2f

private fun easeOutBack(x: Float): Float {
    val c1 = 1.70158f
    val c3 = c1 + 1f
    val a = x - 1f
    return 1f + c3 * a * a * a + c1 * a * a
}

/** viewBox 是 "3 3 114 142"，这里把 SVG 坐标映射到画布像素。 */
private fun DrawScope.drawSplashFrame(rawTime: Float) {
    val time = rawTime.coerceIn(0f, SPLASH_DURATION)
    val scale = size.width / 114f
    fun sx(value: Float): Float = (value - 3f) * scale
    fun sy(value: Float): Float = (value - 3f) * scale

    val shellX = easeOutCubic(norm(time, 0f, 1.05f))
    val shellScaleX = 0.14f + 0.86f * shellX
    val shellScaleY = 0.55f + 0.45f * easeOutCubic(norm(time, 0f, 1.25f))
    val holeRaw = norm(time, 0.75f, 0.70f)
    val holeScaleX = 0.06f + 0.94f * easeOutCubic(holeRaw)
    val notchRaw = norm(time, 1.30f, 0.42f)
    val notchScale = if (notchRaw <= 0f) 0f else easeOutBack(notchRaw)
    val reelScale = easeOutBack(norm(time, 1.55f, 0.50f)).coerceIn(0f, 1f)
    val sigmaProgress = easeInOutCubic(norm(time, 1.85f, 1.00f))
    val bounce = 1f - 0.035f * sin(norm(time, 2.85f, 0.35f) * PI.toFloat())
    val wordIn = easeOutCubic(norm(time, 3.40f, 0.55f))
    val fade = 1f - norm(time, 4.62f, 0.34f)

    // ① 机壳横向铺开（带末尾回弹）
    if (shellX > 0f && fade > 0f) {
        withTransform({
            translate(sx(60f), sy(60f))
            scale(shellScaleX, shellScaleY * bounce, Offset.Zero)
            translate(-sx(60f), -sy(60f))
        }) {
            drawRoundRect(
                color = SplashAccent,
                topLeft = Offset(sx(7f), sy(28f)),
                size = Size(104f * scale, 64f * scale),
                cornerRadius = CornerRadius(8f * scale),
                alpha = fade,
            )
        }
    }

    // ② 窗口从中心冲压开
    if (holeRaw > 0f && fade > 0f) {
        withTransform({
            translate(sx(60f), sy(60f))
            scale(holeScaleX, 1f, Offset.Zero)
            translate(-sx(60f), -sy(60f))
        }) {
            drawRoundRect(
                color = SplashBackground,
                topLeft = Offset(sx(16f), sy(38f)),
                size = Size(88f * scale, 44f * scale),
                cornerRadius = CornerRadius(7f * scale),
                alpha = fade,
            )
        }
    }

    // ③ 底部带路凹口弹出
    if (notchScale > 0.001f && fade > 0f) {
        withTransform({
            translate(sx(60f), sy(88f))
            scale(notchScale, notchScale, Offset.Zero)
            translate(-sx(60f), -sy(88f))
        }) {
            val notch = Path().apply {
                moveTo(sx(52f), sy(85f))
                lineTo(sx(68f), sy(85f))
                lineTo(sx(68f), sy(92f))
                lineTo(sx(63.5f), sy(92f))
                lineTo(sx(62f), sy(88f))
                lineTo(sx(58f), sy(88f))
                lineTo(sx(56.5f), sy(92f))
                lineTo(sx(52f), sy(92f))
                close()
            }
            drawPath(notch, SplashBackground, alpha = notchScale * fade)
        }
    }

    // ④ 卷盘与瞳孔就位
    if (reelScale > 0.001f && fade > 0f) {
        withTransform({
            translate(sx(60f), sy(60f))
            scale(reelScale, reelScale, Offset.Zero)
            translate(-sx(60f), -sy(60f))
        }) {
            val strokeWidth = 4.5f * scale
            val alpha = reelScale * fade
            drawCircle(
                color = SplashAccent,
                radius = 8f * scale,
                center = Offset(sx(30f), sy(60f)),
                style = Stroke(strokeWidth),
                alpha = alpha,
            )
            drawCircle(
                color = SplashAccent,
                radius = 8f * scale,
                center = Offset(sx(90f), sy(60f)),
                style = Stroke(strokeWidth),
                alpha = alpha,
            )
            drawCircle(SplashAccent, 2.8f * scale, Offset(sx(30f), sy(60f)), alpha = alpha)
            drawCircle(SplashAccent, 2.8f * scale, Offset(sx(90f), sy(60f)), alpha = alpha)
        }
    }

    // ⑤ Σ 逐段描出
    if (sigmaProgress > 0f && fade > 0f) {
        val sigma = Path().apply {
            moveTo(sx(78f), sy(47f))
            lineTo(sx(42f), sy(47f))
            lineTo(sx(60f), sy(60f))
            lineTo(sx(42f), sy(73f))
            lineTo(sx(78f), sy(73f))
        }
        val measure = PathMeasure()
        measure.setPath(sigma, false)
        val drawn = Path()
        measure.getSegment(0f, measure.length * sigmaProgress, drawn, true)
        drawPath(
            path = drawn,
            color = SplashAccent,
            alpha = fade,
            style = Stroke(
                width = 6f * scale,
                cap = StrokeCap.Round,
                join = StrokeJoin.Round,
            ),
        )
    }

    // ⑥ 字标上浮淡入
    if (wordIn > 0f && fade > 0f) {
        drawIntoCanvas { canvas ->
            val paint = android.graphics.Paint().apply {
                isAntiAlias = true
                color = SplashAccent.toArgb()
                textAlign = android.graphics.Paint.Align.CENTER
                textSize = 13f * scale
                typeface = android.graphics.Typeface.create(
                    android.graphics.Typeface.SANS_SERIF,
                    android.graphics.Typeface.BOLD,
                )
                // SVG 的 letter-spacing 是 2.6px / 13px 字号 = 0.2em。
                letterSpacing = 0.2f
                alpha = ((wordIn * fade) * 255f).toInt().coerceIn(0, 255)
            }
            canvas.nativeCanvas.drawText(
                "SIGMA PLUS",
                sx(60f),
                sy(118f + (1f - wordIn) * 5f),
                paint,
            )
        }
    }
}
