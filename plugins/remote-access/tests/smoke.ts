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

interface ObservedEvent {
  topic: string
  payload: unknown
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const home = await mkdtemp(join(tmpdir(), 'sigma-remote-smoke-'))
const profilePath = join(home, 'smoke-profile.json')
const stateFile = join(home, 'remote', 'state.json')

const profile = {
  plugins: [
    { id: 'workspace', path: join(repoRoot, 'plugins', 'workspace') },
    {
      id: 'provider-mock',
      path: join(repoRoot, 'plugins', 'provider-mock'),
      config: {
        turns: [
          {
            reasoning: '先确认远程链路是否可用。',
            text: '你好，我是远程 smoke 测试。',
          },
        ],
      },
    },
    { id: 'agent-loop', path: join(repoRoot, 'packages', 'agent-loop') },
    { id: 'llm-selection', path: join(repoRoot, 'plugins', 'llm-selection') },
    {
      id: 'remote-access',
      path: join(repoRoot, 'plugins', 'remote-access'),
      config: { autoStart: true, host: '127.0.0.1', port: 0 },
    },
  ],
}

let kernel: Kernel | undefined
let socket: WebSocket | undefined

try {
  await writeFile(profilePath, `${JSON.stringify(profile, null, 2)}\n`, 'utf8')

  kernel = await Kernel.create({ projectRoot: repoRoot, homeDir: home, profilePath })
  await kernel.load()

  const state = await waitForState(stateFile)
  console.log(`连接到 ws://127.0.0.1:${state.port}/ws`)

  socket = new WebSocket(`ws://127.0.0.1:${state.port}/ws`)
  const pending = new Map<string, PendingRpc>()
  const observed: ObservedEvent[] = []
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
      console.error('服务端错误:', error.message)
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
    const topic = typeof message.topic === 'string' ? message.topic : ''
    observed.push({ topic, payload: message.payload })
    if (topic === 'agent/delta' && isRecord(message.payload)) {
      const delta = message.payload.delta
      if (isRecord(delta) && typeof delta.text === 'string') {
        deltaText += delta.text
        process.stdout.write(delta.text)
      }
    }
    if (topic === 'agent/event' && isRecord(message.payload)) {
      const event = message.payload.event
      if (isRecord(event) && typeof event.type === 'string') {
        console.log(`\n[event] ${event.type}`)
      }
    }
  })

  await once(socket, 'open')
  socket.send(JSON.stringify({
    type: 'hello',
    id: 'hello-1',
    token: state.token,
    client: { name: 'smoke', platform: process.platform },
  }))
  await ready
  console.log('认证成功')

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
  console.log('模型:', models.map((model) => `${String(model.provider)}/${String(model.id)}`).join(', '))
  const mock = models.find((model) => model.provider === 'mock')
  if (!mock || typeof mock.id !== 'string') throw new Error('mock 模型未注册')

  // 全局模型选择：手机端可读写，并广播给所有在线端。
  const initialSelection = await rpc<Record<string, unknown> | null>('models.selection')
  if (initialSelection !== null) throw new Error('初始全局模型选择应为空')
  const savedSelection = await rpc<Record<string, unknown>>('models.setSelection', {
    provider: 'mock',
    model: mock.id,
    reasoning: 'off',
  })
  if (savedSelection.provider !== 'mock' || savedSelection.model !== mock.id) {
    throw new Error('写入全局模型选择失败')
  }
  const readBack = await rpc<Record<string, unknown> | null>('models.selection')
  if (readBack?.provider !== 'mock' || readBack?.model !== mock.id || readBack?.reasoning !== 'off') {
    throw new Error('读取全局模型选择不符合预期')
  }
  await new Promise((resolveDelay) => setTimeout(resolveDelay, 100))
  if (!observed.some((event) => event.topic === 'llm/selection')) {
    throw new Error('没有收到全局模型选择广播')
  }

  const before = await rpc<{ total: number }>('sessions.list', {})
  console.log(`运行前会话数: ${before.total}`)

  // 不传模型路由：普通会话应自动使用全局模型选择。
  const result = await rpc<{
    runId: string
    sessionId: string
    text: string
    stopReason: string
  }>('agent.run', {
    runId: 'smoke-run',
    prompt: '你好',
  })

  console.log('\n运行结果:', result.stopReason, result.text)
  if (!result.text.includes('远程 smoke')) throw new Error('返回文本不符合预期')
  if (!deltaText.includes('远程')) throw new Error('没有收到流式增量')

  const after = await rpc<{ items: Array<{ id: string; title: string }>; total: number }>('sessions.list', {})
  const session = after.items.find((item) => item.id === result.sessionId)
  if (!session) throw new Error('新会话没有出现在会话列表')
  console.log(`会话列表命中: ${session.id} / ${session.title}`)

  const detail = await rpc<{ id: string; events: unknown[] }>('sessions.read', {
    sessionId: result.sessionId,
  })
  if (detail.events.length === 0) throw new Error('会话事件为空')
  console.log(`会话事件数: ${detail.events.length}`)

  const finishedRuns = await rpc<Array<{ runId: string }>>('agent.active')
  if (finishedRuns.some((run) => run.runId === result.runId)) throw new Error('已完成的 run 仍在活动列表')
  const observedStates = observed.filter((event) => event.topic === 'agent/state')
  if (!observedStates.some((event) => JSON.stringify(event.payload).includes('smoke-run'))) {
    throw new Error('没有收到共享运行状态')
  }

  // 桌面与手机共用 AgentBridge：桌面订阅必须看到手机 run，且能取消它。
  const sharedEvents: Array<Record<string, unknown>> = []
  const offShared = kernel.events.on('remote-access/agent', (payload) => {
    if (isRecord(payload)) sharedEvents.push(payload)
  })
  await kernel.rpc.invoke('remote-access', 'agent.subscribe', { subscribe: true })
  await rpc('agent.run', {
    runId: 'observed-run',
    prompt: '再跑一次',
  })
  offShared.dispose()
  if (!sharedEvents.some((event) => event.kind === 'event' && event.runId === 'observed-run')) {
    throw new Error('桌面没有观察到远程 run 的实时事件')
  }
  if (!sharedEvents.some((event) => event.kind === 'delta' && event.runId === 'observed-run')) {
    throw new Error('桌面没有观察到远程 run 的流式增量')
  }
  console.log('共享运行状态与桌面观察远程流验证通过')

  const topics = new Map<string, number>()
  for (const event of observed) topics.set(event.topic, (topics.get(event.topic) ?? 0) + 1)
  console.log('收到事件:', [...topics.entries()].map(([topic, count]) => `${topic}=${count}`).join(', '))

  console.log('\nSMOKE OK')
} finally {
  try {
    socket?.close()
  } catch {
    // 关闭失败不影响测试结论。
  }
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
