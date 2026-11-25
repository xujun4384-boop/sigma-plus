import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { WebSocket } from 'ws'

interface PendingRpc {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

interface Selection {
  provider?: string
  model?: string
  reasoning?: string
}

interface ConnectionState {
  token: string
  port: number
  hostId: string
  relayUrl: string
  relayConnected: boolean
}

const home = process.env.SIGMA_PLUS_HOME
  ? resolve(process.env.SIGMA_PLUS_HOME)
  : resolve(process.cwd(), '.sigma-plus')
const stateFile = join(home, 'remote', 'state.json')
const uiStateFile = join(home, 'ui-state.json')
const prompt = process.argv.slice(2).join(' ').trim() || '用一句话介绍你自己'

const state = await readState(stateFile)
const selection = await readSelection(uiStateFile)
const mode = process.env.SIGMA_REMOTE_MODE === 'relay' ? 'relay' : 'direct'
const socketUrl = resolveSocketUrl(state, mode)
console.log(`连接 ${socketUrl}`)

const socket = new WebSocket(socketUrl)
const pending = new Map<string, PendingRpc>()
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
  if (topic === 'agent/delta' && isRecord(message.payload)) {
    const delta = message.payload.delta
    if (isRecord(delta) && typeof delta.text === 'string') process.stdout.write(delta.text)
    return
  }
  if (topic === 'agent/event' && isRecord(message.payload)) {
    const event = message.payload.event
    if (isRecord(event) && typeof event.type === 'string') console.log(`\n[event] ${event.type}`)
    return
  }
  if (topic === 'approval/request' && isRecord(message.payload)) {
    console.log(`\n[审批] ${String(message.payload.title ?? '')} ${String(message.payload.detail ?? '')}`)
    return
  }
  if (topic === 'question/request' && isRecord(message.payload)) {
    console.log(`\n[提问] ${String(message.payload.id ?? '')}`)
  }
})

await once(socket, 'open')
socket.send(JSON.stringify({
  type: 'hello',
  id: 'hello-1',
  token: state.token,
  client: { name: 'desktop-cli', platform: process.platform },
}))
await ready
console.log(`已连接 ${home}`)

const rpc = <T>(method: string, params?: unknown): Promise<T> => new Promise<T>((resolveRpc, rejectRpc) => {
  const id = randomUUID()
  const timer = setTimeout(() => {
    if (!pending.delete(id)) return
    rejectRpc(new Error(`RPC 超时: ${method}`))
  }, 120_000)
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
  socket.send(JSON.stringify({ type: 'rpc', id, method, params }))
})

const models = await rpc<Array<Record<string, unknown>>>('models.list')
console.log('可用模型:', models.map((model) => `${String(model.provider)}/${String(model.id)}`).join(', ') || '(无)')
const chosen = models.find((model) => (
  model.provider === (process.env.SIGMA_REMOTE_PROVIDER ?? selection.provider)
  && model.id === (process.env.SIGMA_REMOTE_MODEL ?? selection.model)
)) ?? models[0]
if (!chosen || typeof chosen.provider !== 'string' || typeof chosen.id !== 'string') {
  throw new Error('没有可用模型；请先在 Plus 设置里配置模型')
}

const sessions = await rpc<{ total: number }>('sessions.list', {})
console.log(`当前会话数: ${sessions.total}`)

const result = await rpc<{
  sessionId: string
  text: string
  stopReason: string
  failure?: unknown
}>('agent.run', {
  runId: randomUUID(),
  prompt,
  provider: chosen.provider,
  model: chosen.id,
  ...(process.env.SIGMA_REMOTE_REASONING ?? selection.reasoning
    ? { reasoning: process.env.SIGMA_REMOTE_REASONING ?? selection.reasoning }
    : {}),
})

console.log(`\n运行结束: ${result.stopReason}`)
console.log(`会话: ${result.sessionId}`)
console.log(result.text)
if (result.failure) console.error('失败信息:', result.failure)

socket.close()

async function readState(file: string): Promise<ConnectionState> {
  let parsed: unknown
  try {
    parsed = JSON.parse(await readFile(file, 'utf8')) as unknown
  } catch {
    throw new Error(`找不到远程访问状态文件: ${file}\n请先启动 Sigma Plus，并确认 remote-access 插件已启用`)
  }
  if (!isRecord(parsed) || typeof parsed.token !== 'string' || parsed.token.length === 0) {
    throw new Error(`状态文件不完整: ${file}`)
  }
  return {
    token: parsed.token,
    port: typeof parsed.port === 'number' ? parsed.port : 0,
    hostId: typeof parsed.hostId === 'string' ? parsed.hostId : '',
    relayUrl: typeof parsed.relayUrl === 'string' ? parsed.relayUrl : '',
    relayConnected: parsed.relayConnected === true,
  }
}

function resolveSocketUrl(state: ConnectionState, mode: 'direct' | 'relay'): string {
  if (mode === 'relay') {
    if (!state.relayUrl || !state.hostId) {
      throw new Error('状态文件缺少中转地址或 hostId；请先在插件配置中设置 relayUrl 与 hostKey')
    }
    if (!state.relayConnected) {
      console.warn('警告：状态文件显示中转尚未连接，连接可能失败')
    }
    const url = new URL(state.relayUrl)
    url.pathname = '/device'
    url.search = `?hostId=${encodeURIComponent(state.hostId)}`
    return url.toString()
  }
  if (state.port <= 0) throw new Error('本地网关端口未就绪')
  return `ws://127.0.0.1:${state.port}/ws`
}

async function readSelection(file: string): Promise<Selection> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!isRecord(parsed) || !isRecord(parsed.llmSelection)) return {}
    const selection = parsed.llmSelection
    return {
      ...(typeof selection.provider === 'string' ? { provider: selection.provider } : {}),
      ...(typeof selection.model === 'string' ? { model: selection.model } : {}),
      ...(typeof selection.reasoning === 'string' ? { reasoning: selection.reasoning } : {}),
    }
  } catch {
    return {}
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
