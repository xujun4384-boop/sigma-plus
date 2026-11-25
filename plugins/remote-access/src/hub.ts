import { randomUUID } from 'node:crypto'
import type { RemoteTransport } from './transport.ts'
import type { EventMessage } from './protocol.ts'

export interface RemoteClient {
  id: string
  transport: RemoteTransport
  name: string
  platform: string
  connectedAt: string
  deviceId?: string
}

const HISTORY_LIMIT = 1000

/** 已认证客户端的集合与事件广播；保留一小段历史供断线续传。 */
export class RemoteHub {
  /** 本次宿主进程的事件流标识：宿主重启后序号会从头开始，客户端据此重置水位。 */
  readonly epoch = randomUUID()
  readonly #clients = new Map<string, RemoteClient>()
  readonly #history: EventMessage[] = []
  #seq = 0

  get size(): number {
    return this.#clients.size
  }

  clients(): RemoteClient[] {
    return [...this.#clients.values()]
  }

  add(input: {
    transport: RemoteTransport
    name: string
    platform: string
    connectedAt: string
    deviceId?: string
  }): RemoteClient {
    const client: RemoteClient = {
      id: randomUUID(),
      transport: input.transport,
      name: input.name,
      platform: input.platform,
      connectedAt: input.connectedAt,
      ...(input.deviceId ? { deviceId: input.deviceId } : {}),
    }
    this.#clients.set(client.id, client)
    return client
  }

  /** 吊销设备时立即断开它当前的连接。 */
  closeDevice(deviceId: string): void {
    for (const client of this.#clients.values()) {
      if (client.deviceId !== deviceId) continue
      client.transport.close(4003, 'device revoked')
      this.#clients.delete(client.id)
    }
  }

  remove(id: string): void {
    this.#clients.delete(id)
  }

  publish(topic: string, payload: unknown): void {
    this.#seq += 1
    const event: EventMessage = {
      type: 'event',
      seq: this.#seq,
      ts: new Date().toISOString(),
      topic,
      payload,
    }
    this.#history.push(event)
    if (this.#history.length > HISTORY_LIMIT) this.#history.splice(0, this.#history.length - HISTORY_LIMIT)
    const text = JSON.stringify(event)
    for (const client of this.#clients.values()) {
      client.transport.send(text)
    }
  }

  /** 只重放客户端明确声明过 lastSeq 的事件；首次连接不补历史。 */
  replay(client: RemoteClient, lastSeq: number): void {
    for (const event of this.#history) {
      if (event.seq <= lastSeq) continue
      client.transport.send(JSON.stringify(event))
    }
  }

  closeAll(reason: string): void {
    for (const client of this.#clients.values()) {
      client.transport.close(1001, reason)
    }
    this.#clients.clear()
  }
}
