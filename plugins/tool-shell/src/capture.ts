import { closeSync, mkdirSync, openSync, writeSync } from 'node:fs'
import { join } from 'node:path'

/**
 * 单个输出流的捕获器：内存里只保留最后 maxBytes 字节，溢出时把完整流写进 spill 文件。
 *
 * 之所以这样做而不是「全部读进内存再截断」：一条 `npm install` 能输出几百 MB，
 * 全量缓冲会把宿主内存吃光，而截断后的拼接体又让模型无法恢复中间内容。
 */

export interface CaptureOptions {
  /** 内存中保留的尾部字节数。 */
  maxBytes: number
  /** spill 文件的最大字节数；超过即放弃落盘，退化为纯尾截断。 */
  maxSpillBytes: number
  /** spill 文件目录。 */
  spillDir: string
  /** 流标签，用于文件名与排查（stdout / stderr）。 */
  label: string
}

/** 一次增量读取的结果：从上次游标到现在的文本。 */
export interface ReadDelta {
  text: string
  /** 下次读取应使用的字节游标。 */
  nextOffset: number
  /** 游标之前的字节已被丢弃，本次只能给出内存里的尾部。 */
  lossy: boolean
  /** 是否已经发生过截断。 */
  truncated: boolean
  /** 完整流落盘位置。 */
  spillPath?: string
}

export class StreamCapture {
  readonly #options: CaptureOptions
  #chunks: Buffer[] = []
  #bytes = 0
  #total = 0
  #dropped = false
  #spillFd: number | undefined
  #spillPath: string | undefined

  constructor(options: CaptureOptions) {
    this.#options = options
  }

  get totalBytes(): number {
    return this.#total
  }

  get truncated(): boolean {
    return this.#dropped
  }

  get spillPath(): string | undefined {
    return this.#spillPath
  }

  push(chunk: Buffer): void {
    this.#total += chunk.length

    // 只有溢出才开始落盘：小输出不该在磁盘上留一份副本。
    const overflows = this.#bytes + chunk.length > this.#options.maxBytes
    if (overflows || this.#spillFd !== undefined) {
      if (this.#total <= this.#options.maxSpillBytes) this.#appendToSpill(chunk)
      else this.#discardSpill()
    }

    this.#chunks.push(chunk)
    this.#bytes += chunk.length
    this.#trim()
  }

  /**
   * 读取 `offset` 之后的增量。游标落在保留窗口之前时记为 lossy，
   * 返回整个保留尾部并把游标推到最新位置。
   */
  readFrom(offset: number): ReadDelta {
    const buffer = Buffer.concat(this.#chunks)
    const windowStart = this.#total - buffer.length
    const base = { nextOffset: this.#total, truncated: this.#dropped, ...(this.#spillPath === undefined ? {} : { spillPath: this.#spillPath }) }

    if (offset >= this.#total) return { ...base, text: '', lossy: false }
    if (offset <= windowStart) {
      return {
        ...base,
        text: decode(stripPartialUtf8(buffer, windowStart > 0)),
        lossy: offset < windowStart,
      }
    }
    return { ...base, text: decode(buffer.subarray(offset - windowStart)), lossy: false }
  }

  /** 进程结束时调用：关闭 spill 文件句柄（内容已落盘）。 */
  close(): void {
    if (this.#spillFd === undefined) return
    try {
      closeSync(this.#spillFd)
    } catch {
      // 忽略：描述符可能已关闭。
    }
    this.#spillFd = undefined
  }

  /** 丢弃最老的整块；必要时裁掉第一块的开头，保证保留窗口字节精确。 */
  #trim(): void {
    while (this.#bytes > this.#options.maxBytes) {
      const head = this.#chunks[0]
      if (head === undefined) return
      const excess = this.#bytes - this.#options.maxBytes
      if (head.length <= excess) {
        this.#chunks.shift()
        this.#bytes -= head.length
      } else {
        this.#chunks[0] = head.subarray(excess)
        this.#bytes -= excess
      }
      this.#dropped = true
    }
  }

  #appendToSpill(chunk: Buffer): void {
    try {
      if (this.#spillFd === undefined) {
        mkdirSync(this.#options.spillDir, { recursive: true })
        this.#spillPath = join(
          this.#options.spillDir,
          `${this.#options.label}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`,
        )
        this.#spillFd = openSync(this.#spillPath, 'wx')
        // 打开前的内容已经在内存里，先补齐，spill 才是完整流。
        for (const previous of this.#chunks) {
          writeSync(this.#spillFd, previous)
        }
      }
      writeSync(this.#spillFd, chunk)
    } catch {
      // 落盘失败不影响采集：退化成只有内存尾部，错误不升级为命令失败。
      this.#discardSpill()
    }
  }

  #discardSpill(): void {
    if (this.#spillFd === undefined) return
    try {
      closeSync(this.#spillFd)
    } catch {
      // 忽略：描述符可能已关闭。
    }
    this.#spillFd = undefined
    this.#spillPath = undefined
  }
}

/**
 * 尾部窗口可能从半个多字节字符开始：跳过前导续字节，避免解出替换字符。
 * 只在确实丢弃过内容时调用，未丢弃时缓冲区是完整的。
 */
export function stripPartialUtf8(buffer: Buffer, dropped: boolean): Buffer {
  if (!dropped || buffer.length === 0) return buffer
  let index = 0
  while (index < buffer.length && index < 3) {
    const byte = buffer[index]
    if (byte === undefined || (byte & 0xc0) !== 0x80) break
    index += 1
  }
  return index === 0 ? buffer : buffer.subarray(index)
}

/**
 * 先按 UTF-8 严格解码；失败再退回 GBK（Windows 控制台默认代码页）。
 * 比在命令前拼 `chcp 65001` 更通用：不改写用户命令，也不依赖 shell 类型。
 */
export function decode(buffer: Buffer): string {
  if (buffer.length === 0) return ''
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
  } catch {
    try {
      return new TextDecoder('gbk').decode(buffer)
    } catch {
      return buffer.toString('utf8')
    }
  }
}
