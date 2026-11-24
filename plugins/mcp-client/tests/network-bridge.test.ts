import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import WebSocket from 'ws'

interface RpcResponse {
  id?: number
  result?: {
    content?: Array<{ type?: string; text?: string; data?: string; mimeType?: string }>
    isError?: boolean
    tools?: Array<{ name?: string }>
    serverInfo?: { name?: string }
  }
  error?: { message?: string }
}

interface CommandRecord {
  action: string
  params: Record<string, unknown>
}

function startServer(port: number): {
  request(method: string, params?: unknown): Promise<RpcResponse>
  close(): void
} {
  const proc = spawn(process.execPath, [join(process.cwd(), 'mcp', 'network-bridge', 'index.mjs')], {
    env: {
      ...process.env,
      NETWORK_BRIDGE_PORT: String(port),
      NETWORK_BRIDGE_TIMEOUT_MS: '5000',
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = new Map<number, (message: RpcResponse) => void>()
  const lines = createInterface({ input: proc.stdout })
  lines.on('line', (line) => {
    let message: RpcResponse
    try {
      message = JSON.parse(line) as RpcResponse
    } catch {
      return
    }
    if (typeof message.id !== 'number') return
    const resolve = pending.get(message.id)
    if (!resolve) return
    pending.delete(message.id)
    resolve(message)
  })
  let sequence = 0
  const request = (method: string, params?: unknown): Promise<RpcResponse> => new Promise((resolve, reject) => {
    const id = sequence + 1
    sequence = id
    pending.set(id, resolve)
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`MCP 请求超时: ${method}`))
    }, 8000)
  })
  return {
    request,
    close: () => proc.kill(),
  }
}

function connectExtension(
  port: number,
  records: CommandRecord[],
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/browser`)
    ws.on('open', () => resolve(ws))
    ws.on('error', reject)
    ws.on('message', (raw) => {
      const message = JSON.parse(String(raw)) as { id?: unknown; action?: unknown; params?: unknown }
      if (message.action === 'heartbeat') return
      const action = typeof message.action === 'string' ? message.action : ''
      const params = typeof message.params === 'object' && message.params !== null
        ? message.params as Record<string, unknown>
        : {}
      records.push({ action, params })
      let result: Record<string, unknown>
      if (action === 'navigate') {
        result = { success: true, data: { navigated: params.url, tabId: 1 } }
      } else if (action === 'snapshot') {
        result = {
          success: true,
          data: {
            snapshotId: 7,
            url: 'https://example.com',
            title: '示例页面',
            elements: [{ ref: '@e2', text: '确定' }],
          },
        }
      } else if (action === 'click' || action === 'force_click') {
        result = { success: true, data: { clicked: true } }
      } else if (action === 'screenshot' || action === 'cdp_screenshot') {
        result = {
          success: true,
          data: {
            screenshot: 'data:image/png;base64,iVBORw0KGgo=',
            mimeType: 'image/png',
            tabId: 1,
          },
        }
      } else {
        result = { success: true, data: { ok: true } }
      }
      ws.send(JSON.stringify({ id: message.id, ...result }))
    })
  })
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function statusOf(client: ReturnType<typeof startServer>): Promise<Record<string, unknown>> {
  const response = await client.request('tools/call', { name: 'network_bridge_status', arguments: {} })
  const text = response.result?.content?.[0]?.text ?? '{}'
  return JSON.parse(text) as Record<string, unknown>
}

async function waitForStatus(
  client: ReturnType<typeof startServer>,
  check: (status: Record<string, unknown>) => boolean,
): Promise<void> {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    if (check(await statusOf(client))) return
    await sleep(100)
  }
  throw new Error('等待桥状态超时')
}

test('network-bridge MCP：执行动作、自动快照、截图与图片返回', async () => {
  const port = 20000 + Math.floor(Math.random() * 2000)
  const client = startServer(port)
  const records: CommandRecord[] = []
  let extension: WebSocket | undefined
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result?.serverInfo?.name, 'sigma-network-bridge')
    const list = await client.request('tools/list')
    assert.deepEqual(
      (list.result?.tools ?? []).map((tool) => tool.name).sort(),
      ['network_bridge', 'network_bridge_status'],
    )

    await waitForStatus(client, (status) => status.running === true)
    extension = await connectExtension(port, records)
    await waitForStatus(client, (status) => status.extension_connected === true)

    const batch = await client.request('tools/call', {
      name: 'network_bridge',
      arguments: {
        actions: [
          { action: 'navigate', url: 'https://example.com' },
          { action: 'click', selector: '@e1' },
        ],
      },
    })
    const batchText = batch.result?.content?.[0]?.text ?? ''
    assert.match(batchText, /"stopped_early": false/u)
    assert.match(batchText, /"auto": true/u)
    assert.match(batchText, /"snapshotId": 7/u)

    // 自动快照后，后续 @eN 点击应带上 snapshotId。
    records.length = 0
    await client.request('tools/call', {
      name: 'network_bridge',
      arguments: { actions: [{ action: 'click', selector: '@e2' }] },
    })
    const click = records.find((record) => record.action === 'click')
    assert.equal(click?.params.snapshotId, 7)
    assert.equal(click?.params.selector, '@e2')

    const shot = await client.request('tools/call', {
      name: 'network_bridge',
      arguments: { actions: [{ action: 'screenshot' }] },
    })
    const image = shot.result?.content?.find((block) => block.type === 'image')
    assert.equal(image?.mimeType, 'image/png')
    assert.ok(image?.data)

    const analyze = await client.request('tools/call', {
      name: 'network_bridge',
      arguments: { actions: [{ action: 'analyze_screenshot' }] },
    })
    assert.ok(analyze.result?.content?.some((block) => block.type === 'image'))
  } finally {
    extension?.close()
    client.close()
  }
})

test('network-bridge MCP：扩展未连接时给出可操作错误', async () => {
  const port = 22000 + Math.floor(Math.random() * 2000)
  const client = startServer(port)
  try {
    await waitForStatus(client, (status) => status.running === true)
    const response = await client.request('tools/call', {
      name: 'network_bridge',
      arguments: { actions: [{ action: 'navigate', url: 'https://example.com' }] },
    })
    assert.equal(response.result?.isError, true)
    assert.match(response.result?.content?.[0]?.text ?? '', /扩展未连接/u)
  } finally {
    client.close()
  }
})
