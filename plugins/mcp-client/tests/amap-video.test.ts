import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

interface RpcResponse {
  id?: number
  result?: {
    content?: Array<{ type?: string; text?: string }>
    isError?: boolean
    tools?: Array<{ name?: string }>
    serverInfo?: { name?: string }
  }
  error?: { message?: string }
}

function startServer(overrides: Record<string, string> = {}): {
  request(method: string, params?: unknown): Promise<RpcResponse>
  close(): void
} {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(AMAP_JS_KEY|AMAP_SECURITY_CODE|FFMPEG_BIN)$/u.test(key)) continue
    env[key] = value
  }
  Object.assign(env, overrides)
  const proc = spawn('python', [join(process.cwd(), 'mcp', 'amap-video', 'server.py')], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = new Map<number, (message: RpcResponse) => void>()
  createInterface({ input: proc.stdout }).on('line', (line) => {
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
    }, 15000)
  })
  return {
    request,
    close: () => proc.kill(),
  }
}

function parseToolText(response: RpcResponse): Record<string, unknown> {
  return JSON.parse(response.result?.content?.[0]?.text ?? '{}') as Record<string, unknown>
}

test('高德地图视频：工具可见且未配置 Key 时报错明确', async () => {
  const client = startServer()
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result?.serverInfo?.name, 'sigma-amap-video')

    const list = await client.request('tools/list')
    assert.deepEqual(
      (list.result?.tools ?? []).map((item) => item.name).sort(),
      ['map_video_generate', 'map_video_status'].sort(),
    )

    const status = parseToolText(await client.request('tools/call', { name: 'map_video_status', arguments: {} }))
    assert.equal(status.key_configured, false)
    assert.equal(status.security_code_configured, false)

    const call = await client.request('tools/call', {
      name: 'map_video_generate',
      arguments: {
        spec: { kind: 'route', route: { origin: '三里屯', destination: '国贸' } },
        output_path: 'out.mp4',
      },
    })
    assert.equal(call.result?.isError, true)
    assert.match(call.result?.content?.[0]?.text ?? '', /AMAP_JS_KEY/u)
  } finally {
    client.close()
  }
})

test('高德地图视频：Key 已配置但 spec 不合法时提前报错', async () => {
  const client = startServer({
    AMAP_JS_KEY: 'js-key',
    AMAP_SECURITY_CODE: 'security-code',
  })
  try {
    const status = parseToolText(await client.request('tools/call', { name: 'map_video_status', arguments: {} }))
    assert.equal(status.key_configured, true)
    assert.equal(status.security_code_configured, true)

    const invalidKind = await client.request('tools/call', {
      name: 'map_video_generate',
      arguments: { spec: { kind: 'unknown' }, output_path: 'out.mp4' },
    })
    assert.equal(invalidKind.result?.isError, true)
    assert.match(invalidKind.result?.content?.[0]?.text ?? '', /route \/ region \/ world \/ flight/u)

    const missingRoute = await client.request('tools/call', {
      name: 'map_video_generate',
      arguments: { spec: { kind: 'route', route: { origin: '三里屯' } }, output_path: 'out.mp4' },
    })
    assert.equal(missingRoute.result?.isError, true)
    assert.match(missingRoute.result?.content?.[0]?.text ?? '', /origin 与 destination/u)
  } finally {
    client.close()
  }
})
