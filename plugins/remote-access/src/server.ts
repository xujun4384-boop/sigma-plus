import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer } from 'ws'
import type { Logger } from '@sigma-plus/core'
import { ClientSession, type AuthResult, type DispatchContext, type PairOutcome } from './client-session.ts'
import type { RemoteHub } from './hub.ts'
import { PROTOCOL_VERSION } from './protocol.ts'
import { WsTransport } from './transport.ts'

const ALIVE: unique symbol = Symbol('sigma.remote.alive')
type AliveSocket = WebSocket & { [ALIVE]?: boolean }

const HEARTBEAT_MS = 15_000

export interface RemoteServerOptions {
  host: string
  port: number
  verifyToken: (token: string) => AuthResult | undefined
  hub: RemoteHub
  dispatch: (method: string, params: unknown, context: DispatchContext) => Promise<unknown>
  logger: Logger
  hostInfo: { name: string; version: string; platform: string }
  capabilities: string[]
  onPair?: (code: string, client: { name?: string; platform?: string; version?: string }) => Promise<PairOutcome>
  onDeviceSeen?: (deviceId: string) => void
  onAuth?: (client: { name: string; platform: string; connectedAt: string; deviceId?: string }) => void
}

export interface RemoteServerHandle {
  host: string
  port: number
}

/** 本地/局域网 WebSocket 网关：只负责传输与心跳，认证和 RPC 交给 ClientSession。 */
export class RemoteServer {
  readonly #options: RemoteServerOptions
  readonly #wss: WebSocketServer
  readonly #sockets = new Set<AliveSocket>()
  #http: Server | undefined
  #heartbeat: NodeJS.Timeout | undefined
  #port = 0
  #running = false

  constructor(options: RemoteServerOptions) {
    this.#options = options
    this.#wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 })
  }

  get running(): boolean {
    return this.#running
  }

  get port(): number {
    return this.#port
  }

  get host(): string {
    return this.#options.host
  }

  async start(): Promise<RemoteServerHandle> {
    if (this.#running) return { host: this.host, port: this.#port }

    const http = createServer((request, response) => {
      try {
        const url = new URL(request.url ?? '/', 'http://localhost')
        if (url.pathname === '/healthz') {
          response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
          response.end(JSON.stringify({ ok: true, name: 'sigma-remote', protocolVersion: PROTOCOL_VERSION }))
          return
        }
        response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
        response.end('not found')
      } catch {
        response.writeHead(400)
        response.end()
      }
    })

    http.on('upgrade', (request, socket, head) => {
      this.#upgrade(request, socket, head)
    })

    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        http.off('listening', onListening)
        reject(error)
      }
      const onListening = (): void => {
        http.off('error', onError)
        resolve()
      }
      http.once('error', onError)
      http.once('listening', onListening)
      http.listen(this.#options.port, this.#options.host)
    })

    const address = http.address()
    this.#port = typeof address === 'object' && address !== null ? address.port : this.#options.port
    this.#http = http
    this.#running = true

    this.#heartbeat = setInterval(() => {
      for (const socket of this.#sockets) {
        if (socket[ALIVE] === false) {
          socket.terminate()
          continue
        }
        socket[ALIVE] = false
        try {
          socket.ping()
        } catch {
          socket.terminate()
        }
      }
    }, HEARTBEAT_MS)
    this.#heartbeat.unref()

    this.#options.logger.info(
      `远程访问网关已启动: ws://${displayHost(this.#options.host)}:${this.#port}/ws`,
    )
    return { host: this.host, port: this.#port }
  }

  async stop(): Promise<void> {
    if (!this.#running) return
    if (this.#heartbeat) {
      clearInterval(this.#heartbeat)
      this.#heartbeat = undefined
    }
    this.#options.hub.closeAll('server stopping')
    for (const socket of this.#sockets) {
      try {
        socket.close(1001, 'server stopping')
      } catch {
        // 已关闭的连接忽略。
      }
    }
    this.#sockets.clear()
    await new Promise<void>((resolve) => {
      this.#wss.close(() => resolve())
    })
    const http = this.#http
    this.#http = undefined
    this.#running = false
    if (!http) return
    await new Promise<void>((resolve) => {
      http.close(() => resolve())
      http.closeAllConnections()
    })
  }

  #upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname = ''
    try {
      pathname = new URL(request.url ?? '/', 'http://localhost').pathname
    } catch {
      socket.destroy()
      return
    }
    if (pathname !== '/ws') {
      socket.destroy()
      return
    }
    this.#wss.handleUpgrade(request, socket, head, (ws) => {
      this.#handleConnection(ws)
    })
  }

  #handleConnection(ws: WebSocket): void {
    const socket = ws as AliveSocket
    socket[ALIVE] = true
    this.#sockets.add(socket)
    ws.on('pong', () => {
      socket[ALIVE] = true
    })

    const transport = new WsTransport(ws, this.#options.logger)
    const session = new ClientSession({
      transport,
      verifyToken: this.#options.verifyToken,
      hub: this.#options.hub,
      dispatch: this.#options.dispatch,
      logger: this.#options.logger,
      host: this.#options.hostInfo,
      capabilities: this.#options.capabilities,
      ...(this.#options.onPair ? { onPair: this.#options.onPair } : {}),
      ...(this.#options.onDeviceSeen ? { onDeviceSeen: this.#options.onDeviceSeen } : {}),
      ...(this.#options.onAuth ? { onAuth: this.#options.onAuth } : {}),
    })

    ws.on('close', () => {
      this.#sockets.delete(socket)
      session.dispose()
    })
    ws.on('error', () => {
      session.dispose()
    })
  }
}

function displayHost(host: string): string {
  return host === '0.0.0.0' ? '127.0.0.1' : host
}
