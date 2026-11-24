import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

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

interface RecordedRequest {
  authorization?: string
  body?: Record<string, unknown>
}

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function readBody(request: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = ''
    request.on('data', (chunk) => {
      data += String(chunk)
    })
    request.on('end', () => resolve(data))
  })
}

async function startFakeSearch(): Promise<{
  port: number
  records: RecordedRequest[]
  close(): Promise<void>
}> {
  const records: RecordedRequest[] = []
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    if (request.url === '/search') {
      const body = JSON.parse(await readBody(request)) as Record<string, unknown>
      records.push({ authorization: request.headers.authorization, body })
      const port = (server.address() as { port: number }).port
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({
        ResponseMetadata: { RequestId: 'test-request' },
        Result: {
          ResultCount: 2,
          ImageResults: [
            {
              Title: '科技感封面',
              SiteName: 'example.com',
              Url: 'https://example.com/a',
              Image: {
                Url: `http://127.0.0.1:${port}/ok.png`,
                Width: 1920,
                Height: 1080,
                Shape: '横长方形',
                BlurDes: '清晰',
                Category: '设计',
                Watermark: '0',
              },
            },
            {
              Title: '带水印的图',
              SiteName: 'example.com',
              Url: 'https://example.com/b',
              Image: {
                Url: `http://127.0.0.1:${port}/missing.png`,
                Width: 800,
                Height: 600,
                Shape: '横长方形',
                BlurDes: '一般清晰',
                Watermark: '1',
              },
            },
          ],
        },
      }))
      return
    }
    if (request.url === '/ok.png') {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': PNG.length })
      response.end(PNG)
      return
    }
    response.writeHead(404)
    response.end('not found')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as { port: number }).port,
    records,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

function startServer(env: Record<string, string>): {
  request(method: string, params?: unknown): Promise<RpcResponse>
  close(): void
} {
  const proc = spawn(process.execPath, [join(process.cwd(), 'mcp', 'image-search', 'index.mjs')], {
    env: { ...process.env, ...env },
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
    }, 10000)
  })
  return {
    request,
    close: () => proc.kill(),
  }
}

test('image-search MCP：豆包 image 搜索、过滤条件与预览图', async () => {
  const fake = await startFakeSearch()
  const client = startServer({
    VOLCENGINE_SEARCH_API_KEY: 'test-key',
    VOLCENGINE_SEARCH_ENDPOINT: `http://127.0.0.1:${fake.port}/search`,
    IMAGE_SEARCH_ALLOW_PRIVATE: '1',
  })
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result?.serverInfo?.name, 'sigma-image-search')
    const list = await client.request('tools/list')
    assert.deepEqual(
      (list.result?.tools ?? []).map((tool) => tool.name).sort(),
      ['image_search', 'image_search_status'],
    )

    const status = await client.request('tools/call', { name: 'image_search_status', arguments: {} })
    assert.match(status.result?.content?.[0]?.text ?? '', /"key_configured": true/u)

    const response = await client.request('tools/call', {
      name: 'image_search',
      arguments: {
        query: '科技感封面',
        count: 2,
        orientation: 'landscape',
        min_width: 800,
        preview: true,
        preview_count: 2,
      },
    })

    const recorded = fake.records[0]
    assert.equal(recorded?.authorization, 'Bearer test-key')
    assert.equal(recorded?.body?.Query, '科技感封面')
    assert.equal(recorded?.body?.SearchType, 'image')
    assert.equal(recorded?.body?.Count, 2)
    assert.deepEqual(recorded?.body?.Filter, {
      ImageWidthMin: 800,
      ImageShapes: ['横长方形'],
    })

    const text = response.result?.content?.[0]?.text ?? ''
    assert.match(text, /科技感封面/u)
    assert.match(text, /https:\/\/example\.com\/a/u)
    assert.match(text, /"watermark": true/u)
    assert.match(text, /"attached": \[\s*1\s*\]/u)
    assert.match(text, /"failed"/u)

    const image = response.result?.content?.find((block) => block.type === 'image')
    assert.equal(image?.mimeType, 'image/png')
    assert.ok(image?.data)
  } finally {
    client.close()
    await fake.close()
  }
})

test('image-search MCP：缺少 API Key 时给出明确提示', async () => {
  const client = startServer({ VOLCENGINE_SEARCH_API_KEY: '' })
  try {
    const status = await client.request('tools/call', { name: 'image_search_status', arguments: {} })
    assert.match(status.result?.content?.[0]?.text ?? '', /"key_configured": false/u)

    const response = await client.request('tools/call', {
      name: 'image_search',
      arguments: { query: '猫' },
    })
    assert.equal(response.result?.isError, true)
    assert.match(response.result?.content?.[0]?.text ?? '', /VOLCENGINE_SEARCH_API_KEY/u)
  } finally {
    client.close()
  }
})
