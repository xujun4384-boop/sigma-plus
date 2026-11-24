import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { JsonRpcFramer } from './framing.ts'

export interface RpcLogger {
  debug(message: string, data?: unknown): void
  warn(message: string, data?: unknown): void
}

export interface JsonRpcStdioOptions {
  command: string
  args?: string[]
  cwd?: string
  env?: Record<string, string>
  name?: string
  logger?: RpcLogger
  defaultTimeoutMs?: number
}

export interface JsonRpcRequestOptions {
  timeoutMs?: number
  signal?: AbortSignal
  /** 指定 JSON-RPC id；需要把通知关联回请求时使用。 */
  id?: number | string
}

export interface RpcSubscription {
  dispose(): void
}

export type NotificationListener = (method: string, params: unknown) => void
export type RequestHandler = (method: string, params: unknown) => unknown

export class JsonRpcError extends Error {
  readonly code: string | number
  readonly data?: unknown

  constructor(code: string | number, message: string, options?: { cause?: unknown; data?: unknown }) {
    super(message, options)
    this.name = 'JsonRpcError'
    this.code = code
    if (options && 'data' in options) this.data = options.data
  }
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: unknown): void
}

interface JsonRpcMessage {
  jsonrpc?: string
  id?: number | string | null
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number | string; message?: string; data?: unknown }
}

const DEFAULT_TIMEOUT_MS = 120_000

/**
 * 通用 stdio JSON-RPC 客户端：只管传输、请求响应、通知和服务端请求分发。
 * MCP、Python 桥、未来的其它子进程协议都复用它，协议语义由上层实现。
 */
export class JsonRpcStdioClient {
  static async start(options: JsonRpcStdioOptions): Promise<JsonRpcStdioClient> {
    const client = new JsonRpcStdioClient(options)
    await client.#start()
    return client
  }

  readonly #options: JsonRpcStdioOptions
  readonly #name: string
  readonly #framer = new JsonRpcFramer()
  readonly #pending = new Map<number | string, PendingRequest>()
  readonly #notificationListeners = new Set<NotificationListener>()
  #child: ChildProcessWithoutNullStreams | undefined
  #requestHandler: RequestHandler | undefined
  #nextId = 1
  #closed = false
  #closing = false
  #stderr: string[] = []

  private constructor(options: JsonRpcStdioOptions) {
    this.#options = options
    this.#name = options.name ?? options.command
  }

  get closed(): boolean {
    return this.#closed
  }

  get stderrTail(): readonly string[] {
    return this.#stderr
  }

  set requestHandler(handler: RequestHandler | undefined) {
    this.#requestHandler = handler
  }

  request<T>(method: string, params: unknown, options: JsonRpcRequestOptions = {}): Promise<T> {
    if (this.#closed) {
      return Promise.reject(new JsonRpcError('CLOSED', `连接已关闭，无法调用 ${method}`))
    }

    const id = options.id ?? this.#nextId++
    if (this.#pending.has(id)) {
      return Promise.reject(new JsonRpcError('DUPLICATE_ID', `请求 id 重复: ${String(id)}`))
    }
    this.#nextId = Math.max(this.#nextId, typeof id === 'number' ? id + 1 : this.#nextId)
    const timeoutMs = options.timeoutMs ?? this.#options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS

    return new Promise<T>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const settle = (fn: () => void): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        this.#pending.delete(id)
        fn()
      }

      const onAbort = (): void => {
        try {
          this.#send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: 'cancelled' } })
        } catch {
          // 子进程可能已经退出。
        }
        settle(() => reject(new JsonRpcError('CANCELLED', `请求已取消: ${method}`)))
      }

