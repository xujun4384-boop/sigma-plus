import { mkdir, open, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/**
 * 手机上传的附件落在电脑端 `<home>/uploads/<uploadId>/<文件名>`。
 *
 * 路径由 uploadId + 文件名确定性推导：分块续传不需要服务端保存上传会话，
 * 进程重启后客户端从上一个 offset 继续也能接上。
 */

/** 单块原始字节上限；base64 后约 4MB，远低于中转 32MB 的单帧上限。 */
export const CHUNK_LIMIT = 3 * 1024 * 1024
/** 单个文件上限：避免手机误传超大文件把磁盘写满。 */
export const MAX_UPLOAD_BYTES = 200 * 1024 * 1024

const UPLOAD_ID = /^[A-Za-z0-9_-]{8,64}$/u
const MAX_NAME_LENGTH = 120
/** Windows 与 POSIX 都不该出现的字符；为空的文件名一律退回 file。 */
const ILLEGAL_NAME = /[\u0000-\u001f<>:"/\\|?*]/gu

export function isUploadId(value: unknown): value is string {
  return typeof value === 'string' && UPLOAD_ID.test(value)
}

/** 只取最后一段文件名并去掉非法字符，防止写到 uploads 目录之外。 */
export function sanitizeFileName(raw: unknown): string {
  const text = typeof raw === 'string' ? raw.trim() : ''
  const leaf = text.split(/[\\/]/u).filter(Boolean).pop() ?? ''
  const cleaned = leaf.replace(ILLEGAL_NAME, '').replace(/^\.+/u, '').trim()
  if (!cleaned) return 'file'
  if (cleaned.length <= MAX_NAME_LENGTH) return cleaned
  // 截断时保留扩展名，方便电脑端按类型识别。
  const dot = cleaned.lastIndexOf('.')
  const ext = dot > 0 && cleaned.length - dot <= 12 ? cleaned.slice(dot) : ''
  return `${cleaned.slice(0, MAX_NAME_LENGTH - ext.length)}${ext}`
}

export function uploadPath(homeDir: string, uploadId: string, name: string): string {
  return join(homeDir, 'uploads', uploadId, sanitizeFileName(name))
}

/**
 * 写入一块数据：offset 为 0 时新建（截断旧内容），否则从该位置继续。
 * 顺序错误会直接报错，避免客户端漏块后悄悄写出一个损坏的文件。
 */
export async function writeUploadChunk(
  file: string,
  offset: number,
  bytes: Buffer,
): Promise<{ size: number }> {
  await mkdir(dirname(file), { recursive: true })
  if (offset === 0) {
    await writeFile(file, bytes)
  } else {
    const handle = await open(file, 'r+')
    try {
      const { size } = await handle.stat()
      if (offset > size) {
        throw new Error(`分块顺序错误：已收到 ${size} 字节，却要从 ${offset} 继续`)
      }
      await handle.write(bytes, 0, bytes.length, offset)
    } finally {
      await handle.close()
    }
  }
  const info = await stat(file)
  if (info.size > MAX_UPLOAD_BYTES) {
    throw new Error(`文件超过上传上限 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB`)
  }
  return { size: info.size }
}
