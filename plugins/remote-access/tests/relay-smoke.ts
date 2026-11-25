import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'
import { Kernel } from '@sigma-plus/core'
import { createRelayServer } from '../../../apps/relay/src/index.ts'

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const home = await mkdtemp(join(tmpdir(), 'sigma-relay-smoke-'))
const profilePath = join(home, 'relay-profile.json')
const stateFile = join(home, 'remote', 'state.json')

const relay = await createRelayServer({
  host: '127.0.0.1',
  port: 0,
  hostKey: 'relay-smoke-key',
  logger: { info: () => undefined, warn: () => undefined, error: (message) => console.error(message) },
})

let kernel: Kernel | undefined
let socket: WebSocket | undefined

try {
  const profile = {
    plugins: [
      { id: 'workspace', path: join(repoRoot, 'plugins', 'workspace') },
      {
        id: 'provider-mock',
        path: join(repoRoot, 'plugins', 'provider-mock'),
        config: { turns: [{ text: '你好，我是经中转连接的 smoke 测试。' }] },
      },
      { id: 'agent-loop', path: join(repoRoot, 'packages', 'agent-loop') },
      {
        id: 'remote-access',
        path: join(repoRoot, 'plugins', 'remote-access'),
        config: {
          autoStart: true,
          host: '127.0.0.1',
          port: 0,
          relayUrl: relay.url,
          hostKey: 'relay-smoke-key',
        },
      },
    ],
  }
  await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8')

  kernel = await Kernel.create({ projectRoot: repoRoot, homeDir: home, profilePath })
  await kernel.load()

  const state = await waitForRelayState(stateFile)
  console.log(`电脑端已注册中转: hostId=${state.hostId} relay=${state.relayUrl}`)

  const deviceUrl = new URL(relay.url)
  deviceUrl.pathname = '/device'
  deviceUrl.search = `?hostId=${encodeURIComponent(state.hostId)}`
  console.log(`设备经中转连接: ${deviceUrl.toString()}`)

  socket = new WebSocket(deviceUrl)
  const pending = new Map<string, PendingRpc>()
  let deltaText = ''
  let readyResolve: (() => void) | undefined
  let readyReject: ((error: Error) => void) | undefined
  const ready = new Promise<void>((resolveReady, rejectReady) => {
    readyResolve = resolveReady
    readyReject = rejectReady
  })

  socket.on('message', (raw) => {
    let message: unknown
    try {
      message = JSON.parse(raw.toString()) as unknown
    } catch {
      return
    }
    if (!isRecord(message) || typeof message.type !== 'string') return
    if (message.type === 'ready') {
      readyResolve?.()
      return
    }
    if (message.type === 'error') {
      const error = new Error(`${String(message.code ?? 'ERROR')}: ${String(message.message ?? '未知错误')}`)
      readyReject?.(error)
      return
    }
    if (message.type === 'rpcResult') {
      const id = typeof message.id === 'string' ? message.id : ''
      const item = pending.get(id)
      if (!item) return
      pending.delete(id)
      if (message.ok === true) {
        item.resolve(message.result)
        return
      }
      const error = isRecord(message.error) ? message.error : {}
      item.reject(new Error(`${String(error.code ?? 'ERROR')}: ${String(error.message ?? '未知错误')}`))
      return
    }
    if (message.type !== 'event') return
    if (message.topic === 'agent/delta' && isRecord(message.payload)) {
      const delta = message.payload.delta
      if (isRecord(delta) && typeof delta.text === 'string') {
        deltaText += delta.text
        process.stdout.write(delta.text)
      }
    }
  })

  await once(socket, 'open')
  socket.send(JSON.stringify({
    type: 'hello',
    id: 'hello-1',
    token: state.token,
    client: { name: 'relay-smoke', platform: process.platform },
  }))
  await ready
  console.log('\n经中转认证成功')

  const rpc = <T>(method: string, params?: unknown): Promise<T> => new Promise<T>((resolveRpc, rejectRpc) => {
    const id = randomUUID()
    const timer = setTimeout(() => {
      if (!pending.delete(id)) return
      rejectRpc(new Error(`RPC 超时: ${method}`))
    }, 30_000)
    timer.unref()
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer)
        resolveRpc(value as T)
      },
      reject: (error) => {
        clearTimeout(timer)
        rejectRpc(error)
      },
    })
    socket?.send(JSON.stringify({ type: 'rpc', id, method, params }))
  })

  const models = await rpc<Array<Record<string, unknown>>>('models.list')
  const mock = models.find((model) => model.provider === 'mock')
  if (!mock || typeof mock.id !== 'string') throw new Error('mock 模型未注册')

  const result = await rpc<{ sessionId: string; text: string; stopReason: string }>('agent.run', {
    runId: 'relay-smoke-run',
    prompt: '你好',
    provider: 'mock',
    model: mock.id,
    reasoning: 'off',
  })
  if (!result.text.includes('中转')) throw new Error('经中转返回的文本不符合预期')
  if (!deltaText.includes('中转')) throw new Error('经中转没有收到流式增量')
  console.log(`\n经中转运结束: ${result.stopReason} / ${result.sessionId}`)
  console.log('\nRELAY SMOKE OK')
} finally {
  try {
    socket?.close()
  } catch {
    // 关闭失败不影响结论。
  }
  try {
    await kernel?.dispose()
  } catch {
    // 清理失败不覆盖测试错误。
  }
  await relay.close()
  await rm(home, { recursive: true, force: true })
}

async function waitForRelayState(file: string): Promise<{
  token: string
  hostId: string
  relayUrl: string
}> {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    try {
      const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
      if (
        isRecord(parsed)
        && typeof parsed.token === 'string'
        && parsed.token.length > 0
        && typeof parsed.hostId === 'string'
        && parsed.hostId.length > 0
        && typeof parsed.relayUrl === 'string'
        && parsed.relayUrl.length > 0
        && parsed.relayConnected === true
      ) {
        return {
          token: parsed.token,
          hostId: parsed.hostId,
          relayUrl: parsed.relayUrl,
        }
      }
    } catch {
      // 状态文件还没写完，继续等。
    }
    await delay(50)
  }
  throw new Error(`等待中转就绪超时: ${file}`)
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => {
    setTimeout(resolveDelay, ms)
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
