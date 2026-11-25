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
if (!state.token || !state.port) throw new Error('状态文件缺少 token 或 port')

const socket = new WebSocket(`ws://127.0.0.1:${state.port}/ws`)
const pending = new Map<string, (message: Record<string, unknown>) => void>()
socket.on('message', (raw) => {
  const message = JSON.parse(raw.toString()) as Record<string, unknown>
  const id = typeof message.id === 'string' ? message.id : ''
  const waiter = pending.get(id)
  if (waiter) {
    pending.delete(id)
    waiter(message)
  }
})

await new Promise<void>((resolveOpen, rejectOpen) => {
  socket.once('open', () => resolveOpen())
  socket.once('error', rejectOpen)
})

const ready = new Promise<Record<string, unknown>>((resolveReady) => pending.set('hello', resolveReady))
socket.send(JSON.stringify({
  type: 'hello',
  id: 'hello',
  token: state.token,
  client: { name: 'pair-revoke', platform: process.platform },
}))
await ready

const list = await new Promise<Record<string, unknown>>((resolveRpc, rejectRpc) => {
  pending.set('list', resolveRpc)
  socket.send(JSON.stringify({ type: 'rpc', id: 'list', method: 'pairing.devices' }))
  setTimeout(() => rejectRpc(new Error('读取设备超时')), 10_000).unref()
})
const items = (list.result as { items?: Array<{ id?: string; name?: string; revoked?: boolean }> } | undefined)?.items ?? []
let revoked = 0
for (const device of items) {
  if (!device.id || device.revoked) continue
  const result = await new Promise<Record<string, unknown>>((resolveRpc, rejectRpc) => {
    const id = `revoke-${device.id}`
    pending.set(id, resolveRpc)
    socket.send(JSON.stringify({ type: 'rpc', id, method: 'pairing.revoke', params: { id: device.id } }))
    setTimeout(() => rejectRpc(new Error('吊销设备超时')), 10_000).unref()
  })
  if (result.ok === true) {
    revoked += 1
    console.log(`REVOKED=${device.id}`)
  }
}
console.log(`REVOKED_COUNT=${revoked}`)
socket.close()
