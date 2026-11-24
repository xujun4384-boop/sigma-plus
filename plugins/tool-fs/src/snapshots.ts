import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context, KernelPaths, PluginRpcRegistry } from '@sigma-plus/core'

interface SessionLog {
  read(id: string): Promise<Array<{ type: string; data: unknown }>>
}

export interface SnapshotRequest {
  sessionId: string
  path: string
  before?: string
}

export interface SnapshotResult {
  path: string
  ref: string
  content?: string
  saved: boolean
}

export interface DiffSnapshot {
  sessionId: string
  path: string
  ref: string
  content?: string
  createdAt: string
}

/**
 * 会话级修改前快照。只保留每个文件在本会话里的第一版，随后多次修改
 * 始终与这一版比较；不存在 Git 仓库也能工作。
 */
export class FsSnapshotStore {
  readonly #sessions: SessionLog
  readonly #root: string
  readonly #cached = new Map<string, string | undefined>()
  readonly #loading = new Map<string, Promise<string>>()

  constructor(sessions: SessionLog, paths: KernelPaths) {
    this.#sessions = sessions
    this.#root = join(paths.homeDir, 'diff-snapshots')
  }

  async capture(request: SnapshotRequest): Promise<SnapshotResult> {
    if (!request.sessionId) throw new Error('缺少 sessionId')
    if (!request.path) throw new Error('缺少文件路径')
    const key = `${request.sessionId}\u0000${request.path}`
    const cached = this.#cached.get(key)
    if (cached !== undefined) return { path: request.path, ref: cached, saved: false }

    const previous = this.#loading.get(key)
    if (previous) {
      const ref = await previous
      return { path: request.path, ref, saved: false }
    }

    const pending = this.#capture(request)
    this.#loading.set(key, pending)
    try {
      const ref = await pending
      return { path: request.path, ref, saved: true }
    } finally {
      this.#loading.delete(key)
    }
  }

  async #capture(request: SnapshotRequest): Promise<string> {
    const key = `${request.sessionId}\u0000${request.path}`
    const ref = createHash('sha256')
      .update(`${request.sessionId}\u0000${request.path}`)
      .digest('hex')
      .slice(0, 32)
    const file = join(this.#root, `${ref}.txt`)

    // 进程内缓存未命中时先回放会话，避免重启后被当前内容覆盖基准。
    if (this.#cached.get(key) === undefined) {
      const existing = await this.#existingRef(request.sessionId, request.path)
      if (existing) {
        this.#cached.set(key, existing)
        return existing
      }
    }

    const content = request.before ?? ''
    await mkdir(this.#root, { recursive: true })
    await writeFile(file, content, 'utf8')
    this.#cached.set(key, ref)
    return ref
  }

  async load(sessionId: string, path: string): Promise<DiffSnapshot | undefined> {
    if (!sessionId || !path) throw new Error('缺少 sessionId 或文件路径')
    const ref = await this.#existingRef(sessionId, path)
    if (!ref) return undefined
    try {
      return {
        sessionId,
        path,
        ref,
        content: await readFile(join(this.#root, `${ref}.txt`), 'utf8'),
        createdAt: new Date().toISOString(),
      }
    } catch {
      return { sessionId, path, ref, createdAt: new Date().toISOString() }
    }
  }

  async #existingRef(sessionId: string, path: string): Promise<string | undefined> {
    const key = `${sessionId}\u0000${path}`
    const cached = this.#cached.get(key)
    if (cached !== undefined) return cached
    const events = await this.#sessions.read(sessionId)
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event?.type !== 'fs/snapshot') continue
      const data = event.data as { path?: unknown; ref?: unknown } | undefined
      if (data?.path !== path || typeof data.ref !== 'string') continue
      this.#cached.set(key, data.ref)
      return data.ref
    }
    return undefined
  }
}

export function registerSnapshotRpc(ctx: Context, store: FsSnapshotStore): void {
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  ctx.effect(() => rpc.register(ctx, 'snapshot', {
    description: '读取文件在本会话首次修改前的快照，用于本地 Diff',
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'path'],
      properties: {
        sessionId: { type: 'string' },
        path: { type: 'string' },
      },
      additionalProperties: false,
    },
    execute: ({ sessionId, path }: { sessionId: string; path: string }) => store.load(sessionId, path),
  }))
}
