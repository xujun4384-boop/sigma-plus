import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { Kernel } from '@sigma-plus/core'

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

type Message = Record<string, unknown>
type Predicate = (message: Message) => boolean

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const home = await mkdtemp(join(tmpdir(), 'sigma-remote-pairing-'))
const profilePath = join(home, 'pairing-profile.json')
const stateFile = join(home, 'remote', 'state.json')

const profile = {
  plugins: [
    { id: 'workspace', path: join(repoRoot, 'plugins', 'workspace') },
    {
      id: 'provider-mock',
      path: join(repoRoot, 'plugins', 'provider-mock'),
      config: { turns: [{ text: '配对测试回复' }] },
    },
    { id: 'agent-loop', path: join(repoRoot, 'packages', 'agent-loop') },
    {
      id: 'remote-access',
      path: join(repoRoot, 'plugins', 'remote-access'),
      config: { autoStart: true, host: '127.0.0.1', port: 0, hostName: '配对测试主机' },
    },
  ],
}

class Client {
  readonly socket: WebSocket
  readonly messages: Message[] = []
  readonly #pending = new Map<string, PendingRpc>()
  readonly #waiters: Array<{ predicate: Predicate; resolve: (message: Message) => void; timer: NodeJS.Timeout }> = []

  constructor(url: string) {
    this.socket = new WebSocket(url)
    this.socket.on('message', (raw) => {
      let message: unknown
      try {
        message = JSON.parse(raw.toString()) as unknown
      } catch {
        return
      }
      if (!isRecord(message) || typeof message.type !== 'string') return
      this.messages.push(message)
      if (message.type === 'rpcResult') {
        const id = typeof message.id === 'string' ? message.id : ''
        const item = this.#pending.get(id)
        if (item) {
          this.#pending.delete(id)
          if (message.ok === true) item.resolve(message.result)
          else {
            const error = isRecord(message.error) ? message.error : {}
            item.reject(new Error(`${String(error.code ?? 'ERROR')}: ${String(error.message ?? '未知错误')}`))
          }
        }
      }
      for (let index = this.#waiters.length - 1; index >= 0; index -= 1) {
        const waiter = this.#waiters[index]
        if (!waiter || !waiter.predicate(message)) continue
        clearTimeout(waiter.timer)
        this.#waiters.splice(index, 1)
        waiter.resolve(message)
      }
    })
  }

  async open(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return
    await once(this.socket, 'open')
  }

  close(): void {
    try {
      this.socket.close()
    } catch {
      // 已关闭的连接忽略。
    }
  }

  send(message: unknown): void {
    this.socket.send(JSON.stringify(message))
  }

  waitFor(predicate: Predicate, timeoutMs = 5_000): Promise<Message> {
    const existing = this.messages.find(predicate)
    if (existing) return Promise.resolve(existing)
    return new Promise<Message>((resolveWait, rejectWait) => {
      const timer = setTimeout(() => {
        const index = this.#waiters.findIndex((item) => item.timer === timer)
        if (index >= 0) this.#waiters.splice(index, 1)
        rejectWait(new Error('等待消息超时'))
      }, timeoutMs)
      timer.unref()
      this.#waiters.push({ predicate, resolve: resolveWait, timer })
    })
  }

  async hello(token: string): Promise<void> {
    this.send({
      type: 'hello',
      id: `hello-${randomUUID()}`,
      token,
      client: { name: 'pairing-test', platform: 'windows' },
    })
    const message = await Promise.race([
      this.waitFor((item) => item.type === 'ready'),
      this.waitFor((item) => item.type === 'error'),
    ])
    if (message.type !== 'ready') {
      throw new Error(`认证失败: ${String(message.code ?? 'ERROR')}: ${String(message.message ?? '')}`)
    }
  }

  async pair(code: string): Promise<Message & { deviceId: string; deviceToken: string }> {
    this.send({
      type: 'pair',
      id: `pair-${randomUUID()}`,
      code,
      client: { name: 'Android 测试机', platform: 'android', version: '0.0.1' },
    })
    const result = await this.waitFor((item) => item.type === 'pairResult')
    if (result.ok !== true) {
      const error = isRecord(result.error) ? result.error : {}
      throw new Error(`配对失败: ${String(error.code ?? 'ERROR')}: ${String(error.message ?? '')}`)
    }
    if (typeof result.deviceId !== 'string' || typeof result.deviceToken !== 'string') {
      throw new Error('配对结果缺少 deviceId 或 deviceToken')
    }
    await this.waitFor((item) => item.type === 'ready')
    return result as Message & { deviceId: string; deviceToken: string }
  }

