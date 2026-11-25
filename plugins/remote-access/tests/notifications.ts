import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { Kernel } from '@sigma-plus/core'

type Message = Record<string, unknown>

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const home = await mkdtemp(join(tmpdir(), 'sigma-remote-notify-'))
const profilePath = join(home, 'notify-profile.json')
const stateFile = join(home, 'remote', 'state.json')

const profile = {
  plugins: [
    { id: 'workspace', path: join(repoRoot, 'plugins', 'workspace') },
    {
      id: 'provider-mock',
      path: join(repoRoot, 'plugins', 'provider-mock'),
      config: { turns: [{ text: '定时任务已执行' }] },
    },
    { id: 'agent-loop', path: join(repoRoot, 'packages', 'agent-loop') },
    { id: 'schedule', path: join(repoRoot, 'plugins', 'schedule') },
    { id: 'remote-access', path: join(repoRoot, 'plugins', 'remote-access'), config: { autoStart: true, host: '127.0.0.1', port: 0 } },
  ],
}

class Client {
  readonly socket: WebSocket
  readonly messages: Message[] = []
  readonly #pending = new Map<string, (value: unknown) => void>()

  constructor(url: string) {
    this.socket = new WebSocket(url)
    this.socket.on('message', (raw) => {
      const message = JSON.parse(raw.toString()) as Message
      this.messages.push(message)
      if (message.type !== 'rpcResult') return
      const id = typeof message.id === 'string' ? message.id : ''
      this.#pending.get(id)?.(message)
      this.#pending.delete(id)
    })
  }

  async open(): Promise<void> {
    if (this.socket.readyState === WebSocket.OPEN) return
    await once(this.socket, 'open')
  }

  send(message: unknown): void {
    this.socket.send(JSON.stringify(message))
  }

  rpc<T>(method: string, params?: unknown): Promise<T> {
    return new Promise<T>((resolveRpc, rejectRpc) => {
      const id = randomUUID()
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        rejectRpc(new Error(`RPC 超时: ${method}`))
      }, 15_000)
      timer.unref()
      this.#pending.set(id, (value) => {
        clearTimeout(timer)
        const message = value as Message
        if (message.ok !== true) {
          const error = message.error as Message | undefined
          rejectRpc(new Error(`${String(error?.code ?? 'ERROR')}: ${String(error?.message ?? '')}`))
          return
        }
        resolveRpc(message.result as T)
      })
      this.send({ type: 'rpc', id, method, params })
    })
  }

  async helloOrPair(token: string, code?: string): Promise<void> {
    const id = randomUUID()
    this.send(code
      ? { type: 'pair', id, code, client: { name: '通知测试机', platform: 'android' } }
      : { type: 'hello', id, token, client: { name: '通知测试机', platform: 'android' } })
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const ready = this.messages.find((item) => item.type === 'ready' || item.type === 'pairResult')
      if (ready) return
      await delay(50)
    }
    throw new Error('等待认证结果超时')
  }

  close(): void {
    try {
      this.socket.close()
    } catch {
      // 已关闭时忽略。
    }
  }
}

const clients: Client[] = []
let kernel: Kernel | undefined

try {
  await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8')
  kernel = await Kernel.create({ projectRoot: repoRoot, homeDir: home, profilePath })
  await kernel.load()

  const state = await waitForState(stateFile)
  const url = `ws://127.0.0.1:${state.port}/ws`

  const host = new Client(url)
  clients.push(host)
  await host.open()
  await host.helloOrPair(state.token)

  const pairing = await host.rpc<{ code: string }>('pairing.create')
  const device = new Client(url)
  clients.push(device)
  await device.open()
  await device.helloOrPair('', pairing.code)
  await delay(300)

  // 一台要提醒、一台静默：验证 notify=false 不入队。
  const soon = new Date(Date.now() + 1_500).toISOString()
  await kernel.rpc.invoke('schedule', 'create', {
    title: '喝水提醒',
    prompt: '起来喝一杯水',
    kind: 'at',
    at: soon,
    targetKind: 'new',
  })
  await kernel.rpc.invoke('schedule', 'create', {
    title: '静默任务',
    prompt: '不需要提醒',
    kind: 'at',
    at: soon,
    targetKind: 'new',
    notify: false,
  })

  console.log('已创建两条定时任务，等待到点…')
  await delay(6_000)

  const pending = await device.rpc<{ items: Array<{ seq: number; title: string; body: string }> }>('notifications.pending')
  if (pending.items.length !== 1) {
    throw new Error(`应该只收到一条提醒，实际 ${pending.items.length} 条: ${JSON.stringify(pending.items)}`)
  }
  const item = pending.items[0]
  if (!item || !item.title.includes('喝水提醒')) throw new Error(`提醒标题不正确: ${item?.title}`)
  if (!item.body.includes('喝一杯水')) throw new Error(`提醒正文不正确: ${item?.body}`)
  console.log(`收到提醒: ${item.title} / ${item.body}`)

  await device.rpc('notifications.ack', { seq: item.seq })
  const after = await device.rpc<{ items: unknown[] }>('notifications.pending')
  if (after.items.length !== 0) throw new Error('确认水位后不应再有未读提醒')
  console.log('确认水位后队列已清空')

  console.log('\nNOTIFICATIONS OK')
} finally {
  for (const client of clients) client.close()
  try {
    await kernel?.dispose()
  } catch {
    // 清理失败不覆盖测试错误。
  }
  await rm(home, { recursive: true, force: true })
}

async function waitForState(file: string): Promise<{ token: string; port: number }> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8')) as { token?: string; port?: number }
      if (parsed.token && parsed.port) return { token: parsed.token, port: parsed.port }
    } catch {
      // 状态文件还没写完。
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
