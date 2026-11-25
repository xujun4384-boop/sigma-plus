import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  failure,
  success,
  type Context,
  type EventBus,
  type JsonSchema,
  type KernelPaths,
  type PluginRpcRegistry,
  type SessionEvent,
  type SessionStore,
  type ToolParameter,
  type ToolRegistry,
} from '@sigma-plus/core'

/**
 * 产物交付：把「用户真的要拿走的东西」送到手机端。
 *
 * 两条来源：
 * 1. 模型显式调用 deliver_file —— 语义最清楚，代码类文件直接被类型规则挡住；
 * 2. 每轮工具改动（tool-result 里的 changes）兜底 —— 模型忘了交付时也能看到。
 *
 * 这里只负责「清单 + 分块读字节」，传输与落盘由手机端决定。
 */

/** 可以交付的类型：文档、图片、音视频、压缩包。 */
const DEFAULT_ALLOWED = [
  'pdf', 'doc', 'docx', 'odt', 'rtf', 'txt', 'tex',
  'xls', 'xlsx', 'xlsm', 'csv', 'ods',
  'ppt', 'pptx', 'odp', 'key',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'tif', 'tiff', 'avif', 'heic',
  'mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v',
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg',
  'zip', '7z', 'rar', 'tar', 'gz',
]

/** 明确不交付：代码、配置、笔记类纯文本（手机上打开没有意义）。 */
const DEFAULT_DENIED = [
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'java', 'kt', 'kts', 'go', 'rs', 'c', 'h', 'cpp',
  'cc', 'cs', 'rb', 'php', 'swift', 'm', 'mm', 'scala', 'lua', 'pl', 'r', 'sql',
  'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd',
  'json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'env',
  'xml', 'html', 'htm', 'css', 'scss', 'less', 'vue', 'svelte',
  'md', 'markdown', 'mdx', 'rst', 'log', 'lock', 'map',
]

const CHUNK_LIMIT = 4 * 1024 * 1024

export interface DeliverConfig {
  allowExtensions?: string[]
  maxFileBytes?: number
  maxPerSession?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    allowExtensions: {
      type: 'array',
      items: { type: 'string' },
      default: [],
      title: '允许交付的扩展名',
      description: '留空使用内置清单',
    },
    maxFileBytes: { type: 'integer', default: 524_288_000, title: '单个文件上限（字节）' },
    maxPerSession: { type: 'integer', default: 50, title: '每个会话最多保留条数' },
  },
}

/** 清单条目：path 是绝对路径，前端只把它当作不透明字符串回传。 */
export interface ArtifactInfo {
  id: string
  sessionId: string
  name: string
  path: string
  relPath: string
  size: number
  kind: string
  title?: string
  source: 'delivered' | 'changed'
  createdAt: string
}

interface StoredFile {
  version: 1
  items: ArtifactInfo[]
}

