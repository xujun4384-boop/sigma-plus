import { randomUUID } from 'node:crypto'
import type { Logger } from '@sigma-plus/core'
import { errorCode, errorMessage } from './errors.ts'
import type { RemoteClient, RemoteHub } from './hub.ts'
import {
  ERROR_CODE,
  PROTOCOL_VERSION,
  isRecord,
  readString,
  type ClientInfo,
  type PairResultMessage,
  type ReadyMessage,
  type RpcResultMessage,
  type ServerMessage,
} from './protocol.ts'
import type { RemoteTransport } from './transport.ts'

export interface AuthResult {
  name: string
  platform: string
  deviceId?: string
  /** 只有电脑端主令牌拥有管理权限。 */
  host?: boolean
}

export interface PairOutcome {
  deviceId: string
  deviceToken: string
  name: string
  platform: string
}

export interface DispatchContext {
  deviceId?: string
  host: boolean
}

export interface ClientSessionOptions {
  transport: RemoteTransport
  verifyToken: (token: string) => AuthResult | undefined
  hub: RemoteHub
  dispatch: (method: string, params: unknown, context: DispatchContext) => Promise<unknown>
  logger: Logger
  host: { name: string; version: string; platform: string }
  capabilities: string[]
  onPair?: (code: string, client: ClientInfo) => Promise<PairOutcome>
  onDeviceSeen?: (deviceId: string) => void
  onAuth?: (client: { name: string; platform: string; connectedAt: string; deviceId?: string }) => void
  authTimeoutMs?: number
}

const DEFAULT_AUTH_TIMEOUT_MS = 10_000

/**
 * 一个远程客户端连接：认证、RPC 分发与事件订阅。
 * 本地 WS 和中转通道都复用它，业务逻辑只写一份。
 */
export class ClientSession {
  readonly #options: ClientSessionOptions
  #authed = false
  #auth: AuthResult | undefined
  #client: RemoteClient | undefined
  #disposed = false
  #authTimer: NodeJS.Timeout | undefined

  constructor(options: ClientSessionOptions) {
    this.#options = options

    this.#authTimer = setTimeout(() => {
      if (this.#authed || this.#disposed) return
      this.#fail(ERROR_CODE.unauthorized, '认证超时', 4001)
    }, options.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS)
    this.#authTimer.unref()

