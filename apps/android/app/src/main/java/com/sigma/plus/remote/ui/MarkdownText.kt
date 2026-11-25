package com.sigma.plus.remote.ui

import android.graphics.Color as AndroidColor
import android.text.method.LinkMovementMethod
import android.util.TypedValue
import android.view.ViewGroup
import android.widget.TextView
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.Markwon
import io.noties.markwon.core.CorePlugin
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.linkify.LinkifyPlugin

/**
 * 用 Markwon 渲染助手回复，和桌面端的 .md 样式保持同一套语义：
 * 标题、列表、表格、引用、行内代码和代码块都按 Markdown 解析。
 *
 * 只用于**已定型**的正文：Markwon 每次渲染都会整段重排，流式时逐 token 调用会持续闪，
 * 所以流式阶段由 StreamingText 用 Compose 文本渲染，落盘后再切到这里。
 */
@Composable
fun MarkdownText(
    markdown: String,
    modifier: Modifier = Modifier,
    textColor: Int = AndroidColor.rgb(26, 26, 26),
    textSizeSp: Float = 14f,
) {
    val context = LocalContext.current
    val markwon = remember(context) {
        Markwon.builder(context)
            .usePlugin(CorePlugin.create())
            .usePlugin(StrikethroughPlugin.create())
            .usePlugin(TablePlugin.create(context))
            .usePlugin(LinkifyPlugin.create())
            .build()
    }

    AndroidView(
        factory = { ctx ->
            TextView(ctx).apply {
                setTextColor(textColor)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, textSizeSp)
                setLineSpacing(0f, 1.45f)
                includeFontPadding = false
                setPadding(0, 0, 0, 0)
                movementMethod = LinkMovementMethod.getInstance()
                linksClickable = true
                layoutParams = ViewGroup.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                )
            }
        },
        update = { view ->
            if (view.tag != markdown) {
                markwon.setMarkdown(view, markdown)
                view.tag = markdown
            }
        },
        modifier = modifier,
    )
}
