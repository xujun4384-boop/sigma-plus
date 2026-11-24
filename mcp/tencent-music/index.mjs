#!/usr/bin/env node
/**
 * 腾讯云 TokenHub 音乐生成 MCP server。
 *
 * 接口：
 *   POST https://tokenhub.tencentmaas.com/v1/wand/minimax-music/generation
 *
 * 三种创作模式：
 *   - 纯音乐：is_instrumental=true
 *   - 自定义歌词：传 lyrics
 *   - 自动写词：lyrics_optimizer=true + prompt 描述主题
 *
 * 环境变量：
 *   TENCENT_MUSIC_API_KEY     必填
 *   TENCENT_MUSIC_MODEL       可选，默认 minimax-music-v3.0
 *   TENCENT_MUSIC_BASE_URL    可选，默认 https://tokenhub.tencentmaas.com
 *   TENCENT_MUSIC_TIMEOUT_MS  可选，默认 900000（15 分钟）
 */

import { randomBytes } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve as resolvePath } from 'node:path'

const SERVER_INFO = { name: 'sigma-tencent-music', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const DEFAULT_MODEL = 'minimax-music-v3.0'
const DEFAULT_BASE_URL = 'https://tokenhub.tencentmaas.com'
const API_PATH = '/v1/wand/minimax-music/generation'
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000
const DEFAULT_SAMPLE_RATE = 44100
const DEFAULT_BITRATE = 256000
const MAX_AUDIO_BYTES = 200 * 1024 * 1024
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'pcm', 'm4a'])

const INSTRUMENTAL_PREFIX = '纯器乐配乐，全部声部由乐器演奏。'
const INSTRUMENTAL_SUFFIX = '编曲：合成器铺底，弦乐与钢琴承担主旋律，鼓组与打击乐提供节奏。'
  + '只做器乐，不安排主唱或合唱声部。'

function env(name) {
  return String(process.env[name] ?? '').trim()
}

function apiKey() {
  return env('TENCENT_MUSIC_API_KEY')
}

function model() {
  return env('TENCENT_MUSIC_MODEL') || DEFAULT_MODEL
}

