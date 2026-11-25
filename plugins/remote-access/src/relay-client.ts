import { WebSocket } from 'ws'
import type { Logger } from '@sigma-plus/core'
import { ClientSession, type AuthResult, type DispatchContext, type PairOutcome } from './client-session.ts'
import type { RemoteHub } from './hub.ts'
import {
  RELAY_PROTOCOL_VERSION,
  isRecord,
  type DeviceOpenMessage,
  type HostPongMessage,
  type RelayToHostMessage,
} from './relay-protocol.ts'
import { WsTransport } from './transport.ts'

const RECONNECT_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000]
const PING_INTERVAL_MS = 15_000
const PONG_TIMEOUT_MS = 45_000

export interface RelayClientOptions {
  relayUrl: string
  hostId: string
  hostKey: string
  verifyToken: (token: string) => AuthResult | undefined
  hub: RemoteHub
  dispatch: (method: string, params: unknown, context: DispatchContext) => Promise<unknown>
  logger: Logger
  host: { name: string; version: string; platform: string }
  capabilities: string[]
  onPair?: (code: string, client: { name?: string; platform?: string; version?: string }) => Promise<PairOutcome>
  onDeviceSeen?: (deviceId: string) => void
  onAuth?: (client: { name: string; platform: string; connectedAt: string; deviceId?: string }) => void
  onStatus?: (status: RelayStatus) => void
}

export interface RelayStatus {
  enabled: boolean
  url: string
  hostId: string
  connected: boolean
  lastError?: string
}

interface ChannelEntry {
  socket: WebSocket
  session?: ClientSession
}

/** 电脑端主动连中转：控制隧道负责收设备通知，每个设备再开一条透明通道。 */
export class RelayClient {
  readonly #options: RelayClientOptions
  readonly #channels = new Map<string, ChannelEntry>()
  #control: WebSocket | undefined
  #connected = false
  #stopped = false
  #attempt = 0
  #lastError: string | undefined
  #reconnectTimer: NodeJS.Timeout | undefined
  #pingTimer: NodeJS.Timeout | undefined
  #lastPong = 0

  constructor(options: RelayClientOptions) {
    this.#options = options
  }

