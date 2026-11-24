import { gunzipSync } from 'node:zlib'

export interface ArchiveFile {
  /** 包内相对路径（posix 分隔符）。 */
  path: string
  data: Buffer
}

const BLOCK = 512

/**
 * 最小 ustar / GNU tar 读取器：只接受普通文件与目录，
 * 符号链接、硬链接一律忽略，避免压缩包把文件写到安装目录之外。
 */
export function readTarGz(buffer: Buffer): ArchiveFile[] {
  const tar = gunzipSync(buffer)
  const files: ArchiveFile[] = []
  let offset = 0
  let longName: string | undefined
  let paxPath: string | undefined

  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK)
    if (header.every((byte) => byte === 0)) break

    const size = parseOctal(header, 124, 12)
    const type = String.fromCharCode(header[156] ?? 0)
    const dataStart = offset + BLOCK
    const dataEnd = dataStart + size
    if (dataEnd > tar.length) throw new Error('压缩包已损坏：文件长度超出结尾')
    const data = tar.subarray(dataStart, dataEnd)
    offset = dataStart + Math.ceil(size / BLOCK) * BLOCK

    if (type === 'L') {
      longName = readString(data)
      continue
    }
    if (type === 'x') {
      paxPath = parsePax(data).path ?? paxPath
      continue
    }
    // 全局 PAX 头（g）与其它扩展类型不影响文件内容。
    if (type === 'g' || type === 'K') continue

    const name = readString(header.subarray(0, 100))
    const prefix = readString(header.subarray(345, 500))
    const path = longName ?? paxPath ?? (prefix ? `${prefix}/${name}` : name)
    longName = undefined
    paxPath = undefined

    // '0' / '\0' 是普通文件，'7' 是连续文件（按普通文件处理）。
    if (type === '0' || type === '\0' || type === '7') {
      if (path) files.push({ path, data: Buffer.from(data) })
    }
  }
  return files
}

function readString(data: Buffer): string {
  const end = data.indexOf(0)
  return data.subarray(0, end === -1 ? data.length : end).toString('utf8').trim()
}

function parseOctal(header: Buffer, start: number, length: number): number {
  const raw = readString(header.subarray(start, start + length))
  if (!raw) return 0
  const value = Number.parseInt(raw, 8)
  return Number.isFinite(value) && value >= 0 ? value : 0
}

/** PAX 记录形如 `27 path=some/long/path\n`，按声明的长度切分。 */
function parsePax(data: Buffer): Record<string, string> {
  const text = data.toString('utf8')
  const output: Record<string, string> = {}
  let index = 0
  while (index < text.length) {
    const space = text.indexOf(' ', index)
    if (space === -1) break
    const length = Number.parseInt(text.slice(index, space), 10)
    if (!Number.isFinite(length) || length <= 0) break
    const record = text.slice(space + 1, index + length).replace(/\n$/u, '')
    const equals = record.indexOf('=')
    if (equals > 0) output[record.slice(0, equals)] = record.slice(equals + 1)
    index += length
  }
  return output
}
