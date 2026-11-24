import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { toDisposable, type Disposable } from './disposable.ts'
import type { Logger } from './logger.ts'
import type { SessionEvent, SessionMeta } from './session-types.ts'

export interface SessionHandle extends Disposable {
  readonly id: string
  /** 会话媒体目录：图片等二进制附件落在这里，日志只记文件名。 */
  readonly mediaDir: string
  append(type: string, data?: unknown): Promise<SessionEvent>
  onEvent(listener: (event: SessionEvent) => void): Disposable
  read(): Promise<SessionEvent[]>
  /** 按内容哈希落盘，返回媒体文件名；同内容只写一次。 */
  saveMedia(data: Uint8Array, mediaType: string): Promise<string>
  /** 读回媒体；文件名越界或不存在时返回 undefined。 */
  loadMedia(ref: string): Promise<Uint8Array | undefined>
}

const MEDIA_EXTENSION: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
}

export interface SessionStoreOptions {
  dir: string
  logger: Logger
}

/**
 * JSONL 会话日志。一行一个事件，追加写，天然可 tail 可回放。
 * 这里刻意不做投影：投影是上层插件的事，内核只保证事件完整、顺序稳定。
 */
export class SessionStore {
  readonly #dir: string
  readonly #logger: Logger

  constructor(options: SessionStoreOptions) {
    this.#dir = options.dir
    this.#logger = options.logger
  }

  get dir(): string {
    return this.#dir
  }

  async create(meta: SessionMeta): Promise<SessionHandle> {
    const id = meta.id ?? randomUUID()
    await mkdir(this.#dir, { recursive: true })
    const handle = new JsonlSessionHandle({ id, file: join(this.#dir, `${id}.jsonl`) })
    await handle.init()
    await handle.append('session/meta', meta)
    return handle
  }

  async open(id: string): Promise<SessionHandle> {
    const handle = new JsonlSessionHandle({ id, file: join(this.#dir, `${id}.jsonl`) })
    await handle.init()
    return handle
  }

  async read(id: string): Promise<SessionEvent[]> {
    return readSessionEvents(join(this.#dir, `${id}.jsonl`), this.#logger)
  }

  async list(): Promise<string[]> {
    try {
      const files = await readdir(this.#dir)
      return files.filter((file) => file.endsWith('.jsonl')).map((file) => file.slice(0, -6))
    } catch {
      return []
    }
  }

  /** 删除会话日志与它的媒体目录；id 只能是单段文件名，防止越界。 */
  async remove(id: string): Promise<void> {
    if (!id || basename(id) !== id || id === '.' || id === '..') {
      throw new Error('会话 id 不合法')
    }
    await rm(join(this.#dir, `${id}.jsonl`), { force: true })
    await rm(join(this.#dir, 'media', id), { recursive: true, force: true })
  }
}

interface HandleOptions {
  id: string
  file: string
}

class JsonlSessionHandle implements SessionHandle {
  readonly id: string
  readonly mediaDir: string
  readonly #file: string
  #seq = 0
  #queue: Promise<unknown> = Promise.resolve()
  #listeners = new Set<(event: SessionEvent) => void>()

  constructor(options: HandleOptions) {
    this.id = options.id
    this.#file = options.file
    this.mediaDir = join(dirname(options.file), 'media', options.id)
  }

  async saveMedia(data: Uint8Array, mediaType: string): Promise<string> {
    const extension = MEDIA_EXTENSION[mediaType] ?? 'bin'
    const hash = createHash('sha256').update(data).digest('hex').slice(0, 24)
    const name = `${hash}.${extension}`
    await mkdir(this.mediaDir, { recursive: true })
    try {
      await writeFile(join(this.mediaDir, name), data, { flag: 'wx' })
    } catch (error) {
      // 同内容并发写：文件已存在就是想要的结果。
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    return name
  }

  async loadMedia(ref: string): Promise<Uint8Array | undefined> {
    if (!ref || basename(ref) !== ref) return undefined
    try {
      return await readFile(join(this.mediaDir, ref))
    } catch {
      return undefined
    }
  }

  async init(): Promise<void> {
    try {
      const events = await readSessionEvents(this.#file)
      this.#seq = events.reduce((max, event) => Math.max(max, event.seq), 0)
    } catch {
      this.#seq = 0
    }
  }

  append(type: string, data?: unknown): Promise<SessionEvent> {
    const run = async (): Promise<SessionEvent> => {
      const event: SessionEvent = {
        seq: this.#seq + 1,
        ts: new Date().toISOString(),
        sessionId: this.id,
        type,
        data: data ?? null,
      }
      await appendFile(this.#file, `${JSON.stringify(event)}\n`, 'utf8')
      this.#seq = event.seq
      for (const listener of [...this.#listeners]) {
        try {
          listener(event)
        } catch {
          // 单个监听器失败不影响日志已经落盘的事实。
        }
      }
      return event
    }
    const next = this.#queue.then(run, run)
    this.#queue = next.catch(() => undefined)
    return next
  }

  onEvent(listener: (event: SessionEvent) => void): Disposable {
    this.#listeners.add(listener)
    return toDisposable(() => {
      this.#listeners.delete(listener)
    })
  }

  async read(): Promise<SessionEvent[]> {
    return readSessionEvents(this.#file)
  }

  async dispose(): Promise<void> {
    await this.#queue.catch(() => undefined)
    this.#listeners.clear()
  }
}

async function readSessionEvents(file: string, logger?: Logger): Promise<SessionEvent[]> {
  let text: string
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (isMissingFile(error)) return []
    logger?.warn(`读取会话日志失败: ${file}`, error)
    return []
  }
  const events: SessionEvent[] = []
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue
    try {
      events.push(JSON.parse(line) as SessionEvent)
    } catch {
      logger?.warn(`忽略损坏的会话事件行: ${file}`)
    }
  }
  return events
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT'
}
