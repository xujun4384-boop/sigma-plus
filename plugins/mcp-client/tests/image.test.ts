import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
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

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BUFFER = Buffer.from(PNG_BASE64, 'base64')

function cleanEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(DOUBAO_IMAGE_|MINIMAX_IMAGE_)/u.test(key)) continue
    env[key] = value
  }
  Object.assign(env, overrides)
  return env
}

function startServer(dir: string, overrides: Record<string, string> = {}): {
  request(method: string, params?: unknown): Promise<RpcResponse>
  close(): void
} {
  const proc = spawn(process.execPath, [join(process.cwd(), 'mcp', dir, 'index.mjs')], {
    env: cleanEnv(overrides),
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

async function readBody(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of stream) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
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

test('豆包生图/ MiniMax 生图：工具可见且未配置 Key 时报错明确', async () => {
  for (const [dir, tool, keyName] of [
    ['doubao-image', 'doubao_image', 'DOUBAO_IMAGE_API_KEY'],
    ['minimax-image', 'minimax_image', 'MINIMAX_IMAGE_API_KEY'],
  ] as const) {
    const client = startServer(dir)
    try {
      const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
      assert.equal(init.result?.serverInfo?.name, `sigma-${dir}`)

      const list = await client.request('tools/list')
      assert.deepEqual(
        (list.result?.tools ?? []).map((item) => item.name).sort(),
        [`${tool}_generate`, `${tool}_status`].sort(),
      )

      const status = parseToolText(await client.request('tools/call', { name: `${tool}_status`, arguments: {} }))
      assert.equal(status.key_configured, false)

      const call = await client.request('tools/call', {
        name: `${tool}_generate`,
        arguments: { prompt: '测试', output_dir: tmpdir() },
      })
      assert.equal(call.result?.isError, true)
      assert.match(call.result?.content?.[0]?.text ?? '', new RegExp(keyName, 'u'))
    } finally {
      client.close()
    }
  }
})

test('豆包生图：文生图/图生图请求体、落盘与附件返回', async () => {
  const captured: Array<Record<string, unknown>> = []
  let port = 0
  const api = await startHttp(async (request, response) => {
    if (request.method === 'POST' && request.url === '/images/generations') {
      captured.push(JSON.parse(await readBody(request)) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ data: [{ url: `http://127.0.0.1:${port}/img.png` }] }))
      return
    }
    if (request.method === 'GET' && request.url === '/img.png') {
      response.writeHead(200, { 'content-type': 'image/png' })
      response.end(PNG_BUFFER)
      return
    }
    response.writeHead(404)
    response.end()
  })
  port = api.port
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-doubao-image-'))
  const referencePath = join(outputDir, 'reference.png')
  await writeFile(referencePath, PNG_BUFFER)
  const client = startServer('doubao-image', {
    DOUBAO_IMAGE_API_KEY: 'test-key',
    DOUBAO_IMAGE_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const textResponse = await client.request('tools/call', {
      name: 'doubao_image_generate',
      arguments: { prompt: '一只橘猫', output_dir: outputDir, size: '1K' },
    })
    assert.equal(textResponse.result?.isError, undefined)
    const textResult = parseToolText(textResponse)
    assert.equal(textResult.provider, 'doubao')
    assert.equal(textResult.mode, 'text_to_image')
    assert.equal(textResult.attached, true)
    assert.equal(textResult.mime_type, 'image/png')
    assert.deepEqual(await readFile(String(textResult.file_path)), PNG_BUFFER)
    const imageBlock = textResponse.result?.content?.[1]
    assert.equal(imageBlock?.type, 'image')
    assert.equal(imageBlock?.mimeType, 'image/png')
    assert.equal(imageBlock?.data, PNG_BASE64)

    const first = captured[0]!
    assert.equal(first.model, 'doubao-seedream-4-5-251128')
    assert.equal(first.size, '1K')
    assert.equal(first.watermark, false)
    assert.equal(first.response_format, 'url')
    assert.equal(first.image, undefined)

    const imageResponse = await client.request('tools/call', {
      name: 'doubao_image_generate',
      arguments: { prompt: '改成白天', output_dir: outputDir, images: [referencePath] },
    })
    assert.equal(imageResponse.result?.isError, undefined)
    const imageResult = parseToolText(imageResponse)
    assert.equal(imageResult.mode, 'image_to_image')
    assert.equal(imageResult.reference_count, 1)
    assert.match(String(captured[1]!.image), /^data:image\/png;base64,/u)
  } finally {
    client.close()
    await api.close()
    await rm(outputDir, { recursive: true, force: true })
  }
})

test('MiniMax 生图：比例、单图参考与 base64 返回', async () => {
  const captured: Array<Record<string, unknown>> = []
  const api = await startHttp(async (request, response) => {
    if (request.method === 'POST' && request.url === '/v1/image_generation') {
      captured.push(JSON.parse(await readBody(request)) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        base_resp: { status_code: 0, status_msg: 'success' },
        data: { image_base64: [PNG_BASE64] },
      }))
      return
    }
    response.writeHead(404)
    response.end()
  })
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-minimax-image-'))
  const referencePath = join(outputDir, 'reference.png')
  await writeFile(referencePath, PNG_BUFFER)
  const client = startServer('minimax-image', {
    MINIMAX_IMAGE_API_KEY: 'test-key',
    MINIMAX_IMAGE_BASE_URL: `http://127.0.0.1:${api.port}/v1`,
  })
  try {
    const textResponse = await client.request('tools/call', {
      name: 'minimax_image_generate',
      arguments: { prompt: '雨夜街头', output_dir: outputDir, size: '16:9' },
    })
    assert.equal(textResponse.result?.isError, undefined)
    const textResult = parseToolText(textResponse)
    assert.equal(textResult.provider, 'minimax')
    assert.equal(textResult.aspect_ratio, '16:9')
    assert.equal(textResult.mode, 'text_to_image')
    assert.deepEqual(await readFile(String(textResult.file_path)), PNG_BUFFER)
    assert.equal(captured[0]!.aspect_ratio, '16:9')
    assert.equal(captured[0]!.model, 'image-01')
    assert.equal(captured[0]!.subject_reference, undefined)

    const imageResponse = await client.request('tools/call', {
      name: 'minimax_image_generate',
      arguments: {
        prompt: '保持角色，海边日落',
        output_dir: outputDir,
        size: '3:4',
        images: [referencePath, referencePath],
      },
    })
    assert.equal(imageResponse.result?.isError, undefined)
    const imageResult = parseToolText(imageResponse)
    assert.equal(imageResult.mode, 'image_to_image')
    assert.equal(imageResult.reference_count, 1)
    assert.match(String(imageResult.note), /第一张/u)
    const reference = (captured[1]!.subject_reference as Array<{ image_file?: string }>)[0]!
    assert.match(String(reference.image_file), /^data:image\/png;base64,/u)
  } finally {
    client.close()
    await api.close()
    await rm(outputDir, { recursive: true, force: true })
  }
})

test('MiniMax 生图：接口业务错误转成可读工具错误', async () => {
  const api = await startHttp(async (request, response) => {
    if (request.method === 'POST' && request.url === '/v1/image_generation') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        base_resp: { status_code: 1004, status_msg: 'invalid api key' },
        data: {},
      }))
      return
    }
    response.writeHead(404)
    response.end()
  })
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-minimax-image-'))
  const client = startServer('minimax-image', {
    MINIMAX_IMAGE_API_KEY: 'bad-key',
    MINIMAX_IMAGE_BASE_URL: `http://127.0.0.1:${api.port}/v1`,
  })
  try {
    const response = await client.request('tools/call', {
      name: 'minimax_image_generate',
      arguments: { prompt: '测试', output_dir: outputDir },
    })
    assert.equal(response.result?.isError, true)
    assert.match(response.result?.content?.[0]?.text ?? '', /1004.*invalid api key/u)
  } finally {
    client.close()
    await api.close()
    await rm(outputDir, { recursive: true, force: true })
  }
})
