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
    content?: Array<{ type?: string; text?: string }>
    isError?: boolean
    tools?: Array<{ name?: string }>
    serverInfo?: { name?: string }
  }
  error?: { message?: string }
}

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const PNG_BUFFER = Buffer.from(PNG_BASE64, 'base64')
const VIDEO_BUFFER = Buffer.from('fake-video-bytes')

function cleanEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(DOUBAO_VIDEO_|MINIMAX_VIDEO_)/u.test(key)) continue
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
    }, 30000)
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

function pathOf(request: IncomingMessage): string {
  return new URL(request.url ?? '/', 'http://127.0.0.1').pathname
}

test('豆包视频 / MiniMax 视频：工具可见且未配置 Key 时报错明确', async () => {
  for (const [dir, tool, keyName] of [
    ['doubao-video', 'doubao_video', 'DOUBAO_VIDEO_API_KEY'],
    ['minimax-video', 'minimax_video', 'MINIMAX_VIDEO_API_KEY'],
  ] as const) {
    const client = startServer(dir)
    try {
      const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
      assert.equal(init.result?.serverInfo?.name, `sigma-${dir}`)

      const list = await client.request('tools/list')
      assert.deepEqual(
        (list.result?.tools ?? []).map((item) => item.name).sort(),
        [`${tool}_generate`, `${tool}_query`, `${tool}_status`].sort(),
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

test('豆包视频：首尾帧、参考素材、轮询下载与异步提交', async () => {
  const captured: Array<Record<string, unknown>> = []
  let port = 0
  let queryCount = 0
  const api = await startHttp(async (request, response) => {
    const path = pathOf(request)
    if (request.method === 'POST' && path === '/contents/generations/tasks') {
      captured.push(JSON.parse(await readBody(request)) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ id: `task-${captured.length}` }))
      return
    }
    if (request.method === 'GET' && path.startsWith('/contents/generations/tasks/')) {
      queryCount += 1
      const succeeded = queryCount >= 2
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        id: path.split('/').pop(),
        model: 'doubao-seedance-2-0-fast-260128',
        status: succeeded ? 'succeeded' : 'running',
        resolution: '720p',
        ratio: 'adaptive',
        duration: 5,
        framespersecond: 24,
        ...(succeeded ? { content: { video_url: `http://127.0.0.1:${port}/video.mp4` } } : {}),
      }))
      return
    }
    if (request.method === 'GET' && path === '/video.mp4') {
      response.writeHead(200, { 'content-type': 'video/mp4' })
      response.end(VIDEO_BUFFER)
      return
    }
    response.writeHead(404)
    response.end()
  })
  port = api.port
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-doubao-video-'))
  const firstFrame = join(outputDir, 'start.png')
  const lastFrame = join(outputDir, 'end.png')
  const audio = join(outputDir, 'ref.mp3')
  await writeFile(firstFrame, PNG_BUFFER)
  await writeFile(lastFrame, PNG_BUFFER)
  await writeFile(audio, Buffer.from('fake-audio'))
  const client = startServer('doubao-video', {
    DOUBAO_VIDEO_API_KEY: 'test-key',
    DOUBAO_VIDEO_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const response = await client.request('tools/call', {
      name: 'doubao_video_generate',
      arguments: {
        prompt: '镜头从黄昏推到夜晚',
        output_dir: outputDir,
        first_frame: firstFrame,
        last_frame: lastFrame,
        duration: 5,
        poll_interval_ms: 500,
        timeout_ms: 20000,
      },
    })
    assert.equal(response.result?.isError, undefined)
    const result = parseToolText(response)
    assert.equal(result.provider, 'doubao')
    assert.equal(result.status, 'succeeded')
    assert.equal(result.mode, 'first_last_frame')
    assert.deepEqual(await readFile(String(result.file_path)), VIDEO_BUFFER)
    const firstBody = captured[0]!
    assert.equal(firstBody.model, 'doubao-seedance-2-0-fast-260128')
    assert.equal(firstBody.resolution, '720p')
    assert.equal(firstBody.ratio, 'adaptive')
    assert.equal(firstBody.duration, 5)
    const content = firstBody.content as Array<Record<string, unknown>>
    assert.equal(content[0]!.type, 'text')
    assert.equal(content[1]!.role, 'first_frame')
    assert.match(String((content[1]!.image_url as { url?: string }).url), /^data:image\/png;base64,/u)
    assert.equal(content[2]!.role, 'last_frame')

    const referenceResponse = await client.request('tools/call', {
      name: 'doubao_video_generate',
      arguments: {
        prompt: '保持角色形象与镜头语言',
        output_dir: outputDir,
        reference_images: [firstFrame],
        reference_videos: ['https://cdn.example.com/ref.mp4'],
        reference_audios: [audio],
        poll_interval_ms: 500,
        timeout_ms: 20000,
      },
    })
    assert.equal(referenceResponse.result?.isError, undefined)
    const referenceBody = captured[1]!
    const referenceContent = referenceBody.content as Array<Record<string, unknown>>
    assert.deepEqual(
      referenceContent.map((item) => item.role ?? item.type),
      ['text', 'reference_image', 'reference_video', 'reference_audio'],
    )
    assert.match(
      String((referenceContent[1]!.image_url as { url?: string }).url),
      /^data:image\/png;base64,/u,
    )
    assert.equal(
      String((referenceContent[2]!.video_url as { url?: string }).url),
      'https://cdn.example.com/ref.mp4',
    )
    assert.match(
      String((referenceContent[3]!.audio_url as { url?: string }).url),
      /^data:audio\/mpeg;base64,/u,
    )

    const asyncResponse = await client.request('tools/call', {
      name: 'doubao_video_generate',
      arguments: { prompt: '异步提交', output_dir: outputDir, wait: false },
    })
    const asyncResult = parseToolText(asyncResponse)
    assert.equal(asyncResult.status, 'submitted')
    assert.equal(asyncResult.task_id, 'task-3')

    const conflict = await client.request('tools/call', {
      name: 'doubao_video_generate',
      arguments: {
        prompt: '冲突',
        output_dir: outputDir,
        first_frame: firstFrame,
        reference_images: [firstFrame],
      },
    })
    assert.equal(conflict.result?.isError, true)
    assert.match(conflict.result?.content?.[0]?.text ?? '', /不能同时使用/u)
  } finally {
    client.close()
    await api.close()
    await rm(outputDir, { recursive: true, force: true })
  }
})

test('MiniMax 视频：H3 文生/首尾帧/多模态参考', async () => {
  const captured: Array<Record<string, unknown>> = []
  let port = 0
  const api = await startHttp(async (request, response) => {
    const path = pathOf(request)
    if (request.method === 'POST' && path === '/v2/video_generation') {
      captured.push(JSON.parse(await readBody(request)) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ task_id: `h3-${captured.length}` }))
      return
    }
    if (request.method === 'GET' && path.startsWith('/v2/query/video_generation/')) {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        task: {
          id: path.split('/').pop(),
          model: 'MiniMax-H3',
          status: 'succeeded',
          resolution: '768P',
          ratio: 'adaptive',
          duration: 6,
          content: { url: `http://127.0.0.1:${port}/video.mp4` },
        },
      }))
      return
    }
    if (request.method === 'GET' && path === '/video.mp4') {
      response.writeHead(200, { 'content-type': 'video/mp4' })
      response.end(VIDEO_BUFFER)
      return
    }
    response.writeHead(404)
    response.end()
  })
  port = api.port
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-minimax-video-'))
  const firstFrame = join(outputDir, 'start.png')
  await writeFile(firstFrame, PNG_BUFFER)
  const client = startServer('minimax-video', {
    MINIMAX_VIDEO_API_KEY: 'test-key',
    MINIMAX_VIDEO_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const response = await client.request('tools/call', {
      name: 'minimax_video_generate',
      arguments: {
        prompt: '镜头推进',
        output_dir: outputDir,
        model: 'MiniMax-H3',
        first_frame: firstFrame,
        duration: 6,
        poll_interval_ms: 500,
        timeout_ms: 20000,
      },
    })
    assert.equal(response.result?.isError, undefined)
    const result = parseToolText(response)
    assert.equal(result.api_version, 'v2')
    assert.equal(result.mode, 'first_last_frame')
    assert.deepEqual(await readFile(String(result.file_path)), VIDEO_BUFFER)
    const firstBody = captured[0]!
    assert.equal(firstBody.model, 'MiniMax-H3')
    assert.equal(firstBody.ratio, 'adaptive')
    assert.equal(firstBody.resolution, '768P')
    const content = firstBody.content as Array<Record<string, unknown>>
    assert.equal(content[1]!.role, 'first_frame')

    const referenceResponse = await client.request('tools/call', {
      name: 'minimax_video_generate',
      arguments: {
        prompt: '参考角色与镜头',
        output_dir: outputDir,
        model: 'MiniMax-H3',
        reference_images: [firstFrame],
        reference_videos: ['https://cdn.example.com/ref.mp4'],
        reference_audios: ['https://cdn.example.com/ref.mp3'],
        poll_interval_ms: 500,
        timeout_ms: 20000,
      },
    })
    assert.equal(referenceResponse.result?.isError, undefined)
    const referenceContent = captured[1]!.content as Array<Record<string, unknown>>
    assert.deepEqual(
      referenceContent.map((item) => item.role ?? item.type),
      ['text', 'reference_image', 'reference_video', 'reference_audio'],
    )
  } finally {
    client.close()
    await api.close()
    await rm(outputDir, { recursive: true, force: true })
  }
})

