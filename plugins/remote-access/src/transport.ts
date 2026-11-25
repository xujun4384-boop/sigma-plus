import type { Logger } from '@sigma-plus/core'
import { WebSocket } from 'ws'

/** 客户端会话只需要这些能力；本地 WS 与中转通道都实现同一份。 */
export interface RemoteTransport {
  readonly isOpen: boolean
  send(text: string): void
  close(code?: number, reason?: string): void
  onMessage(listener: (text: string) => void): void
  onClose(listener: () => void): void
  onError(listener: (error: Error) => void): void
}

/**
 * 把 ws（服务端或客户端）包装成传输层。
 * 在会话挂上监听器之前到达的消息先缓存，避免中转通道配对瞬间丢帧。
 */
export class WsTransport implements RemoteTransport {
  readonly #ws: WebSocket
  readonly #logger: Logger | undefined
  readonly #messageListeners = new Set<(text: string) => void>()
  readonly #closeListeners = new Set<() => void>()
  readonly #errorListeners = new Set<(error: Error) => void>()
  #pending: string[] = []
  #closed = false

  constructor(ws: WebSocket, logger?: Logger) {
    this.#ws = ws
    this.#logger = logger

    ws.on('message', (raw) => {
      const text = raw.toString()
      if (this.#messageListeners.size === 0) {
        this.#pending.push(text)
        if (this.#pending.length > 64) this.#pending.shift()
        return
      }
      for (const listener of [...this.#messageListeners]) listener(text)
    })

    ws.on('close', () => {
      this.#closed = true
      this.#pending = []
      for (const listener of [...this.#closeListeners]) listener()
    })

    ws.on('error', (error) => {
      const normalized = error instanceof Error ? error : new Error(String(error))
      if (this.#errorListeners.size === 0) {
        this.#logger?.warn('远程连接出错', normalized)
        return
      }
      for (const listener of [...this.#errorListeners]) listener(normalized)
    })
  }

  get isOpen(): boolean {
    return !this.#closed && this.#ws.readyState === WebSocket.OPEN
  }

  send(text: string): void {
    if (!this.isOpen) return
    try {
      this.#ws.send(text)
    } catch (error) {
      this.#logger?.warn('远程发送失败', error)
    }
  }

  close(code = 1000, reason = ''): void {
    if (this.#closed) return
    try {
      this.#ws.close(code, reason)
    } catch {
      // 已关闭的连接忽略。
    }
  }

  onMessage(listener: (text: string) => void): void {
    this.#messageListeners.add(listener)
    if (this.#pending.length === 0) return
    const pending = this.#pending
    this.#pending = []
    for (const text of pending) listener(text)
  }

  onClose(listener: () => void): void {
    if (this.#closed) {
      listener()
      return
    }
    this.#closeListeners.add(listener)
  }

  onError(listener: (error: Error) => void): void {
    this.#errorListeners.add(listener)
  }
}
