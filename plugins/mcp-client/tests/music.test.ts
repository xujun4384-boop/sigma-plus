import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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

const AUDIO_BUFFER = Buffer.from('fake-mp3-audio-bytes')

function cleanEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^TENCENT_MUSIC_/u.test(key)) continue
    env[key] = value
  }
  Object.assign(env, overrides)
  return env
}

function startServer(overrides: Record<string, string> = {}): {
  request(method: string, params?: unknown): Promise<RpcResponse>
  close(): void
} {
  const proc = spawn(process.execPath, [join(process.cwd(), 'mcp', 'tencent-music', 'index.mjs')], {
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

function pathOf(request: IncomingMessage): string {
  return new URL(request.url ?? '/', 'http://127.0.0.1').pathname
}

test('腾讯云音乐：工具可见且未配置 Key 时报错明确', async () => {
  const client = startServer()
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result?.serverInfo?.name, 'sigma-tencent-music')

    const list = await client.request('tools/list')
    assert.deepEqual(
      (list.result?.tools ?? []).map((item) => item.name).sort(),
      ['tencent_music_generate', 'tencent_music_status'].sort(),
    )

    const status = parseToolText(await client.request('tools/call', { name: 'tencent_music_status', arguments: {} }))
    assert.equal(status.key_configured, false)

    const call = await client.request('tools/call', {
      name: 'tencent_music_generate',
      arguments: { prompt: '测试', output_dir: tmpdir() },
    })
    assert.equal(call.result?.isError, true)
    assert.match(call.result?.content?.[0]?.text ?? '', /TENCENT_MUSIC_API_KEY/u)
  } finally {
    client.close()
  }
})

test('腾讯云音乐：纯音乐模式、URL 音频下载与时长', async () => {
  const captured: Array<Record<string, unknown>> = []
  let port = 0
  const api = await startHttp(async (request, response) => {
    const path = pathOf(request)
    if (request.method === 'POST' && path === '/v1/wand/minimax-music/generation') {
      captured.push(JSON.parse(await readBody(request)) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        base_resp: { status_code: 0, status_msg: 'success' },
        data: { audio: `http://127.0.0.1:${port}/audio.mp3` },
        extra_info: { music_duration: 95400 },
      }))
      return
    }
    if (request.method === 'GET' && path === '/audio.mp3') {
      response.writeHead(200, { 'content-type': 'audio/mpeg' })
      response.end(AUDIO_BUFFER)
      return
    }
    response.writeHead(404)
    response.end()
  })
  port = api.port
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-tencent-music-'))
  const client = startServer({
    TENCENT_MUSIC_API_KEY: 'test-key',
    TENCENT_MUSIC_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const response = await client.request('tools/call', {
      name: 'tencent_music_generate',
      arguments: { prompt: '克制的科技感电子配乐', output_dir: outputDir },
    })
    assert.equal(response.result?.isError, undefined)
    const result = parseToolText(response)
    assert.equal(result.provider, 'tencent-tokenhub')
    assert.equal(result.mode, 'instrumental')
    assert.equal(result.duration_seconds, 95.4)
    assert.equal(result.model, 'minimax-music-v3.0')
    assert.deepEqual(await readFile(String(result.file_path)), AUDIO_BUFFER)
    assert.match(String(result.prompt_used), /^纯器乐配乐/u)

    const body = captured[0]!
    assert.equal(body.model, 'minimax-music-v3.0')
    assert.equal(body.is_instrumental, true)
    assert.equal(body.lyrics, '')
    assert.equal(body.lyrics_optimizer, false)
    assert.equal(body.output_format, 'url')
    assert.deepEqual(body.audio_setting, { sample_rate: 44100, bitrate: 256000, format: 'mp3' })
  } finally {
    client.close()
    await api.close()
    await rm(outputDir, { recursive: true, force: true })
  }
})

test('腾讯云音乐：自定义歌词与自动写词模式', async () => {
  const captured: Array<Record<string, unknown>> = []
  const api = await startHttp(async (request, response) => {
    if (request.method === 'POST' && pathOf(request) === '/v1/wand/minimax-music/generation') {
      captured.push(JSON.parse(await readBody(request)) as Record<string, unknown>)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        base_resp: { status_code: 0 },
        data: { audio: AUDIO_BUFFER.toString('hex') },
        extra_info: { music_duration: 60000 },
      }))
      return
    }
    response.writeHead(404)
    response.end()
  })
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-tencent-music-'))
  const client = startServer({
    TENCENT_MUSIC_API_KEY: 'test-key',
    TENCENT_MUSIC_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const lyricsResponse = await client.request('tools/call', {
      name: 'tencent_music_generate',
      arguments: {
        prompt: '温暖民谣',
        output_dir: outputDir,
        instrumental: false,
        lyrics: '[Verse]\n清晨的街道还没醒',
      },
    })
    assert.equal(lyricsResponse.result?.isError, undefined)
    const lyricsResult = parseToolText(lyricsResponse)
    assert.equal(lyricsResult.mode, 'custom_lyrics')
    assert.deepEqual(await readFile(String(lyricsResult.file_path)), AUDIO_BUFFER)
    assert.equal(captured[0]!.lyrics, '[Verse]\n清晨的街道还没醒')
    assert.equal(captured[0]!.is_instrumental, undefined)

    const autoResponse = await client.request('tools/call', {
      name: 'tencent_music_generate',
      arguments: {
        prompt: '毕业季青春歌曲',
        output_dir: outputDir,
        instrumental: false,
        auto_lyrics: true,
      },
    })
    assert.equal(autoResponse.result?.isError, undefined)
    assert.equal(captured[1]!.lyrics_optimizer, true)

    const invalid = await client.request('tools/call', {
      name: 'tencent_music_generate',
      arguments: { prompt: '没有歌词', output_dir: outputDir, instrumental: false },
    })
    assert.equal(invalid.result?.isError, true)
    assert.match(invalid.result?.content?.[0]?.text ?? '', /lyrics.*auto_lyrics/u)
  } finally {
    client.close()
    await api.close()
    await rm(outputDir, { recursive: true, force: true })
  }
})

test('腾讯云音乐：接口业务错误转成可读工具错误', async () => {
  const api = await startHttp(async (request, response) => {
    if (request.method === 'POST' && pathOf(request) === '/v1/wand/minimax-music/generation') {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ base_resp: { status_code: 1004, status_msg: 'invalid api key' } }))
      return
    }
    response.writeHead(404)
    response.end()
  })
  const outputDir = await mkdtemp(join(tmpdir(), 'sigma-tencent-music-'))
  const client = startServer({
    TENCENT_MUSIC_API_KEY: 'bad-key',
    TENCENT_MUSIC_BASE_URL: `http://127.0.0.1:${api.port}`,
  })
  try {
    const response = await client.request('tools/call', {
      name: 'tencent_music_generate',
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