  start(): void {
    if (this.#stopped) return
    if (this.#control) return
    this.#connect()
  }

  stop(): void {
    this.#stopped = true
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer)
      this.#reconnectTimer = undefined
    }
    if (this.#pingTimer) {
      clearInterval(this.#pingTimer)
      this.#pingTimer = undefined
    }
    const control = this.#control
    this.#control = undefined
    if (control) {
      try {
        control.close(1000, 'relay client stopped')
      } catch {
        // 已关闭的连接忽略。
      }
    }
    this.#closeChannels()
    this.#connected = false
    this.#notify()
  }

  status(): RelayStatus {
    return {
      enabled: true,
      url: this.#options.relayUrl,
      hostId: this.#options.hostId,
      connected: this.#connected,
      ...(this.#lastError ? { lastError: this.#lastError } : {}),
    }
  }

  #notify(): void {
    this.#options.onStatus?.(this.status())
  }

  #connect(): void {
    if (this.#stopped) return
    const url = withPath(this.#options.relayUrl, '/tunnel')
    this.#options.logger.info(`连接中转: ${url}`)
    const socket = new WebSocket(url)
    this.#control = socket

    socket.on('open', () => {
      this.#lastPong = Date.now()
      socket.send(JSON.stringify({
        type: 'host/hello',
        hostId: this.#options.hostId,
        hostKey: this.#options.hostKey,
        protocolVersion: RELAY_PROTOCOL_VERSION,
        host: this.#options.host,
      }))
      this.#pingTimer = setInterval(() => {
        if (Date.now() - this.#lastPong > PONG_TIMEOUT_MS) {
          this.#lastError = '中转心跳超时'
          socket.terminate()
          return
        }
        if (socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'host/ping' }))
        }
      }, PING_INTERVAL_MS)
      this.#pingTimer.unref()
    })

    socket.on('message', (raw) => {
      this.#handleControl(raw.toString())
    })

    socket.on('close', () => {
      this.#handleControlClosed(socket)
    })

    socket.on('error', (error) => {
      this.#lastError = error instanceof Error ? error.message : String(error)
      this.#options.logger.warn('中转连接出错', error)
    })
  }

  #handleControl(text: string): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return
    const message = parsed as unknown as RelayToHostMessage | HostPongMessage

    if (message.type === 'host/ready') {
      this.#connected = true
      this.#attempt = 0
      this.#lastError = undefined
      this.#lastPong = Date.now()
      this.#options.logger.info(`中转已就绪: ${message.hostId}`)
      this.#notify()
      return
    }

    if (message.type === 'host/pong') {
      this.#lastPong = Date.now()
      return
    }

    if (message.type === 'host/ping') {
      const control = this.#control
      if (control?.readyState === WebSocket.OPEN) {
        control.send(JSON.stringify({ type: 'host/pong' }))
      }
      return
    }

    if (message.type === 'host/error') {
      this.#lastError = `${message.code}: ${message.message}`
      this.#options.logger.warn(`中转拒绝: ${this.#lastError}`)
      this.#notify()
      return
    }

    if (message.type === 'device/open') {
      this.#openChannel(message)
    }
  }

  #handleControlClosed(socket: WebSocket): void {
    if (this.#control !== socket) return
    this.#control = undefined
    this.#connected = false
    if (this.#pingTimer) {
      clearInterval(this.#pingTimer)
      this.#pingTimer = undefined
    }
    this.#closeChannels()
    this.#notify()
    if (this.#stopped) return
    const delay = RECONNECT_DELAYS_MS[Math.min(this.#attempt, RECONNECT_DELAYS_MS.length - 1)] ?? 30_000
    this.#attempt += 1
    this.#options.logger.info(`中转断开，${Math.round(delay / 1000)} 秒后重连`)
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = undefined
      this.#connect()
    }, delay)
    this.#reconnectTimer.unref()
  }

  #openChannel(message: DeviceOpenMessage): void {
    const url = withPath(this.#options.relayUrl, '/channel', `token=${encodeURIComponent(message.channelToken)}`)
    const socket = new WebSocket(url)
    const entry: ChannelEntry = { socket }
    this.#channels.set(message.channelId, entry)

    // 传输层先挂上，配对瞬间到达的帧会先缓存，等 ClientSession 接管。
    const transport = new WsTransport(socket, this.#options.logger)

    socket.on('open', () => {
      entry.session = new ClientSession({
        transport,
        verifyToken: this.#options.verifyToken,
        hub: this.#options.hub,
        dispatch: this.#options.dispatch,
        logger: this.#options.logger,
        host: this.#options.host,
        capabilities: this.#options.capabilities,
        ...(this.#options.onPair ? { onPair: this.#options.onPair } : {}),
        ...(this.#options.onDeviceSeen ? { onDeviceSeen: this.#options.onDeviceSeen } : {}),
        ...(this.#options.onAuth ? { onAuth: this.#options.onAuth } : {}),
      })
    })

    socket.on('close', () => {
      entry.session?.dispose()
      this.#channels.delete(message.channelId)
    })

    socket.on('error', (error) => {
      this.#options.logger.warn('中转设备通道出错', error)
    })
  }

  #closeChannels(): void {
    for (const entry of this.#channels.values()) {
      entry.session?.dispose()
      try {
        entry.socket.close(1001, 'control closed')
      } catch {
        // 已关闭的连接忽略。
      }
    }
    this.#channels.clear()
  }
}

function withPath(base: string, path: string, search = ''): string {
  const url = new URL(base)
  url.pathname = path
  url.search = search
  return url.toString()
}