  rpc<T>(method: string, params?: unknown): Promise<T> {
    return new Promise<T>((resolveRpc, rejectRpc) => {
      const id = randomUUID()
      const timer = setTimeout(() => {
        if (!this.#pending.delete(id)) return
        rejectRpc(new Error(`RPC 超时: ${method}`))
      }, 10_000)
      timer.unref()
      this.#pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer)
          resolveRpc(value as T)
        },
        reject: (error) => {
          clearTimeout(timer)
          rejectRpc(error)
        },
      })
      this.send({ type: 'rpc', id, method, params })
    })
  }

  waitForClose(timeoutMs = 5_000): Promise<void> {
    return new Promise<void>((resolveClose, rejectClose) => {
      if (this.socket.readyState === WebSocket.CLOSED) {
        resolveClose()
        return
      }
      const timer = setTimeout(() => rejectClose(new Error('等待连接关闭超时')), timeoutMs)
      timer.unref()
      this.socket.once('close', () => {
        clearTimeout(timer)
        resolveClose()
      })
    })
  }
}

let kernel: Kernel | undefined
const clients: Client[] = []

try {
  await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8')
  kernel = await Kernel.create({ projectRoot: repoRoot, homeDir: home, profilePath })
  await kernel.load()

  const state = await waitForState(stateFile)
  const url = `ws://127.0.0.1:${state.port}/ws`
  console.log(`连接到 ${url}`)

  const host = new Client(url)
  clients.push(host)
  await host.open()
  await host.hello(state.token)
  console.log('电脑端认证成功')

  const pairing = await host.rpc<{ code: string; payload: string; hostName: string }>('pairing.create')
  if (!pairing.code || !pairing.payload.startsWith('sigma-remote://pair?')) {
    throw new Error('配对码格式不正确')
  }
  if (pairing.hostName !== '配对测试主机') {
    throw new Error(`配对信息里的电脑名不正确: ${pairing.hostName}`)
  }
  const params = new URLSearchParams(pairing.payload.split('?')[1] ?? '')
  if (params.get('name') !== '配对测试主机') {
    throw new Error(`二维码没有携带电脑名: ${pairing.payload}`)
  }
  console.log(`配对码: ${pairing.code}`)
  console.log(`二维码内容: ${pairing.payload}`)

  const device = new Client(url)
  clients.push(device)
  await device.open()
  const paired = await device.pair(pairing.code)
  console.log(`配对成功: ${paired.deviceId}`)

  const ready = device.messages.find((item) => item.type === 'ready')
  const readyHost = ready && isRecord(ready.host) ? ready.host : {}
  if (readyHost.name !== '配对测试主机') {
    throw new Error(`ready 帧里的电脑名不正确: ${String(readyHost.name)}`)
  }

  const models = await device.rpc<Array<Record<string, unknown>>>('models.list')
  console.log(`设备可读模型数: ${models.length}`)

  let denied = false
  try {
    await device.rpc('pairing.devices')
  } catch (error) {
    denied = error instanceof Error && error.message.includes('UNAUTHORIZED')
  }
  if (!denied) throw new Error('设备令牌不应该有管理权限')
  console.log('设备令牌管理权限已拒绝')

  const devices = await host.rpc<{ items: Array<{ id: string; name: string; revoked: boolean }> }>('pairing.devices')
  const listed = devices.items.find((item) => item.id === paired.deviceId)
  if (!listed) throw new Error('设备列表没有返回刚配对的设备')
  console.log(`设备列表命中: ${listed.name}`)

  const reuse = new Client(url)
  clients.push(reuse)
  await reuse.open()
  let reusedRejected = false
  try {
    await reuse.pair(pairing.code)
  } catch {
    reusedRejected = true
  }
  if (!reusedRejected) throw new Error('配对码应该只能使用一次')
  console.log('配对码一次性校验通过')

  await host.rpc('pairing.revoke', { id: paired.deviceId })
  await device.waitForClose()
  console.log('设备已吊销并断开')

  const revoked = new Client(url)
  clients.push(revoked)
  await revoked.open()
  let revokedRejected = false
  try {
    await revoked.hello(paired.deviceToken)
  } catch {
    revokedRejected = true
  }
  if (!revokedRejected) throw new Error('已吊销的设备令牌仍然可以连接')
  console.log('已吊销令牌拒绝连接')

  console.log('\nPAIRING OK')
} finally {
  for (const client of clients) client.close()
  try {
    await kernel?.dispose()
  } catch {
    // 内核清理失败不覆盖测试错误。
  }
  await rm(home, { recursive: true, force: true })
}

async function waitForState(file: string): Promise<{ token: string; port: number }> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (
        isRecord(parsed)
        && typeof parsed.token === 'string'
        && parsed.token.length > 0
        && typeof parsed.port === 'number'
        && parsed.port > 0
      ) {
        return { token: parsed.token, port: parsed.port }
      }
    } catch {
      // 状态文件还没写完，继续等。
    }
    await delay(50)
  }
  throw new Error(`等待网关状态超时: ${file}`)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, ms)
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
