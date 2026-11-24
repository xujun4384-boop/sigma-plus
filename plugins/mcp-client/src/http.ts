import type { Logger } from '@sigma-plus/core'
import { errorTextOf, readSse } from '@sigma-plus/core'
import { McpError } from './errors.ts'
import type { RpcNotificationListener, RpcRequestOptions, RpcSubscription, RpcTransport } from './transport.ts'

/**
 * 远程 MCP server 的两种传输：
 * - `http`：Streamable HTTP（单端点 POST，响应可为 JSON 或 SSE 流）
 * - `sse`：旧版 HTTP+SSE（GET 拿 endpoint，POST 消息，响应回到流上）
 *
 * 两者共用同一套 JSON-RPC 请求表与通知分发，差异只是「消息怎么发、回应从哪来」。
 */

export type McpHttpMode = 'http' | 'sse'

export interface McpHttpConfig {
  id: string
  url: string
  mode: McpHttpMode
  headers?: Record<string, string>
  timeoutMs?: number
}

interface JsonRpcMessage {
  jsonrpc?: string
  id?: number | string | null
  method?: string
  params?: unknown
  result?: unknown
  error?: { code?: number | string; message?: string; data?: unknown }
}

interface PendingRequest {
  resolve(value: unknown): void
  reject(error: unknown): void
  abort(): void
}

const DEFAULT_TIMEOUT_MS = 120_000
const STREAM_READY_TIMEOUT_MS = 30_000

export class McpHttpTransport implements RpcTransport {
  static async start(config: McpHttpConfig, logger: Logger): Promise<McpHttpTransport> {
    const transport = new McpHttpTransport(config, logger)
    if (config.mode === 'sse') {
      try {
        await transport.#openStream()
      } catch (error) {
        await transport.close()
        throw error
      }
    }
    return transport
  }

  readonly #config: McpHttpConfig
  readonly #logger: Logger
  readonly #pending = new Map<number | string, PendingRequest>()
  readonly #listeners = new Set<RpcNotificationListener>()
  #nextId = 1
  #closed = false
  #sessionId: string | undefined
  #endpoint: string | undefined
  #streamController: AbortController | undefined
  #streamFailure: McpError | undefined
  #resolveStreamReady: (() => void) | undefined
  #rejectStreamReady: ((error: unknown) => void) | undefined
  #streamReady = false

  private constructor(config: McpHttpConfig, logger: Logger) {
    this.#config = config
    this.#logger = logger
  }

  request<T>(method: string, params: unknown, options: RpcRequestOptions = {}): Promise<T> {
    const failure = this.#unavailable()
    if (failure) return Promise.reject(failure)

    const id = this.#nextId++
    const timeoutMs = options.timeoutMs ?? this.#timeout()
    // Streamable HTTP 的响应挂在本次 POST 的流上：请求结束后要主动断开，
    // 避免 server 长时间保持连接。SSE 模式的流是共享的，不能跟着请求一起断。
    const controller = this.#config.mode === 'http' ? new AbortController() : undefined
    const signal = mergeSignals(options.signal, controller?.signal)

    return new Promise<T>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const settle = (fn: () => void): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        options.signal?.removeEventListener('abort', onAbort)
        this.#pending.delete(id)
        controller?.abort()
        fn()
      }