function baseUrl() {
  return (env('TENCENT_MUSIC_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/u, '')
}

function timeoutMs() {
  const value = Number(env('TENCENT_MUSIC_TIMEOUT_MS'))
  return Number.isFinite(value) && value >= 10000 ? value : DEFAULT_TIMEOUT_MS
}

const TOOLS = [
  {
    name: 'tencent_music_generate',
    description:
      '腾讯云 TokenHub 音乐生成：文本描述 → 音乐文件，支持纯音乐（BGM）、自定义歌词演唱、按主题自动写词三种模式。'
      + '纯音乐模式会自动补上“器乐优先”的提示词外壳，避免模型产出人声。'
      + '生成耗时通常几十秒到几分钟，结果保存到 output_dir 并返回时长与路径。'
      + '音乐生成按次/按用量计费，提交前先向用户确认风格与时长需求。',
    inputSchema: {
      type: 'object',
      required: ['prompt', 'output_dir'],
      additionalProperties: false,
      properties: {
        prompt: {
          type: 'string',
          description: '音乐描述：风格 / 情绪 / 场景 / 乐器 / BPM，例如“克制的电子配乐，适合科技讲解，100 BPM”',
        },
        output_dir: { type: 'string', description: '音频保存目录，绝对路径或相对当前工作目录；目录不存在会自动创建' },
        instrumental: { type: 'boolean', default: true, description: '是否纯音乐（无人声），默认 true；做视频配乐一般用 true' },
        lyrics: {
          type: 'string',
          description: '自定义歌词；可用 [Verse]/[Chorus]/[Bridge] 等结构标签分段。instrumental=true 时忽略',
        },
        auto_lyrics: { type: 'boolean', default: false, description: '没有歌词时是否按 prompt 主题自动写词（仅非纯音乐模式生效）' },
        model: { type: 'string', description: `模型 ID，默认 ${DEFAULT_MODEL}` },
        format: { type: 'string', description: '音频格式，默认 mp3' },
        sample_rate: { type: 'integer', minimum: 8000, description: `采样率，默认 ${DEFAULT_SAMPLE_RATE}` },
        bitrate: { type: 'integer', minimum: 32000, description: `码率，默认 ${DEFAULT_BITRATE}` },
        timeout_ms: { type: 'integer', minimum: 10000, description: '最长等待时间（毫秒），默认使用配置值' },
      },
    },
  },
  {
    name: 'tencent_music_status',
    description: '查看腾讯云音乐生成配置：模型、服务端点、API Key 是否已配置。生成报错时先用它排查。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function status() {
  return {
    provider: 'tencent-tokenhub',
    model: model(),
    base_url: baseUrl(),
    endpoint: `${baseUrl()}${API_PATH}`,
    key_configured: apiKey() !== '',
    default_format: 'mp3',
    sample_rate: DEFAULT_SAMPLE_RATE,
    bitrate: DEFAULT_BITRATE,
    timeout_ms: timeoutMs(),
  }
}

function ensureKey() {
  if (!apiKey()) {
    throw new Error(
      '未配置腾讯云 TokenHub API Key：请在 MCP 设置 → 腾讯云音乐 → 凭据 中填写 TENCENT_MUSIC_API_KEY'
      + '（腾讯云 TokenHub 控制台 → API Key），保存后重新加载。',
    )
  }
}

function resolveLocalPath(value) {
  return isAbsolute(value) ? value : resolvePath(process.cwd(), value)
}

/** 纯音乐模式的提示词外壳：正面声明器乐，再交给模型具体编曲。 */
function instrumentalPrompt(prompt) {
  const text = String(prompt ?? '').trim().replace(/[。.;；]+$/u, '')
  const body = text || '现代感科技配乐，节奏清晰，适合做视频背景'
  return `${INSTRUMENTAL_PREFIX}风格与情绪：${body}。${INSTRUMENTAL_SUFFIX}`
}

function buildPayload(args, prompt, selectedModel) {
  const instrumental = args.instrumental !== false
  const lyrics = String(args.lyrics ?? '').trim()
  const autoLyrics = args.auto_lyrics === true && !instrumental
  if (!instrumental && !lyrics && !autoLyrics) {
    throw new Error('非纯音乐模式需要提供 lyrics（自定义歌词）或开启 auto_lyrics（自动写词）')
  }
  const format = AUDIO_EXTS.has(String(args.format ?? '').trim().toLowerCase())
    ? String(args.format).trim().toLowerCase()
    : 'mp3'
  const payload = {
    model: selectedModel,
    prompt: instrumental ? instrumentalPrompt(prompt) : prompt,
    output_format: 'url',
    audio_setting: {
      sample_rate: Number.isInteger(args.sample_rate) && args.sample_rate >= 8000
        ? args.sample_rate
        : DEFAULT_SAMPLE_RATE,
      bitrate: Number.isInteger(args.bitrate) && args.bitrate >= 32000
        ? args.bitrate
        : DEFAULT_BITRATE,
      format,
    },
  }
  if (instrumental) {
    payload.is_instrumental = true
    payload.lyrics = ''
    payload.lyrics_optimizer = false
  } else if (lyrics) {
    payload.lyrics = lyrics
  } else if (autoLyrics) {
    payload.lyrics_optimizer = true
  }
  return { payload, instrumental, format, mode: instrumental ? 'instrumental' : (lyrics ? 'custom_lyrics' : 'auto_lyrics') }
}

async function requestGeneration(payload, waitMs) {
  const endpoint = `${baseUrl()}${API_PATH}`
  let response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(waitMs),
    })
  } catch (error) {
    throw new Error(
      `请求音乐生成失败: ${error instanceof Error ? error.message : String(error)}（endpoint: ${endpoint}）`,
    )
  }
  const text = await response.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`音乐生成返回非 JSON（HTTP ${response.status}）: ${text.slice(0, 300)}`)
  }
  if (!response.ok) {
    const detail = data?.base_resp?.status_msg || data?.message || text.slice(0, 300)
    throw new Error(`音乐生成 HTTP ${response.status}: ${detail}`)
  }
  const base = data?.base_resp
  if (base && base.status_code !== undefined && base.status_code !== 0) {
    throw new Error(`音乐生成接口错误 ${base.status_code}: ${base.status_msg || '未知错误'}`)
  }
  const audio = data?.data?.audio
  if (typeof audio !== 'string' || audio.trim() === '') {
    throw new Error('音乐生成响应中没有音频数据（data.audio 为空）')
  }
  return { audio: audio.trim(), extra: data.extra_info ?? {} }
}

