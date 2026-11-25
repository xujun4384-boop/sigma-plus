package com.sigma.plus.remote.data

import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import androidx.core.content.FileProvider
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** 一次分块读取的结果。 */
data class ArtifactChunk(
    val data: ByteArray,
    val done: Boolean,
    val total: Long,
)

/**
 * 产物下载：把电脑端分块传来的字节落到手机上。
 *
 * Android 10+ 写进系统「下载」目录（MediaStore），其它版本写 App 自己的下载目录，
 * 再通过 FileProvider 让系统应用打开——两条路径都不需要存储权限。
 */
class ArtifactDownloader(private val context: Context) {

    suspend fun download(
        artifact: ArtifactInfo,
        onProgress: (sent: Long, total: Long) -> Unit,
        read: suspend (offset: Long, length: Int) -> ArtifactChunk,
    ): String = withContext(Dispatchers.IO) {
        val mime = mimeOf(artifact.name)
        val chunkSize = 4 * 1024 * 1024
        var offset = 0L
        var total = artifact.size

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val resolver = context.contentResolver
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, artifact.name)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/Sigma Plus")
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: error("无法在系统下载目录创建文件")
            try {
                resolver.openOutputStream(uri)?.use { output ->
                    while (true) {
                        val chunk = read(offset, chunkSize)
                        total = chunk.total
                        output.write(chunk.data)
                        offset += chunk.data.size
                        onProgress(offset, total)
                        if (chunk.done || chunk.data.isEmpty()) break
                    }
                } ?: error("无法写入系统下载目录")
                values.clear()
                values.put(MediaStore.Downloads.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                return@withContext uri.toString()
            } catch (error: Exception) {
                // 失败时删掉半成品，避免下载目录里留下打不开的残缺文件。
                runCatching { resolver.delete(uri, null, null) }
                if (error is CancellationException) throw error
                throw error
            }
        }

        val dir = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "SigmaPlus")
        if (!dir.exists() && !dir.mkdirs()) error("无法创建下载目录")
        val file = File(dir, artifact.name)
        file.outputStream().use { output ->
            while (true) {
                val chunk = read(offset, chunkSize)
                total = chunk.total
                output.write(chunk.data)
                offset += chunk.data.size
                onProgress(offset, total)
                if (chunk.done || chunk.data.isEmpty()) break
            }
        }
        FileProvider.getUriForFile(context, "${context.packageName}.files", file).toString()
    }

    /** 用系统默认应用打开已下载的文件。 */
    fun open(uri: String, name: String) {
        val intent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(Uri.parse(uri), mimeOf(name))
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(intent) }
    }

    private fun mimeOf(name: String): String {
        val ext = name.substringAfterLast('.', "").lowercase()
        return when (ext) {
            "png" -> "image/png"
            "jpg", "jpeg" -> "image/jpeg"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "bmp" -> "image/bmp"
            "svg" -> "image/svg+xml"
            "pdf" -> "application/pdf"
            "doc" -> "application/msword"
            "docx" -> "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            "xls" -> "application/vnd.ms-excel"
            "xlsx" -> "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            "ppt" -> "application/vnd.ms-powerpoint"
            "pptx" -> "application/vnd.openxmlformats-officedocument.presentationml.presentation"
            "csv" -> "text/csv"
            "txt" -> "text/plain"
            "zip" -> "application/zip"
            "mp4" -> "video/mp4"
            "mov" -> "video/quicktime"
            "webm" -> "video/webm"
            "mkv" -> "video/x-matroska"
            "mp3" -> "audio/mpeg"
            "wav" -> "audio/wav"
            "m4a" -> "audio/mp4"
            "aac" -> "audio/aac"
            "flac" -> "audio/flac"
            else -> "application/octet-stream"
        }
    }
}