      const onAbort = (): void => {
        void this.#post({
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: id, reason: 'cancelled' },
        }).catch(() => undefined)
        settle(() => reject(new McpError('CANCELLED', `请求已取消: ${method}`)))
      }

      // timeoutMs <= 0 表示不设超时，由取消信号或连接关闭来结束。
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          settle(() => reject(new McpError('TIMEOUT', `请求超时: ${method} (${timeoutMs}ms)`)))
        }, timeoutMs)
      }

      if (options.signal?.aborted) {
        settle(() => reject(new McpError('CANCELLED', `请求已取消: ${method}`)))
        return
      }
      options.signal?.addEventListener('abort', onAbort, { once: true })

      this.#pending.set(id, {
        resolve: (value) => settle(() => resolve(value as T)),
        reject: (error) => settle(() => reject(error)),
        abort: () => controller?.abort(),
      })

      void this.#post({ jsonrpc: '2.0', id, method, params }, signal).catch((error: unknown) => {
        if (controller?.signal.aborted) return
        settle(() => reject(error))
      })
    })
  }

  notify(method: string, params: unknown): void {
    const failure = this.#unavailable()
    if (failure) throw failure
    void this.#post({ jsonrpc: '2.0', method, params }).catch((error: unknown) => {
      this.#logger.warn(`发送 MCP 通知失败: ${method}`, error)
    })
  }

  onNotification(listener: RpcNotificationListener): RpcSubscription {
    this.#listeners.add(listener)
    return {
      dispose: () => {
        this.#listeners.delete(listener)
      },
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    this.#streamController?.abort()

    const error = new McpError('CLOSED', 'MCP 连接已关闭')
    for (const pending of [...this.#pending.values()]) pending.reject(error)
    this.#pending.clear()

    if (this.#config.mode === 'http' && this.#sessionId) {
      try {
        await fetch(this.#config.url, { method: 'DELETE', headers: this.#headers() })
      } catch {
        // 结束会话是尽力而为。
      }
    }
  }

  async #openStream(): Promise<void> {
    const controller = new AbortController()
    this.#streamController = controller

    const ready = new Promise<void>((resolve, reject) => {
      this.#resolveStreamReady = resolve
      this.#rejectStreamReady = reject
    })
    const timer = setTimeout(() => {
      this.#failStream(new McpError('TIMEOUT', `等待 SSE endpoint 超时（${STREAM_READY_TIMEOUT_MS}ms）`))
    }, STREAM_READY_TIMEOUT_MS)

    try {
      const response = await fetch(this.#config.url, {
        method: 'GET',
        headers: this.#headers({ accept: 'text/event-stream' }),
        signal: controller.signal,
      })
      this.#captureSession(response)
      if (!response.ok) {
        throw new McpError(
          `HTTP_${response.status}`,
          `SSE 连接失败（${response.status}）：${errorTextOf(await safeText(response))}`,
        )
      }
      void this.#consume(response).catch((error: unknown) => {
        this.#failStream(transportError(error))
      })
      await ready
    } finally {
      clearTimeout(timer)
    }
  }

  async #post(message: JsonRpcMessage, signal?: AbortSignal): Promise<void> {
    const failure = this.#unavailable()
    if (failure) throw failure
    if (this.#config.mode === 'sse' && !this.#endpoint) {
      throw new McpError('NOT_READY', 'SSE 通道尚未就绪')
    }

    const response = await fetch(this.#config.mode === 'sse' ? (this.#endpoint as string) : this.#config.url, {
      method: 'POST',
      headers: this.#headers({
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      }),
      body: JSON.stringify(message),
      ...(signal ? { signal } : {}),
    })
    this.#captureSession(response)

    if (!response.ok) {
      const detail = errorTextOf(await safeText(response))
      throw new McpError(`HTTP_${response.status}`, `MCP 请求失败（${response.status}）${detail ? `：${detail}` : ''}`)
    }

    const contentType = response.headers.get('content-type') ?? ''
    if (contentType.includes('text/event-stream')) {
      await this.#consume(response)
      return
    }

    const text = await response.text()
    if (!text.trim()) return
    this.#handlePayload(text)
  }

  /** 持续读取 SSE 流：分发通知、请求响应，并处理旧版协议的 endpoint 事件。 */
  async #consume(response: Response): Promise<void> {
    const signal = this.#streamController?.signal
    try {
      for await (const event of readSse(response)) {
        if (!event.data) continue
        if (event.event === 'endpoint') {
          this.#endpoint = new URL(event.data, this.#config.url).toString()
          this.#markStreamReady()
          continue
        }
        this.#handlePayload(event.data)
      }
      // 只有旧版 SSE 的长连接断开才意味着传输失效；
      // Streamable HTTP 的响应流在请求返回后结束是正常现象。
      if (this.#config.mode === 'sse' && !this.#closed && !signal?.aborted) {
        this.#failStream(new McpError('CLOSED', 'SSE 连接已结束'))
      }
    } catch (error) {
      if (this.#closed || signal?.aborted) return
      // Streamable HTTP 的响应流在请求返回后会被主动断开，属正常结束。
      const name = (error as { name?: string } | undefined)?.name
      if (name === 'AbortError') return
      throw error
    }
  }

  #handlePayload(payload: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch {
      this.#logger.debug(`忽略非 JSON 的 MCP 响应: ${payload.slice(0, 200)}`)
      return
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) this.#handleMessage(item as JsonRpcMessage)
      return
    }
    this.#handleMessage(parsed as JsonRpcMessage)
  }

  #handleMessage(message: JsonRpcMessage): void {
    if (message.id !== undefined && message.id !== null) {
      if (message.method) {
        this.#respond(message.id, message.method)
        return
      }
      const pending = this.#pending.get(message.id)
      if (!pending) return
      if (message.error) {
        pending.reject(new McpError(
          String(message.error.code ?? 'RPC_ERROR'),
          message.error.message ?? 'MCP 调用失败',
          { data: message.error.data },
        ))
      } else {
        pending.resolve(message.result)
      }
      return
    }

    if (!message.method) return
    for (const listener of [...this.#listeners]) {
      try {
        listener(message.method, message.params)
      } catch {
        // 监听器失败不应影响其它监听器。
      }
    }
  }

  #respond(id: number | string, method: string): void {
    const payload: JsonRpcMessage = method === 'ping'
      ? { jsonrpc: '2.0', id, result: {} }
      : { jsonrpc: '2.0', id, error: { code: -32601, message: `不支持的方法: ${method}` } }
    void this.#post(payload).catch((error: unknown) => {
      this.#logger.warn(`回复 MCP server 请求失败: ${method}`, error)
    })
  }

  #headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = { ...(this.#config.headers ?? {}), ...extra }
    if (this.#sessionId) headers['mcp-session-id'] = this.#sessionId
    return headers
  }

  #captureSession(response: Response): void {
    const sessionId = response.headers.get('mcp-session-id')
    if (sessionId) this.#sessionId = sessionId
  }

  #markStreamReady(): void {
    if (this.#streamReady) return
    this.#streamReady = true
    this.#resolveStreamReady?.()
  }

  #failStream(error: McpError): void {
    if (this.#streamFailure === undefined) this.#streamFailure = error
    if (!this.#streamReady) {
      this.#streamReady = true
      this.#rejectStreamReady?.(error)
    }
    const pending = [...this.#pending.values()]
    for (const item of pending) item.reject(error)
    this.#pending.clear()
  }

  #unavailable(): McpError | undefined {
    if (this.#closed) return new McpError('CLOSED', 'MCP 连接已关闭')
    return this.#streamFailure
  }

  #timeout(): number {
    return this.#config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }
}

function mergeSignals(a: AbortSignal | undefined, b: AbortSignal | undefined): AbortSignal | undefined {
  if (!a) return b
  if (!b) return a
  return AbortSignal.any([a, b])
}

function transportError(error: unknown): McpError {
  if (error instanceof McpError) return error
  return new McpError(
    'TRANSPORT',
    `MCP 传输失败：${error instanceof Error ? error.message : String(error)}`,
    { cause: error },
  )
}

async function safeText(response: Response): Promise<string> {
  try {
    return await response.text()
  } catch {
    return ''
  }
}
