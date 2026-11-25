import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocket, WebSocketServer, type RawData } from 'ws'
import {
  RELAY_ERROR,
  RELAY_PROTOCOL_VERSION,
  isRecord,
  readString,
  type HostHelloMessage,
  type HostPongMessage,
  type RelayToHostMessage,
} from '../../../plugins/remote-access/src/relay-protocol.ts'
import { tokenMatches } from '../../../plugins/remote-access/src/token.ts'

const ALIVE: unique symbol = Symbol('sigma.relay.alive')
type AliveSocket = WebSocket & { [ALIVE]?: boolean }

const HEARTBEAT_MS = 15_000
const HOST_AUTH_TIMEOUT_MS = 5_000
const CHANNEL_TIMEOUT_MS = 10_000
const BUFFER_LIMIT = 64

export interface RelayLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export interface RelayServerOptions {
  host?: string
  port?: number
  hostKey: string
  maxDevicesPerHost?: number
  maxFrameBytes?: number
  logger?: RelayLogger
}

export interface RelayServerHandle {
  url: string
  port: number
  close(): Promise<void>
}

interface BufferedFrame {
  data: RawData
  isBinary: boolean
}

interface DeviceEntry {
  id: string
  host: HostEntry
  socket: WebSocket
  token: string
  paired?: WebSocket
  buffer: BufferedFrame[]
  timer?: NodeJS.Timeout
  closed: boolean
}

interface HostEntry {
  hostId: string
  socket: WebSocket
  devices: Set<DeviceEntry>
  connectedAt: string
}

const DEFAULT_LOGGER: RelayLogger = {
  info: (message) => console.log(`[relay] ${message}`),
  warn: (message) => console.warn(`[relay] ${message}`),
  error: (message) => console.error(`[relay] ${message}`),
}

/**
 * 中转服务：电脑端主动注册，设备连接后与电脑端建立一条透明通道。
 * 业务帧不解析，只做认证、配对、限流与转发。
 */
