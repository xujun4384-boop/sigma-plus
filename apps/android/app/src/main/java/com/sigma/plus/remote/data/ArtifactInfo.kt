package com.sigma.plus.remote.data

import kotlinx.serialization.json.JsonObject

/** 电脑端交付的产物；path 只作为不透明字符串回传给 artifacts.read。 */
data class ArtifactInfo(
    val id: String,
    val name: String,
    val path: String,
    val size: Long,
    val kind: String,
    val title: String?,
) {
    val label: String get() = title?.takeIf { it.isNotBlank() } ?: name

    val sizeLabel: String
        get() = when {
            size >= 1024L * 1024 -> "%.1fMB".format(size / 1024.0 / 1024.0)
            size >= 1024 -> "${size / 1024}KB"
            else -> "${size}B"
        }

    /** 图片直接可预览，其余交给系统应用打开。 */
    val isImage: Boolean get() = kind == "image"
}

fun parseArtifact(obj: JsonObject): ArtifactInfo? {
    val id = obj.str("id")?.takeIf { it.isNotBlank() } ?: return null
    val path = obj.str("path")?.takeIf { it.isNotBlank() } ?: return null
    return ArtifactInfo(
        id = id,
        name = obj.str("name")?.takeIf { it.isNotBlank() } ?: path.substringAfterLast('/').substringAfterLast('\\'),
        path = path,
        size = obj.long("size") ?: 0L,
        kind = obj.str("kind") ?: "document",
        title = obj.str("title"),
    )
}

/** 下载进度：同一个产物只有一条状态。 */
sealed interface ArtifactDownload {
    data object Idle : ArtifactDownload
    data class Running(val sent: Long, val total: Long) : ArtifactDownload {
        val percent: Int get() = if (total <= 0L) 0 else ((sent * 100) / total).toInt().coerceIn(0, 100)
    }
    data class Done(val uri: String) : ArtifactDownload
    data class Failed(val message: String) : ArtifactDownload
}