    options.transport.onMessage((text) => {
      void this.#handle(text).catch((error) => {
        options.logger.warn('处理远程消息失败', error)
        this.#send({
          type: 'error',
          code: ERROR_CODE.internal,
          message: errorMessage(error),
        })
      })
    })
    options.transport.onClose(() => this.dispose())
    options.transport.onError((error) => {
      options.logger.warn('远程连接出错', error)
      this.dispose()
    })
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    if (this.#authTimer !== undefined) {
      clearTimeout(this.#authTimer)
      this.#authTimer = undefined
    }
    if (this.#client) {
      this.#options.hub.remove(this.#client.id)
      this.#client = undefined
    }
  }

  #send(message: ServerMessage): void {
    if (this.#disposed) return
    this.#options.transport.send(JSON.stringify(message))
  }

  #fail(code: string, message: string, closeCode: number): void {
    this.#send({ type: 'error', code, message })
    this.#options.transport.close(closeCode, message)
    this.dispose()
  }

  #authenticate(auth: AuthResult, message: Record<string, unknown>): void {
    this.#authed = true
    this.#auth = auth
    if (this.#authTimer !== undefined) {
      clearTimeout(this.#authTimer)
      this.#authTimer = undefined
    }

    const connectedAt = new Date().toISOString()
    const client = this.#options.hub.add({
      transport: this.#options.transport,
      name: auth.name,
      platform: auth.platform,
      connectedAt,
      ...(auth.deviceId ? { deviceId: auth.deviceId } : {}),
    })
    this.#client = client

    const id = typeof message.id === 'string' && message.id ? message.id : randomUUID()
    const ready: ReadyMessage = {
      type: 'ready',
      id,
      protocolVersion: PROTOCOL_VERSION,
      epoch: this.#options.hub.epoch,
      host: this.#options.host,
      capabilities: this.#options.capabilities,
    }
    this.#send(ready)
    if (typeof message.lastSeq === 'number' && Number.isFinite(message.lastSeq)) {
      this.#options.hub.replay(client, Math.max(0, Math.trunc(message.lastSeq)))
    }
    if (auth.deviceId) this.#options.onDeviceSeen?.(auth.deviceId)
    this.#options.onAuth?.({
      name: auth.name,
      platform: auth.platform,
      connectedAt,
      ...(auth.deviceId ? { deviceId: auth.deviceId } : {}),
    })
  }

  async #handlePair(message: Record<string, unknown>): Promise<void> {
    const id = typeof message.id === 'string' && message.id ? message.id : randomUUID()
    const fail = (code: string, text: string): void => {
      this.#send({
        type: 'pairResult',
        id,
        ok: false,
        error: { code, message: text },
      } satisfies PairResultMessage)
    }

    if (!this.#options.onPair) {
      fail(ERROR_CODE.unauthorized, '设备配对未开启')
      return
    }

    const code = typeof message.code === 'string' ? message.code : ''
    if (!code) {
      fail(ERROR_CODE.badRequest, '缺少配对码')
      return
    }

    const info = isRecord(message.client) ? message.client : {}
    const name = readString(info.name)
    const platform = readString(info.platform)
    const version = readString(info.version)
    const clientInfo: ClientInfo = {
      ...(name ? { name } : {}),
      ...(platform ? { platform } : {}),
      ...(version ? { version } : {}),
    }

    try {
      const outcome = await this.#options.onPair(code, clientInfo)
      this.#send({
        type: 'pairResult',
        id,
        ok: true,
        deviceId: outcome.deviceId,
        deviceToken: outcome.deviceToken,
        host: this.#options.host,
        protocolVersion: PROTOCOL_VERSION,
      } satisfies PairResultMessage)
      this.#authenticate({
        name: outcome.name,
        platform: outcome.platform,
        deviceId: outcome.deviceId,
      }, { id })
    } catch (error) {
      fail(errorCode(error), errorMessage(error))
    }
  }

  async #handle(text: string): Promise<void> {
    if (this.#disposed) return

    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      this.#send({ type: 'error', code: ERROR_CODE.badRequest, message: '消息不是合法 JSON' })
      return
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') {
      this.#send({ type: 'error', code: ERROR_CODE.badRequest, message: '缺少消息类型' })
      return
    }

    if (!this.#authed) {
      if (parsed.type === 'pair') {
        await this.#handlePair(parsed)
        return
      }
      if (parsed.type !== 'hello') {
        this.#fail(ERROR_CODE.unauthorized, '请先发送 hello 或 pair', 4001)
        return
      }
      const token = typeof parsed.token === 'string' ? parsed.token : ''
      const auth = this.#options.verifyToken(token)
      if (!auth) {
        this.#fail(ERROR_CODE.unauthorized, '令牌不匹配', 4001)
        return
      }
      this.#authenticate(auth, parsed)
      return
    }

    if (parsed.type === 'ping') {
      this.#send({
        type: 'pong',
        ...(typeof parsed.id === 'string' ? { id: parsed.id } : {}),
      })
      return
    }

    if (parsed.type === 'pong') return

    if (parsed.type !== 'rpc') {
      this.#send({ type: 'error', code: ERROR_CODE.badRequest, message: `未知消息类型: ${parsed.type}` })
      return
    }

    const id = typeof parsed.id === 'string' && parsed.id ? parsed.id : randomUUID()
    const method = typeof parsed.method === 'string' ? parsed.method : ''
    if (!method) {
      this.#send({
        type: 'rpcResult',
        id,
        ok: false,
        error: { code: ERROR_CODE.badRequest, message: '缺少 method' },
      } satisfies RpcResultMessage)
      return
    }

    try {
      const result = await this.#options.dispatch(method, parsed.params, {
        ...(this.#auth?.deviceId ? { deviceId: this.#auth.deviceId } : {}),
        host: this.#auth?.host === true,
      })
      this.#send({ type: 'rpcResult', id, ok: true, result } satisfies RpcResultMessage)
    } catch (error) {
      this.#send({
        type: 'rpcResult',
        id,
        ok: false,
        error: { code: errorCode(error), message: errorMessage(error) },
      } satisfies RpcResultMessage)
    }
  }
}