export async function createRelayServer(options: RelayServerOptions): Promise<RelayServerHandle> {
  const logger = options.logger ?? DEFAULT_LOGGER
  const maxDevices = options.maxDevicesPerHost ?? 8
  // 通道里流动的是原样业务帧：sessions.read 可能把整段会话历史一次性回给设备，
  // 上限必须覆盖这类单帧回包，否则 ws 会以 1009 关闭通道，设备侧表现为连接被断开。
  const maxFrameBytes = options.maxFrameBytes ?? 32 * 1024 * 1024
  const hosts = new Map<string, HostEntry>()
  const channels = new Map<string, DeviceEntry>()
  const sockets = new Set<AliveSocket>()

  const http: Server = createServer((request, response) => {
    try {
      const url = new URL(request.url ?? '/', 'http://localhost')
      if (url.pathname === '/healthz') {
        response.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        response.end(JSON.stringify({
          ok: true,
          hosts: hosts.size,
          devices: [...hosts.values()].reduce((sum, host) => sum + host.devices.size, 0),
          protocolVersion: RELAY_PROTOCOL_VERSION,
        }))
        return
      }
      response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      response.end('not found')
    } catch {
      response.writeHead(400)
      response.end()
    }
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: maxFrameBytes })

  http.on('upgrade', (request, socket, head) => {
    let url: URL
    try {
      url = new URL(request.url ?? '/', 'http://localhost')
    } catch {
      socket.destroy()
      return
    }
    if (url.pathname === '/tunnel') {
      upgrade(socket, request, head, (ws) => handleHost(ws))
      return
    }
    if (url.pathname === '/device') {
      upgrade(socket, request, head, (ws) => handleDevice(ws, url))
      return
    }
    if (url.pathname === '/channel') {
      upgrade(socket, request, head, (ws) => handleChannel(ws, url))
      return
    }
    socket.destroy()
  })

  function upgrade(
    socket: Duplex,
    request: Parameters<WebSocketServer['handleUpgrade']>[0],
    head: Buffer,
    handler: (ws: WebSocket) => void,
  ): void {
    wss.handleUpgrade(request, socket, head, (ws) => {
      const alive = ws as AliveSocket
      alive[ALIVE] = true
      sockets.add(alive)
      ws.on('pong', () => {
        alive[ALIVE] = true
      })
      ws.on('close', () => {
        sockets.delete(alive)
      })
      handler(ws)
    })
  }

  function handleHost(ws: WebSocket): void {
    let entry: HostEntry | undefined
    const authTimer = setTimeout(() => {
      if (entry) return
      send(ws, {
        type: 'host/error',
        code: RELAY_ERROR.unauthorized,
        message: '主机认证超时',
      })
      ws.close(4001, 'host auth timeout')
    }, HOST_AUTH_TIMEOUT_MS)
    authTimer.unref()

    ws.on('message', (raw) => {
      if (entry) {
        handleHostControl(entry, raw)
        return
      }

      let parsed: unknown
      try {
        parsed = JSON.parse(raw.toString()) as unknown
      } catch {
        ws.close(4001, 'bad hello')
        return
      }
      if (!isRecord(parsed) || parsed.type !== 'host/hello') {
        ws.close(4001, 'hello required')
        return
      }
      const hello = parsed as unknown as HostHelloMessage
      const hostId = readString(hello.hostId)
      const hostKey = readString(hello.hostKey)
      if (!hostId || !hostKey || !tokenMatches(options.hostKey, hostKey)) {
        send(ws, {
          type: 'host/error',
          code: RELAY_ERROR.unauthorized,
          message: '主机密钥不匹配',
        })
        ws.close(4001, 'unauthorized')
        return
      }
      if (hello.protocolVersion !== RELAY_PROTOCOL_VERSION) {
        send(ws, {
          type: 'host/error',
          code: RELAY_ERROR.badRequest,
          message: `协议版本不匹配: ${String(hello.protocolVersion)}`,
        })
        ws.close(4002, 'protocol mismatch')
        return
      }

      clearTimeout(authTimer)
      const previous = hosts.get(hostId)
      if (previous) {
        logger.warn(`主机重连，关闭旧连接: ${hostId}`)
        closeHost(previous)
      }
      entry = {
        hostId,
        socket: ws,
        devices: new Set(),
        connectedAt: new Date().toISOString(),
      }
      hosts.set(hostId, entry)
      send(ws, {
        type: 'host/ready',
        hostId,
        protocolVersion: RELAY_PROTOCOL_VERSION,
      })
      logger.info(`主机已连接: ${hostId}`)
    })

    ws.on('close', () => {
      clearTimeout(authTimer)
      if (!entry) return
      logger.info(`主机已断开: ${entry.hostId}`)
      closeHost(entry)
    })
    ws.on('error', () => {
      // close 事件负责清理。
    })
  }

  function handleHostControl(entry: HostEntry, raw: RawData): void {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.toString()) as unknown
    } catch {
      return
    }
    if (!isRecord(parsed) || typeof parsed.type !== 'string') return
    if (parsed.type === 'host/ping') {
      send(entry.socket, { type: 'host/pong' } satisfies HostPongMessage)
    }
    // 其它消息由电脑端与设备之间的通道直接传输，中转不解析。
  }

  function handleDevice(ws: WebSocket, url: URL): void {
    const hostId = url.searchParams.get('hostId')
    if (!hostId) {
      send(ws, { type: 'error', code: RELAY_ERROR.badRequest, message: '缺少 hostId' })
      ws.close(4000, 'missing hostId')
      return
    }
    const host = hosts.get(hostId)
    if (!host) {
      send(ws, { type: 'error', code: RELAY_ERROR.hostOffline, message: '电脑端不在线' })
      ws.close(4004, 'host offline')
      return
    }
    if (host.devices.size >= maxDevices) {
      send(ws, { type: 'error', code: RELAY_ERROR.tooManyDevices, message: '设备数量超过上限' })
      ws.close(4003, 'too many devices')
      return
    }

    const token = randomBytes(24).toString('base64url')
    const device: DeviceEntry = {
      id: randomUUID(),
      host,
      socket: ws,
      token,
      buffer: [],
      closed: false,
    }
    host.devices.add(device)
    channels.set(token, device)

    device.timer = setTimeout(() => {
      if (device.paired || device.closed) return
      send(ws, { type: 'error', code: RELAY_ERROR.channelTimeout, message: '电脑端未建立通道' })
      cleanupDevice(device)
    }, CHANNEL_TIMEOUT_MS)
    device.timer.unref()

    const open: RelayToHostMessage = {
      type: 'device/open',
      channelId: device.id,
      channelToken: token,
      protocolVersion: RELAY_PROTOCOL_VERSION,
    }
    send(host.socket, open)
    logger.info(`设备已连接，等待电脑端建通道: ${hostId}`)

    ws.on('message', (raw, isBinary) => {
      if (device.paired) {
        if (device.paired.readyState === WebSocket.OPEN) device.paired.send(raw, { binary: isBinary })
        return
      }
      device.buffer.push({ data: raw, isBinary })
      if (device.buffer.length > BUFFER_LIMIT) device.buffer.shift()
    })
    ws.on('close', () => cleanupDevice(device))
    ws.on('error', () => cleanupDevice(device))
  }

  function handleChannel(ws: WebSocket, url: URL): void {
    const token = url.searchParams.get('token')
    if (!token) {
      ws.close(4000, 'missing token')
      return
    }
    const device = channels.get(token)
    if (!device || device.closed || device.paired) {
      ws.close(4004, 'channel not found')
      return
    }
    channels.delete(token)
    device.paired = ws
    if (device.timer) {
      clearTimeout(device.timer)
      device.timer = undefined
    }

    for (const frame of device.buffer) {
      if (ws.readyState === WebSocket.OPEN) ws.send(frame.data, { binary: frame.isBinary })
    }
    device.buffer = []

    ws.on('message', (raw, isBinary) => {
      if (device.socket.readyState === WebSocket.OPEN) device.socket.send(raw, { binary: isBinary })
    })
    ws.on('close', () => cleanupDevice(device))
    ws.on('error', () => cleanupDevice(device))
    logger.info(`设备通道已建立: ${device.host.hostId}`)
  }

  function cleanupDevice(device: DeviceEntry): void {
    if (device.closed) return
    device.closed = true
    if (device.timer) {
      clearTimeout(device.timer)
      device.timer = undefined
    }
    device.host.devices.delete(device)
    channels.delete(device.token)
    const paired = device.paired
    device.paired = undefined
    if (paired && paired.readyState === WebSocket.OPEN) {
      try {
        paired.close(1000, 'device closed')
      } catch {
        // 已关闭的连接忽略。
      }
    }
    if (device.socket.readyState === WebSocket.OPEN) {
      try {
        device.socket.close(1000, 'device closed')
      } catch {
        // 已关闭的连接忽略。
      }
    }
  }

  function closeHost(host: HostEntry): void {
    hosts.delete(host.hostId)
    for (const device of [...host.devices]) cleanupDevice(device)
    if (host.socket.readyState === WebSocket.OPEN) {
      try {
        host.socket.close(1001, 'host closed')
      } catch {
        // 已关闭的连接忽略。
      }
    }
  }

  const heartbeat = setInterval(() => {
    for (const socket of sockets) {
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
  heartbeat.unref()

  const port = options.port ?? 8787
  const host = options.host ?? '0.0.0.0'
  await new Promise<void>((resolveListen, rejectListen) => {
    const onError = (error: Error): void => {
      http.off('listening', onListening)
      rejectListen(error)
    }
    const onListening = (): void => {
      http.off('error', onError)
      resolveListen()
    }
    http.once('error', onError)
    http.once('listening', onListening)
    http.listen(port, host)
  })
  const address = http.address()
  const actualPort = typeof address === 'object' && address !== null ? address.port : port
  const url = `ws://${host === '0.0.0.0' ? '127.0.0.1' : host}:${actualPort}`
  logger.info(`中转已启动: ${url}`)

  return {
    url,
    port: actualPort,
    close: async () => {
      clearInterval(heartbeat)
      for (const hostEntry of [...hosts.values()]) closeHost(hostEntry)
      for (const socket of sockets) {
        try {
          socket.close(1001, 'relay stopping')
        } catch {
          // 已关闭的连接忽略。
        }
      }
      sockets.clear()
      await new Promise<void>((resolveClose) => {
        wss.close(() => resolveClose())
      })
      await new Promise<void>((resolveClose) => {
        http.close(() => resolveClose())
        http.closeAllConnections()
      })
    },
  }
}

type OutgoingRelayMessage =
  | RelayToHostMessage
  | HostPongMessage
  | { type: 'error'; code: string; message: string }

function send(ws: WebSocket, message: OutgoingRelayMessage): void {
  if (ws.readyState !== WebSocket.OPEN) return
  try {
    ws.send(JSON.stringify(message))
  } catch {
    // 发送失败由 close 清理。
  }
}