      // timeoutMs <= 0 表示不设超时，交给调用方自己的取消信号控制。
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          settle(() => reject(new JsonRpcError('TIMEOUT', `请求超时: ${method} (${timeoutMs}ms)`)))
        }, timeoutMs)
      }

      if (options.signal?.aborted) {
        settle(() => reject(new JsonRpcError('CANCELLED', `请求已取消: ${method}`)))
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      this.#pending.set(id, {
        resolve: (value) => settle(() => resolve(value as T)),
        reject: (error) => settle(() => reject(error)),
      })

      try {
        this.#send({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        settle(() => reject(error))
      }
    })
  }

  notify(method: string, params: unknown): void {
    this.#send({ jsonrpc: '2.0', method, params })
  }

  onNotification(listener: NotificationListener): RpcSubscription {
    this.#notificationListeners.add(listener)
    return {
      dispose: () => {
        this.#notificationListeners.delete(listener)
      },
    }
  }

  async close(): Promise<void> {
    if (this.#closing) return
    this.#closing = true
    this.#closed = true

    const error = new JsonRpcError('CLOSED', 'JSON-RPC 连接已关闭')
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()

    const child = this.#child
    if (!child) return

    try {
      child.stdin.end()
    } catch {
      // 可能已经退出。
    }

    if (child.exitCode === null && child.signalCode === null) {
      await Promise.race([
        once(child, 'exit').then(() => undefined),
        delay(1000),
      ])
    }
    if (child.exitCode === null && child.signalCode === null) {
      killProcessTree(child)
    }
  }

  async #start(): Promise<void> {
    const child = spawn(this.#options.command, this.#options.args ?? [], {
      cwd: this.#options.cwd,
      env: { ...process.env, ...this.#options.env },
      stdio: 'pipe',
      windowsHide: true,
      detached: process.platform !== 'win32',
    })
    this.#child = child

    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', resolve)
        child.once('error', reject)
      })
    } catch (error) {
      throw new JsonRpcError('SPAWN_FAILED', `启动子进程失败: ${this.#options.command}`, { cause: error })
    }

    child.stdout.on('data', (chunk: Buffer) => this.#onData(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trim()
      if (!text) return
      this.#stderr.push(text)
      if (this.#stderr.length > 20) this.#stderr.shift()
      this.#options.logger?.debug(`[${this.#name}] stderr: ${text}`)
    })
    child.once('exit', (code, signal) => this.#onExit(code, signal))
  }

  #onData(chunk: Buffer): void {
    for (const payload of this.#framer.push(chunk)) {
      this.#onPayload(payload)
    }
  }

  #onPayload(payload: string): void {
    let message: JsonRpcMessage
    try {
      message = JSON.parse(payload) as JsonRpcMessage
    } catch {
      this.#options.logger?.debug(`[${this.#name}] 忽略非 JSON 输出: ${payload.slice(0, 200)}`)
      return
    }

    if (message.id !== undefined && message.id !== null) {
      if (message.method) {
        this.#handleServerRequest(message)
        return
      }
      const pending = this.#pending.get(message.id)
      if (!pending) return
      if (message.error) {
        pending.reject(new JsonRpcError(
          message.error.code ?? 'RPC_ERROR',
          message.error.message ?? 'JSON-RPC 调用失败',
          { data: message.error.data },
        ))
      } else {
        pending.resolve(message.result)
      }
      return
    }

    if (message.method) {
      for (const listener of [...this.#notificationListeners]) {
        try {
          listener(message.method, message.params)
        } catch {
          // 监听器失败不影响其它监听器。
        }
      }
    }
  }

  #handleServerRequest(message: JsonRpcMessage): void {
    const id = message.id
    if (id === undefined || id === null) return
    if (message.method === 'ping') {
      this.#safeRespond({ jsonrpc: '2.0', id, result: {} })
      return
    }
    const handler = this.#requestHandler
    if (!handler) {
      this.#safeRespond({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `不支持的方法: ${message.method}` },
      })
      return
    }
    Promise.resolve()
      .then(() => handler(message.method as string, message.params))
      .then((result) => {
        if (result === undefined) {
          this.#safeRespond({
            jsonrpc: '2.0',
            id,
            error: { code: -32601, message: `不支持的方法: ${message.method}` },
          })
          return
        }
        this.#safeRespond({ jsonrpc: '2.0', id, result })
      })
      .catch((error: unknown) => {
        this.#safeRespond({
          jsonrpc: '2.0',
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        })
      })
  }

  #safeRespond(payload: unknown): void {
    try {
      this.#send(payload)
    } catch {
      // 连接已关闭。
    }
  }

  #send(payload: unknown): void {
    const child = this.#child
    if (!child || this.#closed || !child.stdin.writable) {
      throw new JsonRpcError('CLOSED', 'JSON-RPC 连接不可写')
    }
    child.stdin.write(`${JSON.stringify(payload)}\n`)
  }

  #onExit(code: number | null, signal: NodeJS.Signals | null): void {
    this.#closed = true
    const tail = this.#stderr.length > 0 ? `；stderr: ${this.#stderr.at(-1)}` : ''
    const error = new JsonRpcError(
      'SERVER_EXITED',
      `子进程已退出 (code=${String(code)}, signal=${String(signal)})${tail}`,
    )
    for (const pending of this.#pending.values()) pending.reject(error)
    this.#pending.clear()
    if (!this.#closing) {
      this.#options.logger?.warn(`[${this.#name}] ${error.message}`)
    }
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

function killProcessTree(child: ChildProcessWithoutNullStreams): void {
  const pid = child.pid
  if (pid === undefined) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // 已经退出。
    }
  }
}
