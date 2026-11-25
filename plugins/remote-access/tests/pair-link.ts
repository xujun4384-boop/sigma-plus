import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocket } from 'ws'

interface State {
  token?: string
  port?: number
}

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const home = process.env.SIGMA_PLUS_HOME || join(repoRoot, '.sigma-plus')
const stateFile = join(home, 'remote', 'state.json')

const state = JSON.parse(await readFile(stateFile, 'utf8')) as State
if (!state.token || !state.port) {
  throw new Error(`状态文件缺少 token 或 port: ${stateFile}`)
}

const socket = new WebSocket(`ws://127.0.0.1:${state.port}/ws`)
const pending = new Map<string, (message: Record<string, unknown>) => void>()

socket.on('message', (raw) => {
  const message = JSON.parse(raw.toString()) as Record<string, unknown>
  if (message.type === 'ready' || message.type === 'rpcResult') {
    const id = typeof message.id === 'string' ? message.id : ''
    const waiter = pending.get(id)
    if (waiter) {
      pending.delete(id)
      waiter(message)
    }
  }
})

await new Promise<void>((resolveOpen, rejectOpen) => {
  socket.once('open', () => resolveOpen())
  socket.once('error', rejectOpen)
})

const ready = new Promise<Record<string, unknown>>((resolveReady) => {
  pending.set('hello', resolveReady)
})
socket.send(JSON.stringify({
  type: 'hello',
  id: 'hello',
  token: state.token,
  client: { name: 'pair-link', platform: process.platform },
}))
await ready

const result = await new Promise<Record<string, unknown>>((resolveRpc, rejectRpc) => {
  pending.set('pairing', resolveRpc)
  socket.send(JSON.stringify({ type: 'rpc', id: 'pairing', method: 'pairing.create' }))
  setTimeout(() => rejectRpc(new Error('生成配对链接超时')), 10_000).unref()
})
if (result.ok !== true) {
  throw new Error(`生成配对链接失败: ${JSON.stringify(result.error)}`)
}
const payload = (result.result as Record<string, unknown> | undefined)?.payload
if (typeof payload !== 'string') {
  throw new Error('配对结果没有 payload')
}
console.log(`PAIR_LINK=${payload}`)
socket.close()
