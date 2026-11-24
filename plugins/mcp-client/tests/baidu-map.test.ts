import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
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
    if (/^BAIDU_MAP_/u.test(key)) continue
    env[key] = value
  }
  Object.assign(env, overrides)
  const proc = spawn(process.execPath, [join(process.cwd(), 'mcp', 'baidu-map', 'index.mjs')], {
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

async function startHttp(handler: (request: IncomingMessage, response: ServerResponse) => void): Promise<{
  port: number
  close(): Promise<void>
}> {
  const server = createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as net.AddressInfo).port
  return {
    port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

test('百度地图：工具可见且未配置 Token 时报错明确', async () => {
  const client = startServer()
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result?.serverInfo?.name, 'sigma-baidu-map')

    const list = await client.request('tools/list')
    assert.deepEqual(
      (list.result?.tools ?? []).map((item) => item.name).sort(),
      [
        'baidu_map_direction',
        'baidu_map_geocoding',
        'baidu_map_place',
        'baidu_map_render',
        'baidu_map_reverse_geocoding',
        'baidu_map_status',
        'baidu_map_weather',
      ].sort(),
    )

    const status = parseToolText(await client.request('tools/call', { name: 'baidu_map_status', arguments: {} }))
    assert.equal(status.token_configured, false)

    const call = await client.request('tools/call', {
      name: 'baidu_map_direction',
      arguments: { user_raw_request: '去颐和园', location: '39.915,116.404' },
    })
    assert.equal(call.result?.isError, true)
    assert.match(call.result?.content?.[0]?.text ?? '', /BAIDU_MAP_AUTH_TOKEN/u)
  } finally {
    client.close()
  }
})

test('百度地图：路线、地点、地理编码、天气与展示链接', async () => {
  const captured: Array<{ path: string; params: URLSearchParams; auth: string }> = []
  const api = await startHttp(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    captured.push({
      path: url.pathname,
      params: url.searchParams,
      auth: String(request.headers.authorization ?? ''),
    })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      result: {
        answer_type: 'gptmodel_navigate',
        routes: [{ distance: 1200, duration: 600, steps: [{ instruction: '向东出发' }] }],
        pois: [{ name: '国贸商城', address: '建国门外大街1号', uid: 'uid-1' }],
        location: { lat: 39.99, lng: 116.48 },
        formatted_address: '北京市朝阳区',
        weather: '晴',
        resource_key: 'rk-1',
      },
    }))
  })
  const client = startServer({
    BAIDU_MAP_AUTH_TOKEN: 'test-token',
    BAIDU_MAP_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const direction = await client.request('tools/call', {
      name: 'baidu_map_direction',
      arguments: { user_raw_request: '去颐和园，走最快路线', location: '39.915,116.404' },
    })
    assert.equal(direction.result?.isError, undefined)
    assert.equal(captured[0]!.path, '/agent_plan/v1/direction')
    assert.equal(captured[0]!.params.get('user_raw_request'), '去颐和园，走最快路线')
    assert.equal(captured[0]!.params.get('location'), '39.915,116.404')
    assert.equal(captured[0]!.auth, 'Bearer test-token')

    const place = await client.request('tools/call', {
      name: 'baidu_map_place',
      arguments: {
        user_raw_request: '找评分最高的火锅店',
        region: '北京市',
        center: '39.915,116.404',
        sort: 'distance',
      },
    })
    assert.equal(place.result?.isError, undefined)
    assert.equal(captured[1]!.path, '/agent_plan/v1/place')
    assert.equal(captured[1]!.params.get('sort'), 'distance')

    const geo = await client.request('tools/call', {
      name: 'baidu_map_geocoding',
      arguments: { address: '北京市海淀区颐和园路5号', region: '北京市' },
    })
    assert.equal(geo.result?.isError, undefined)
    assert.equal(captured[2]!.path, '/agent_plan/v1/geocoding')

    const reverse = await client.request('tools/call', {
      name: 'baidu_map_reverse_geocoding',
      arguments: { location: '39.915,116.404' },
    })
    assert.equal(reverse.result?.isError, undefined)
    assert.equal(captured[3]!.path, '/agent_plan/v1/reverse_geocoding')

    const weather = await client.request('tools/call', {
      name: 'baidu_map_weather',
      arguments: { region: '北京市' },
    })
    assert.equal(weather.result?.isError, undefined)
    assert.equal(captured[4]!.path, '/agent_plan/v1/weather')

    const render = await client.request('tools/call', {
      name: 'baidu_map_render',
      arguments: { resource_key: 'rk-1' },
    })
    assert.equal(render.result?.isError, undefined)
    const renderResult = parseToolText(render)
    assert.match(String(renderResult.url), /resource_key=rk-1/u)

    const missingCenter = await client.request('tools/call', {
      name: 'baidu_map_place',
      arguments: { user_raw_request: '最近的咖啡', region: '北京市', sort: 'distance' },
    })
    assert.equal(missingCenter.result?.isError, true)
    assert.match(missingCenter.result?.content?.[0]?.text ?? '', /需要 center/u)
  } finally {
    client.close()
    await api.close()
  }
})

test('百度地图：HTTP 错误转成可读工具错误', async () => {
  const api = await startHttp(async (_request, response) => {
    response.writeHead(500, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ error: 'internal error' }))
  })
  const client = startServer({
    BAIDU_MAP_AUTH_TOKEN: 'bad-token',
    BAIDU_MAP_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const response = await client.request('tools/call', {
      name: 'baidu_map_direction',
      arguments: { user_raw_request: '去颐和园', location: '39.915,116.404' },
    })
    assert.equal(response.result?.isError, true)
    assert.match(response.result?.content?.[0]?.text ?? '', /HTTP 500/u)
  } finally {
    client.close()
    await api.close()
  }
})
