import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const STATE_VERSION = 1

export interface RemoteDevice {
  id: string
  name: string
  platform?: string
  /** 只保存令牌哈希，不保存设备令牌明文。 */
  tokenHash: string
  createdAt: string
  lastSeenAt?: string
  revoked?: boolean
}

export interface RemoteState {
  version: number
  token: string
  /** 这台电脑在中转上的稳定标识。 */
  hostId: string
  relayUrl: string
  relayConnected: boolean
  createdAt: string
  updatedAt: string
  host: string
  port: number
  devices: RemoteDevice[]
}

/** 远程访问的本地状态：令牌、实际监听地址与设备记录。 */
export class RemoteStateStore {
  readonly #file: string
  #state: RemoteState
  /** 串行写入：网关启动与中转状态可能同时更新，不能抢同一个临时文件。 */
  #queue: Promise<void> = Promise.resolve()

  constructor(file: string) {
    this.#file = file
    const now = new Date().toISOString()
    this.#state = {
      version: STATE_VERSION,
      token: createToken(),
      hostId: createHostId(),
      relayUrl: '',
      relayConnected: false,
      createdAt: now,
      updatedAt: now,
      host: '127.0.0.1',
      port: 0,
      devices: [],
    }
  }

  get file(): string {
    return this.#file
  }

  get state(): RemoteState {
    return this.#state
  }

  get token(): string {
    return this.#state.token
  }

  async load(): Promise<RemoteState> {
    let text: string
    try {
      text = await readFile(this.#file, 'utf8')
    } catch {
      await this.save()
      return this.state
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      await this.save()
      return this.state
    }

    if (!isRecord(parsed)) {
      await this.save()
      return this.state
    }

    const token = typeof parsed.token === 'string' && parsed.token.length >= 16
      ? parsed.token
      : this.#state.token
    const createdAt = typeof parsed.createdAt === 'string' ? parsed.createdAt : this.#state.createdAt
    const updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString()
    const host = typeof parsed.host === 'string' && parsed.host ? parsed.host : '127.0.0.1'
    const port = typeof parsed.port === 'number' && Number.isInteger(parsed.port) && parsed.port >= 0
      ? parsed.port
      : 0

    this.#state = {
      version: STATE_VERSION,
      token,
      hostId: typeof parsed.hostId === 'string' && parsed.hostId ? parsed.hostId : createHostId(),
      relayUrl: typeof parsed.relayUrl === 'string' ? parsed.relayUrl : '',
      relayConnected: false,
      createdAt,
      updatedAt,
      host,
      port,
      devices: readDevices(parsed.devices),
    }
    await this.save()
    return this.state
  }

  async setRelay(relayUrl: string, connected: boolean): Promise<void> {
    this.#state.relayUrl = relayUrl
    this.#state.relayConnected = connected
    this.#state.updatedAt = new Date().toISOString()
    await this.save()
  }

  async setEndpoint(host: string, port: number): Promise<void> {
    this.#state.host = host
    this.#state.port = port
    this.#state.updatedAt = new Date().toISOString()
    await this.save()
  }

  /** 生成一次性返回的设备令牌，只把哈希写进状态文件。 */
  async createDevice(input: { name: string; platform?: string }): Promise<{ device: RemoteDevice; token: string }> {
    const token = randomBytes(32).toString('base64url')
    const now = new Date().toISOString()
    const device: RemoteDevice = {
      id: randomUUID(),
      name: input.name.trim() || 'Android 设备',
      ...(input.platform ? { platform: input.platform } : {}),
      tokenHash: hashToken(token),
      createdAt: now,
    }
    this.#state.devices.push(device)
    this.#state.updatedAt = now
    await this.save()
    return { device, token }
  }

  findDeviceByToken(token: string): RemoteDevice | undefined {
    if (!token) return undefined
    const hash = hashToken(token)
    return this.#state.devices.find((device) => (
      device.revoked !== true
      && device.tokenHash.length > 0
      && tokenHashMatches(device.tokenHash, hash)
    ))
  }

  async touchDevice(id: string): Promise<void> {
    const device = this.#state.devices.find((item) => item.id === id)
    if (!device) return
    device.lastSeenAt = new Date().toISOString()
    this.#state.updatedAt = device.lastSeenAt
    await this.save()
  }

  async revokeDevice(id: string): Promise<boolean> {
    const device = this.#state.devices.find((item) => item.id === id)
    if (!device || device.revoked === true) return false
    device.revoked = true
    this.#state.updatedAt = new Date().toISOString()
    await this.save()
    return true
  }

  devices(): RemoteDevice[] {
    return this.#state.devices.map((device) => ({ ...device }))
  }

  async save(): Promise<void> {
    const run = async (): Promise<void> => {
      await mkdir(dirname(this.#file), { recursive: true })
      const temp = `${this.#file}.tmp`
      await writeFile(temp, `${JSON.stringify(this.#state, null, 2)}\n`, 'utf8')
      await rename(temp, this.#file)
    }
    const next = this.#queue.then(run, run)
    this.#queue = next.catch(() => undefined)
    return next
  }
}

function createToken(): string {
  return randomBytes(32).toString('base64url')
}

function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex')
}

function tokenHashMatches(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(actual, 'utf8')
  if (left.length === 0 || left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

function createHostId(): string {
  return randomBytes(12).toString('hex')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readDevices(value: unknown): RemoteDevice[] {
  if (!Array.isArray(value)) return []
  const devices: RemoteDevice[] = []
  for (const row of value) {
    if (!isRecord(row)) continue
    const id = typeof row.id === 'string' ? row.id : ''
    const name = typeof row.name === 'string' ? row.name : ''
    const createdAt = typeof row.createdAt === 'string' ? row.createdAt : ''
    if (!id || !createdAt) continue
    devices.push({
      id,
      name,
      ...(typeof row.platform === 'string' && row.platform ? { platform: row.platform } : {}),
      tokenHash: typeof row.tokenHash === 'string' ? row.tokenHash : '',
      createdAt,
      ...(typeof row.lastSeenAt === 'string' ? { lastSeenAt: row.lastSeenAt } : {}),
      ...(row.revoked === true ? { revoked: true } : {}),
    })
  }
  return devices
}