test('MiniMax 视频：Hailuo 首帧与 V1 查询/文件下载', async () => {
  const captured: Array<Record<string, unknown>> = []
  let port = 0
  const api = await startHttp(async (request, response) => {
    const path = pathOf(request)
    if (request.method === 'POST' && path === '/v1/video_generation') {
      captured.push(JSON.parse(await readBody(request)) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ task_id: 'hailuo-1', base_resp: { status_code: 0 } }))
      return
    }
    if (request.method === 'GET' && path === '/v1/query/video_generation') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        status: 'Success',
        file_id: 'file-1',
        video_width: 1280,
        video_height: 720,
        base_resp: { status_code: 0 },
      }))
      return
    }
    if (request.method === 'GET' && path === '/v1/files/retrieve') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        file: { download_url: `http://127.0.0.1:${port}/video.mp4` },
        base_resp: { status_code: 0 },
      }))
      return
    }
    if (request.method === 'GET' && path === '/video.mp4') {
      response.writeHead(200, { 'content-type': 'video/mp4' })
      response.end(VIDEO_BUFFER)
      return
    }
    response.writeHead(404)
    response.end()
  })
  port = api.port
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-hailuo-video-'))
  const firstFrame = join(outputDir, 'start.png')
  await writeFile(firstFrame, PNG_BUFFER)
  const client = startServer('minimax-video', {
    MINIMAX_VIDEO_API_KEY: 'test-key',
    MINIMAX_VIDEO_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const response = await client.request('tools/call', {
      name: 'minimax_video_generate',
      arguments: {
        prompt: '柴犬抬头',
        output_dir: outputDir,
        model: 'MiniMax-Hailuo-2.3',
        first_frame: firstFrame,
        duration: 6,
        resolution: '768P',
        poll_interval_ms: 500,
        timeout_ms: 20000,
      },
    })
    assert.equal(response.result?.isError, undefined)
    const result = parseToolText(response)
    assert.equal(result.api_version, 'v1')
    assert.equal(result.status, 'Success')
    assert.deepEqual(await readFile(String(result.file_path)), VIDEO_BUFFER)
    const body = captured[0]!
    assert.equal(body.model, 'MiniMax-Hailuo-2.3')
    assert.equal(body.duration, 6)
    assert.equal(body.resolution, '768P')
    assert.match(String(body.first_frame_image), /^data:image\/png;base64,/u)

    const rejected = await client.request('tools/call', {
      name: 'minimax_video_generate',
      arguments: {
        prompt: '参考图',
        output_dir: outputDir,
        model: 'MiniMax-Hailuo-2.3',
        reference_images: [firstFrame],
      },
    })
    assert.equal(rejected.result?.isError, true)
    assert.match(rejected.result?.content?.[0]?.text ?? '', /不支持多模态参考/u)
  } finally {
    client.close()
    await api.close()
    await rm(outputDir, { recursive: true, force: true })
  }
})