export async function apply(ctx: Context, config: DeliverConfig): Promise<void> {
  const tools = ctx.require<ToolRegistry>('tools')
  const sessions = ctx.require<SessionStore>('session')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const paths = ctx.require<KernelPaths>('paths')
  const events = ctx.require<EventBus>('events')
  const logger = ctx.logger

  const allow = new Set(
    (config.allowExtensions?.length ? config.allowExtensions : DEFAULT_ALLOWED)
      .map((item) => item.trim().toLowerCase().replace(/^\./u, ''))
      .filter(Boolean),
  )
  // 拒绝表永远优先：即使有人把 md 加进 allow，也不会再推。
  const deny = new Set(DEFAULT_DENIED)
  const maxFileBytes = config.maxFileBytes ?? 524_288_000
  const maxPerSession = config.maxPerSession ?? 50

  const store = new ArtifactStore(join(paths.homeDir, 'artifacts.json'))
  await store.load()

  const workspace = ctx.get<{ root(): string; extras(): string[] }>('workspace')
  const roots = (): string[] => {
    const list = [workspace?.root() ?? '', ...(workspace?.extras() ?? [])].filter(Boolean)
    return list.map((item) => resolve(item))
  }

  const kindOf = (path: string): string => {
    const ext = extname(path).slice(1).toLowerCase()
    if (['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'svg', 'tif', 'tiff', 'avif', 'heic'].includes(ext)) return 'image'
    if (['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'].includes(ext)) return 'video'
    if (['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'].includes(ext)) return 'audio'
    if (['zip', '7z', 'rar', 'tar', 'gz'].includes(ext)) return 'archive'
    return 'document'
  }

  /** 路径必须落在工作区/附加目录里，且扩展名在允许清单内。 */
  const inspect = async (
    raw: string,
    baseDir?: string,
  ): Promise<{ absolute: string; size: number; kind: string }> => {
    const base = baseDir?.trim() || roots()[0] || process.cwd()
    const absolute = resolve(isAbsolute(raw) ? raw : join(base, raw))
    const allowed = roots().some((root) => {
      const rel = relative(root, absolute)
      return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
    })
    if (!allowed) throw new Error(`只能交付工作区内的文件: ${raw}`)
    const ext = extname(absolute).slice(1).toLowerCase()
    if (deny.has(ext) || !allow.has(ext)) {
      throw new Error(`该类型不允许发到手机: .${ext || '未知'}（代码与配置类一律排除）`)
    }
    const info = await stat(absolute).catch(() => undefined)
    if (!info || !info.isFile()) throw new Error(`文件不存在或不是普通文件: ${raw}`)
    if (info.size > maxFileBytes) {
      throw new Error(`文件过大（${Math.round(info.size / 1024 / 1024)}MB），上限 ${Math.round(maxFileBytes / 1024 / 1024)}MB`)
    }
    return { absolute, size: info.size, kind: kindOf(absolute) }
  }

  const toRel = (absolute: string): string => {
    for (const root of roots()) {
      const rel = relative(root, absolute)
      if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return rel
    }
    return basename(absolute)
  }

  const build = (input: {
    sessionId: string
    absolute: string
    size: number
    kind: string
    title?: string
    source: ArtifactInfo['source']
    createdAt?: string
  }): ArtifactInfo => ({
    id: createHash('sha1').update(`${input.sessionId}:${input.absolute}`).digest('hex').slice(0, 16),
    sessionId: input.sessionId,
    name: basename(input.absolute),
    path: input.absolute,
    relPath: toRel(input.absolute),
    size: input.size,
    kind: input.kind,
    ...(input.title ? { title: input.title } : {}),
    source: input.source,
    createdAt: input.createdAt ?? new Date().toISOString(),
  })

  ctx.effect(() => tools.register<{ path?: unknown; title?: unknown }>({
    name: 'deliver_file',
    description: '把最终交付文件（文档 / 图片 / 音视频 / 压缩包）发给用户手机；'
      + '代码、配置、md/json 等不会被接受。用户要「拿文件」时调用一次即可，不必每个中间文件都调用。',
    parameters: {
      path: { type: 'string', required: true, description: '文件路径（工作区内）' },
      title: { type: 'string', description: '给用户看的标题，留空用文件名' },
    } satisfies Record<string, ToolParameter>,
    async execute(args, exec) {
      const raw = typeof args.path === 'string' ? args.path.trim() : ''
      if (!raw) return failure('缺少 path')
      try {
        const target = await inspect(raw, exec.cwd)
        const item = build({
          sessionId: exec.sessionId,
          absolute: target.absolute,
          size: target.size,
          kind: target.kind,
          title: typeof args.title === 'string' ? args.title.trim() || undefined : undefined,
          source: 'delivered',
        })
        await store.upsert(item, maxPerSession)
        events.emit('artifact/delivered', item)
        logger.info(`已交付产物: ${item.name} (${Math.round(item.size / 1024)}KB)`)
        return success(`已发送到手机：${item.name}（${formatSize(item.size)}）`, item)
      } catch (error) {
        return failure(error instanceof Error ? error.message : String(error))
      }
    },
  }))

  /** 交付过的 + 本轮改动里符合类型规则的，合并去重后按时间倒序。 */
  const listArtifacts = async (sessionId: string): Promise<ArtifactInfo[]> => {
    const delivered = store.list(sessionId)
    const seen = new Set(delivered.map((item) => item.path))
    const derived: ArtifactInfo[] = []
    const rows = await sessions.read(sessionId).catch(() => [] as SessionEvent[])
    for (const row of rows) {
      if (row.type !== 'message') continue
      const message = row.data as { role?: string; content?: unknown } | undefined
      if (!message || !Array.isArray(message.content)) continue
      for (const block of message.content as Array<Record<string, unknown>>) {
        if (block.type !== 'toolResult') continue
        const data = block.data as { changes?: unknown } | undefined
        const changes = Array.isArray(data?.changes) ? data.changes : []
        for (const change of changes) {
          const full = typeof (change as { full?: unknown }).full === 'string' ? (change as { full: string }).full : ''
          if (!full) continue
          const absolute = resolve(full)
          if (seen.has(absolute)) continue
          const ext = extname(absolute).slice(1).toLowerCase()
          if (deny.has(ext) || !allow.has(ext)) continue
          const info = await stat(absolute).catch(() => undefined)
          if (!info?.isFile()) continue
          seen.add(absolute)
          derived.push(build({
            sessionId,
            absolute,
            size: info.size,
            kind: kindOf(absolute),
            source: 'changed',
          }))
        }
      }
    }
    return [...delivered, ...derived].sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  ctx.effect(() => rpc.register<{ sessionId?: string }, ArtifactInfo[]>(ctx, 'list', {
    description: '列出某会话可下载的产物（显式交付 + 本轮改动）',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      additionalProperties: false,
      properties: { sessionId: { type: 'string' } },
    },
    async execute(payload) {
      const sessionId = typeof payload?.sessionId === 'string' ? payload.sessionId.trim() : ''
      if (!sessionId) throw new Error('缺少 sessionId')
      return listArtifacts(sessionId)
    },
  }))

  ctx.effect(() => rpc.register<{ path?: string; offset?: number; length?: number }, unknown>(ctx, 'read', {
    description: '分块读取产物字节（base64）；手机按 offset 续传',
    inputSchema: {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: { type: 'string' },
        offset: { type: 'integer', minimum: 0 },
        length: { type: 'integer', minimum: 1 },
      },
    },
    async execute(payload) {
      const raw = typeof payload?.path === 'string' ? payload.path.trim() : ''
      if (!raw) throw new Error('缺少 path')
      const target = await inspect(raw)
      const offset = Math.max(0, Math.trunc(Number(payload?.offset ?? 0)) || 0)
      const length = Math.min(
        CHUNK_LIMIT,
        Math.max(1, Math.trunc(Number(payload?.length ?? CHUNK_LIMIT)) || CHUNK_LIMIT),
      )
      if (offset > target.size) throw new Error('offset 超出文件大小')
      const bytes = await readFile(target.absolute)
      const slice = bytes.subarray(offset, Math.min(bytes.length, offset + length))
      return {
        path: target.absolute,
        name: basename(target.absolute),
        size: target.size,
        offset,
        length: slice.length,
        done: offset + slice.length >= target.size,
        data: Buffer.from(slice).toString('base64'),
      }
    },
  }))

  logger.info('产物交付已启用：文档 / 图片 / 音视频 / 压缩包可发到手机')
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)}MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)}KB`
  return `${bytes}B`
}

/** 产物清单的持久化：单文件、原子替换；坏行跳过。 */
class ArtifactStore {
  readonly #file: string
  readonly #items = new Map<string, ArtifactInfo>()
  #queue: Promise<void> = Promise.resolve()

  constructor(file: string) {
    this.#file = file
  }

  async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.#file, 'utf8')
    } catch {
      return
    }
    try {
      const parsed = JSON.parse(text) as StoredFile
      for (const row of Array.isArray(parsed.items) ? parsed.items : []) {
        if (typeof row?.id === 'string' && typeof row?.path === 'string' && typeof row?.sessionId === 'string') {
          this.#items.set(row.id, row)
        }
      }
    } catch {
      // 文件损坏时当作空清单，不影响其它功能。
    }
  }

  list(sessionId: string): ArtifactInfo[] {
    return [...this.#items.values()]
      .filter((item) => item.sessionId === sessionId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
  }

  async upsert(item: ArtifactInfo, maxPerSession: number): Promise<void> {
    this.#items.set(item.id, item)
    const mine = this.list(item.sessionId)
    for (const extra of mine.slice(maxPerSession)) this.#items.delete(extra.id)
    await this.save()
  }

  async save(): Promise<void> {
    const run = async (): Promise<void> => {
      await mkdir(dirname(this.#file), { recursive: true })
      const temp = `${this.#file}.tmp`
      const payload: StoredFile = { version: 1, items: [...this.#items.values()] }
      await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
      await rename(temp, this.#file)
    }
    const next = this.#queue.then(run, run)
    this.#queue = next.catch(() => undefined)
    return next
  }
}
