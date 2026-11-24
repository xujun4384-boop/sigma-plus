#!/usr/bin/env node
/**
 * MiniMax 生图 MCP server。
 *
 * 零依赖：stdio + 一行一条 JSON-RPC。
 * 支持文生图与图生图（MiniMax 当前只接收 1 张参考图）。
 *
 * 环境变量：
 *   MINIMAX_IMAGE_API_KEY    必填
 *   MINIMAX_IMAGE_MODEL      可选，默认 image-01
 *   MINIMAX_IMAGE_BASE_URL   可选，默认 https://api.minimaxi.com/v1
 *                            国际版填 https://api.minimax.io/v1
 *   MINIMAX_IMAGE_TIMEOUT_MS 可选，默认 180000
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve as resolvePath } from 'node:path'

const SERVER_INFO = { name: 'sigma-minimax-image', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const DEFAULT_MODEL = 'image-01'
const DEFAULT_BASE_URL = 'https://api.minimaxi.com/v1'
const DEFAULT_RATIO = '1:1'
const DEFAULT_TIMEOUT_MS = 180000
const MAX_REFERENCE_BYTES = 10 * 1024 * 1024
const MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024
const MAX_PREVIEW_BYTES = 6 * 1024 * 1024
const ASPECT_RATIOS = new Set(['1:1', '16:9', '4:3', '3:2', '2:3', '3:4', '9:16', '21:9'])
const EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
}

function env(name) {
  return String(process.env[name] ?? '').trim()
}

function apiKey() {
  return env('MINIMAX_IMAGE_API_KEY')
}

function model() {
  return env('MINIMAX_IMAGE_MODEL') || DEFAULT_MODEL
}

function baseUrl() {
  return (env('MINIMAX_IMAGE_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/u, '')
}

function timeoutMs() {
  const value = Number(env('MINIMAX_IMAGE_TIMEOUT_MS'))
  return Number.isFinite(value) && value >= 1000 ? value : DEFAULT_TIMEOUT_MS
}

const TOOLS = [
  {
    name: 'minimax_image_generate',
    description:
      'MiniMax 生图：根据提示词生成图片，支持文生图与单张参考图的图生图/角色一致性。'
      + '生成后把图片保存到 output_dir，并把图片本身作为附件返回，方便直接查看。'
      + '不传 images 是文生图；传 images 时只使用第一张作为参考图（MiniMax 限制）。'
      + 'size 使用比例：1:1 / 16:9 / 4:3 / 3:2 / 2:3 / 3:4 / 9:16 / 21:9。'
      + '生成图片会消耗 API 额度，批量生成前先向用户确认。',
    inputSchema: {
      type: 'object',
      required: ['prompt', 'output_dir'],
      additionalProperties: false,
      properties: {
        prompt: { type: 'string', description: '画面描述，越具体越好：主体、场景、构图、光线、风格、画幅' },
        output_dir: {
          type: 'string',
          description: '图片保存目录，绝对路径或相对当前工作目录。目录不存在会自动创建，不要覆盖用户已有文件',
        },
        images: {
          type: 'array',
          items: { type: 'string' },
          description:
            '参考图列表（图生图时使用），每项可以是本地文件路径、http(s) URL 或 data:image/...;base64。'
            + 'MiniMax 只使用第一张，单张不超过 10MB。',
        },
        size: {
          type: 'string',
          enum: [...ASPECT_RATIOS],
          description: `输出比例，默认 ${DEFAULT_RATIO}`,
        },
        model: { type: 'string', description: `模型 ID，默认使用配置里的模型（${DEFAULT_MODEL}）` },
        watermark: { type: 'boolean', default: false, description: '是否加 AI 生成水印（aigc_watermark），默认 false' },
        preview: { type: 'boolean', default: true, description: '是否把生成图片作为附件返回，默认 true' },
      },
    },
  },
  {
    name: 'minimax_image_status',
    description: '查看 MiniMax 生图配置：模型、服务端点、API Key 是否已配置。生图报错时先用它排查。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function status() {
  return {
    provider: 'minimax',
    model: model(),
    base_url: baseUrl(),
    key_configured: apiKey() !== '',
    default_ratio: DEFAULT_RATIO,
    aspect_ratios: [...ASPECT_RATIOS],
    timeout_ms: timeoutMs(),
  }
}

function ensureKey() {
  if (!apiKey()) {
    throw new Error(
      '未配置 MiniMax API Key：请在 MCP 设置 → MiniMax 生图 → 凭据 中填写 MINIMAX_IMAGE_API_KEY'
      + '（MiniMax 平台 → 接口密钥），保存后重新加载。',
    )
  }
}

function resolveLocalPath(value) {
  return isAbsolute(value) ? value : resolvePath(process.cwd(), value)
}

/** 把参考图统一成 API 可接受的 URL 或 data URL。 */
async function resolveReferences(images) {
  if (images === undefined || images === null) return []
  if (!Array.isArray(images)) throw new Error('images 必须是数组')
  if (images.length === 0) return []
  const raw = images[0]
  if (typeof raw !== 'string' || raw.trim() === '') throw new Error('参考图为空或不是字符串')
  const value = raw.trim()
  if (value.startsWith('data:image/')) return [value]
  if (/^https?:\/\//iu.test(value)) return [value]

  const filePath = resolveLocalPath(value)
  let info
  try {
    info = await stat(filePath)
  } catch {
    throw new Error(`参考图不存在: ${value}`)
  }
  if (!info.isFile()) throw new Error(`参考图不是文件: ${value}`)
  if (info.size > MAX_REFERENCE_BYTES) {
    throw new Error(`参考图超过 ${Math.round(MAX_REFERENCE_BYTES / 1024 / 1024)}MB: ${value}`)
  }
  const mime = EXT_MIME[extname(filePath).toLowerCase()]
  if (!mime) {
    throw new Error(`参考图格式不支持（支持 png/jpg/jpeg/webp/gif/bmp）: ${value}`)
  }
  const buffer = await readFile(filePath)
  return [`data:${mime};base64,${buffer.toString('base64')}`]
}

function detectImage(buffer, fallbackMime = 'image/png') {
  if (buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return { mimeType: 'image/png', ext: '.png' }
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mimeType: 'image/jpeg', ext: '.jpg' }
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return { mimeType: 'image/webp', ext: '.webp' }
  }
  if (buffer.length >= 6 && buffer.toString('ascii', 0, 3) === 'GIF') {
    return { mimeType: 'image/gif', ext: '.gif' }
  }
  return { mimeType: fallbackMime, ext: fallbackMime === 'image/jpeg' ? '.jpg' : '.png' }
}

