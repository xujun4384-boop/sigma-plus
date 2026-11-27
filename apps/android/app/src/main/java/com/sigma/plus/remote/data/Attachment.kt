package com.sigma.plus.remote.data

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.util.UUID

/** 输入区待发送的附件：只记录来源 Uri，发送时才读字节。 */
enum class AttachmentKind { Image, File }

data class PendingAttachment(
    val id: String,
    val name: String,
    val mimeType: String,
    val kind: AttachmentKind,
    val uri: String,
    val sizeBytes: Long = 0L,
) {
    val isImage: Boolean get() = kind == AttachmentKind.Image

    val sizeLabel: String
        get() = when {
            sizeBytes >= 1024L * 1024 -> "%.1fMB".format(sizeBytes / 1024.0 / 1024.0)
            sizeBytes >= 1024 -> "${sizeBytes / 1024}KB"
            sizeBytes > 0 -> "${sizeBytes}B"
            else -> ""
        }
}

/** 随消息发送的图片：与电脑端 agent.run 的 images 入参同形。 */
data class RemoteImage(
    val mediaType: String,
    val data: String,
    val name: String?,
)

/** 模型只认这几种图片，其它格式一律走文件上传 + 路径引用。 */
val IMAGE_MIME_TYPES = setOf("image/png", "image/jpeg", "image/webp", "image/gif")

/**
 * 附件前缀与电脑端保持一致：模型看到这段就知道先用 read 读取文件，
 * 两端生成的会话记录因此可以用同一套逻辑回放。
 */
private const val ATTACHMENT_PREFIX = "以下文件已附加到本轮对话，请先用 read 工具读取："

fun buildAttachmentPrompt(paths: List<String>, text: String): String {
    if (paths.isEmpty()) return text
    return buildString {
        append(ATTACHMENT_PREFIX)
        paths.forEach { append('\n').append("- ").append(it) }
        append("\n\n").append(text)
    }
}

/** 从系统选择器返回的 Uri 读出展示名、大小与 MIME；拿不到的字段退回默认值。 */
fun describeAttachment(context: Context, uri: Uri): PendingAttachment? {
    val resolver = context.contentResolver
    var displayName = ""
    var size = 0L
    try {
        resolver.query(
            uri,
            arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
            null,
            null,
            null,
        )?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIndex = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (nameIndex >= 0 && !cursor.isNull(nameIndex)) {
                    displayName = cursor.getString(nameIndex).orEmpty()
                }
                val sizeIndex = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) {
                    size = cursor.getLong(sizeIndex)
                }
            }
        }
    } catch (_: Exception) {
        // 个别 provider 不支持查询；下面的兜底足够发消息。
    }
    val mime = resolver.getType(uri).orEmpty().lowercase()
    val fallback = uri.lastPathSegment?.substringAfterLast('/')?.ifBlank { null } ?: "file"
    val name = displayName.trim().ifBlank { fallback }
    return PendingAttachment(
        id = UUID.randomUUID().toString(),
        name = name,
        mimeType = mime,
        kind = if (mime in IMAGE_MIME_TYPES) AttachmentKind.Image else AttachmentKind.File,
        uri = uri.toString(),
        sizeBytes = size,
    )
}

/** 读取附件原始字节；失败时抛出带文件名的可读错误。 */
fun readAttachmentBytes(context: Context, attachment: PendingAttachment): ByteArray {
    val uri = Uri.parse(attachment.uri)
    return context.contentResolver.openInputStream(uri)?.use { it.readBytes() }
        ?: error("无法读取文件：${attachment.name}")
}

/**
 * 分享进来的文件没有持久读权限，先复制到应用缓存，再当作普通附件发送。
 * 这样即使系统回收了临时授权，发送阶段仍能读到内容。
 */
fun cachedAttachment(
    file: java.io.File,
    name: String,
    mimeType: String,
): PendingAttachment = PendingAttachment(
    id = UUID.randomUUID().toString(),
    name = name.ifBlank { file.name },
    mimeType = mimeType,
    kind = if (mimeType in IMAGE_MIME_TYPES) AttachmentKind.Image else AttachmentKind.File,
    uri = Uri.fromFile(file).toString(),
    sizeBytes = file.length(),
)