async function downloadAudio(url, waitMs) {
  let response
  try {
    response = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Sigma/1.0' },
      signal: AbortSignal.timeout(waitMs),
    })
  } catch (error) {
    throw new Error(`下载生成音频失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`下载生成音频失败: HTTP ${response.status}`)
  const length = Number(response.headers.get('content-length') || 0)
  if (length > MAX_AUDIO_BYTES) throw new Error('生成音频超过 200MB，拒绝保存')
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length === 0) throw new Error('下载生成音频失败: 内容为空')
  if (buffer.length > MAX_AUDIO_BYTES) throw new Error('生成音频超过 200MB，拒绝保存')
  return buffer
}

function decodeAudio(audio, waitMs) {
  if (/^https?:\/\//iu.test(audio)) return downloadAudio(audio, waitMs)
  if (!/^[0-9a-f]+$/iu.test(audio) || audio.length % 2 !== 0) {
    throw new Error('音乐生成返回的音频既不是 URL 也不是有效的十六进制数据')
  }
  return Promise.resolve(Buffer.from(audio, 'hex'))
}

async function generate(args) {
  ensureKey()
  const prompt = String(args.prompt ?? '').trim()
  if (!prompt) throw new Error('prompt 不能为空')
  const outputDir = String(args.output_dir ?? '').trim()
  if (!outputDir) throw new Error('output_dir 不能为空')

  const selectedModel = String(args.model ?? '').trim() || model()
  const waitMs = Number.isInteger(args.timeout_ms) && args.timeout_ms >= 10000
    ? args.timeout_ms
    : timeoutMs()
  const { payload, format, mode, instrumental } = buildPayload(args, prompt, selectedModel)

  const { audio, extra } = await requestGeneration(payload, waitMs)
  const buffer = await decodeAudio(audio, waitMs)
  if (buffer.length === 0) throw new Error('音乐生成返回的音频为空')

  const dir = resolveLocalPath(outputDir)
  await mkdir(dir, { recursive: true })
  const fileName = `music_${Date.now()}_${randomBytes(4).toString('hex')}.${format}`
  const filePath = join(dir, fileName)
  await writeFile(filePath, buffer)

  const durationMs = Number(extra?.music_duration)
  const duration = Number.isFinite(durationMs) && durationMs > 0
    ? Math.round((durationMs / 1000) * 1000) / 1000
    : 0
  return {
    text: JSON.stringify({
      provider: 'tencent-tokenhub',
      model: selectedModel,
      mode,
      instrumental,
      prompt_used: payload.prompt,
      file_path: filePath,
      file_name: fileName,
      format,
      bytes: buffer.length,
      duration_seconds: duration,
      extra_info: extra,
    }, null, 2),
  }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function respond(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') {
    respond(id, {
      protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
    return
  }
  if (method === 'notifications/initialized') return
  if (method === 'ping') {
    respond(id, {})
    return
  }
  if (method === 'tools/list') {
    respond(id, { tools: TOOLS })
    return
  }
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    try {
      if (name === 'tencent_music_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      if (name === 'tencent_music_generate') {
        const outcome = await generate(args)
        respond(id, { content: [{ type: 'text', text: outcome.text }] })
        return
      }
      respond(id, { content: [{ type: 'text', text: `未知工具: ${String(name)}` }], isError: true })
    } catch (error) {
      respond(id, {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })
    }
    return
  }
  if (id !== undefined) respondError(id, -32601, `不支持的方法: ${String(method)}`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\n')
    if (newline < 0) break
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      respondError(null, -32700, 'JSON 解析失败')
      continue
    }
    void handle(message).catch((error) => {
      if (message?.id !== undefined) {
        respondError(message.id, -32603, error instanceof Error ? error.message : String(error))
      }
    })
  }
})
process.stdin.on('end', () => process.exit(0))