async function downloadImage(url) {
  let response
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs()),
      redirect: 'follow',
      headers: { 'User-Agent': 'Sigma/1.0' },
    })
  } catch (error) {
    throw new Error(`下载生成图片失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`下载生成图片失败: HTTP ${response.status}`)
  const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim()
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length === 0) throw new Error('下载生成图片失败: 内容为空')
  if (buffer.length > MAX_DOWNLOAD_BYTES) {
    throw new Error(`生成图片超过 ${Math.round(MAX_DOWNLOAD_BYTES / 1024 / 1024)}MB，拒绝保存`)
  }
  return { buffer, mimeType: mimeType.startsWith('image/') ? mimeType : '' }
}

async function requestGeneration(body) {
  const endpoint = `${baseUrl()}/image_generation`
  let response
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey()}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs()),
    })
  } catch (error) {
    throw new Error(
      `请求 MiniMax 生图失败: ${error instanceof Error ? error.message : String(error)}（endpoint: ${endpoint}）`,
    )
  }
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`MiniMax 生图返回非 JSON（HTTP ${response.status}）: ${text.slice(0, 300)}`)
  }
  if (!response.ok) {
    const detail = payload?.base_resp?.status_msg || payload?.message || text.slice(0, 300)
    throw new Error(`MiniMax 生图 HTTP ${response.status}: ${detail}`)
  }
  const base = payload?.base_resp
  if (base && base.status_code !== undefined && base.status_code !== 0) {
    throw new Error(`MiniMax 生图接口错误 ${base.status_code}: ${base.status_msg || '未知错误'}`)
  }
  return payload?.data ?? {}
}

async function generate(args) {
  ensureKey()
  const prompt = String(args.prompt ?? '').trim()
  if (!prompt) throw new Error('prompt 不能为空')
  const outputDir = String(args.output_dir ?? '').trim()
  if (!outputDir) throw new Error('output_dir 不能为空')

  const references = await resolveReferences(args.images)
  const selectedModel = String(args.model ?? '').trim() || model()
  const requested = String(args.size ?? '').trim()
  const aspectRatio = ASPECT_RATIOS.has(requested) ? requested : DEFAULT_RATIO
  const body = {
    model: selectedModel,
    prompt,
    aspect_ratio: aspectRatio,
    n: 1,
    response_format: 'base64',
    prompt_optimizer: true,
    aigc_watermark: args.watermark === true,
  }
  if (references.length > 0) {
    body.subject_reference = [{ type: 'character', image_file: references[0] }]
  }

  const data = await requestGeneration(body)
  let buffer
  let mimeType = ''
  const encoded = Array.isArray(data.image_base64) ? data.image_base64[0] : data.image_base64
  const urls = Array.isArray(data.image_urls) ? data.image_urls : []
  if (typeof encoded === 'string' && encoded.trim()) {
    buffer = Buffer.from(encoded, 'base64')
  } else if (typeof urls[0] === 'string' && urls[0].trim()) {
    const downloaded = await downloadImage(urls[0])
    buffer = downloaded.buffer
    mimeType = downloaded.mimeType
  } else {
    throw new Error('MiniMax 生图响应里既没有 image_base64 也没有 image_urls')
  }
  if (buffer.length === 0) throw new Error('MiniMax 生图返回的图片为空')

  const detected = detectImage(buffer, mimeType || 'image/png')
  const dir = resolveLocalPath(outputDir)
  await mkdir(dir, { recursive: true })
  const fileName = `image_${Date.now()}_${randomBytes(4).toString('hex')}${detected.ext}`
  const filePath = join(dir, fileName)
  await writeFile(filePath, buffer)

  const attached = args.preview !== false && buffer.length <= MAX_PREVIEW_BYTES
  const result = {
    provider: 'minimax',
    model: selectedModel,
    prompt,
    aspect_ratio: aspectRatio,
    mode: references.length > 0 ? 'image_to_image' : 'text_to_image',
    reference_count: references.length,
    file_path: filePath,
    file_name: fileName,
    mime_type: detected.mimeType,
    bytes: buffer.length,
    attached,
    ...(args.preview !== false && !attached
      ? { attach_skipped: `图片超过 ${Math.round(MAX_PREVIEW_BYTES / 1024 / 1024)}MB，未作为附件返回` }
      : {}),
    ...(Array.isArray(args.images) && args.images.length > 1
      ? { note: 'MiniMax 图生图只使用第一张参考图，其余已忽略' }
      : {}),
  }
  return {
    text: JSON.stringify(result, null, 2),
    images: attached ? [{ data: buffer.toString('base64'), mimeType: detected.mimeType }] : [],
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
      if (name === 'minimax_image_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      if (name === 'minimax_image_generate') {
        const outcome = await generate(args)
        const content = [{ type: 'text', text: outcome.text }]
        for (const image of outcome.images) {
          content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
        }
        respond(id, { content })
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
