#!/usr/bin/env node
/**
 * 豆包生图（火山引擎 Ark / Seedream）MCP server。
 *
 * 零依赖：stdio + 一行一条 JSON-RPC。
 * 支持文生图与图生图（参考图可以是本地文件、http(s) URL 或 data URL）。
 *
 * 环境变量：
 *   DOUBAO_IMAGE_API_KEY    必填，火山引擎 Ark API Key
 *   DOUBAO_IMAGE_MODEL      可选，默认 doubao-seedream-4-5-251128
 *   DOUBAO_IMAGE_BASE_URL   可选，默认 https://ark.cn-beijing.volces.com/api/v3
 *   DOUBAO_IMAGE_TIMEOUT_MS 可选，默认 180000
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve as resolvePath } from 'node:path'

const SERVER_INFO = { name: 'sigma-doubao-image', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const DEFAULT_MODEL = 'doubao-seedream-4-5-251128'
const DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
const DEFAULT_SIZE = '2K'
const DEFAULT_TIMEOUT_MS = 180000
const MAX_REFERENCE_IMAGES = 14
const MAX_REFERENCE_BYTES = 10 * 1024 * 1024
const MAX_DOWNLOAD_BYTES = 30 * 1024 * 1024
const MAX_PREVIEW_BYTES = 6 * 1024 * 1024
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
  return env('DOUBAO_IMAGE_API_KEY')
}

function model() {
  return env('DOUBAO_IMAGE_MODEL') || DEFAULT_MODEL
}

function baseUrl() {
  return (env('DOUBAO_IMAGE_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/u, '')
}

function timeoutMs() {
  const value = Number(env('DOUBAO_IMAGE_TIMEOUT_MS'))
  return Number.isFinite(value) && value >= 1000 ? value : DEFAULT_TIMEOUT_MS
}

const TOOLS = [
  {
    name: 'doubao_image_generate',
    description:
      '豆包 Seedream 生图（火山引擎 Ark）：根据提示词生成图片，支持文生图、图生图和最多 14 张参考图融合。'
      + '生成后把图片保存到 output_dir，并把图片本身作为附件返回，方便直接查看。'
      + '不传 images 是文生图；传 images 是图生图/多图融合。'
      + 'size 支持 1K / 2K / 4K 或宽x高（如 2048x1152）。'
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
            '参考图列表（图生图/多图融合时使用），每项可以是本地文件路径、http(s) URL 或 data:image/...;base64。'
            + '最多 14 张，单张不超过 10MB。',
        },
        size: {
          type: 'string',
          description: `输出尺寸或分辨率，默认 ${DEFAULT_SIZE}。支持 1K / 2K / 4K 或宽x高，例如 2048x1152`,
        },
        model: { type: 'string', description: `模型 ID，默认使用配置里的模型（${DEFAULT_MODEL}）` },
        watermark: { type: 'boolean', default: false, description: '是否加 AI 生成水印，默认 false' },
        preview: { type: 'boolean', default: true, description: '是否把生成图片作为附件返回，默认 true' },
      },
    },
  },
  {
    name: 'doubao_image_status',
    description: '查看豆包生图配置：模型、服务端点、API Key 是否已配置。生图报错时先用它排查。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function status() {
  return {
    provider: 'doubao',
    model: model(),
    base_url: baseUrl(),
    key_configured: apiKey() !== '',
    default_size: DEFAULT_SIZE,
    max_reference_images: MAX_REFERENCE_IMAGES,
    timeout_ms: timeoutMs(),
  }
}

function ensureKey() {
  if (!apiKey()) {
    throw new Error(
      '未配置火山引擎 API Key：请在 MCP 设置 → 豆包生图 → 凭据 中填写 DOUBAO_IMAGE_API_KEY'
      + '（火山引擎控制台 → Ark → API Key 管理），保存后重新加载。',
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
  if (images.length > MAX_REFERENCE_IMAGES) {
    throw new Error(`参考图最多 ${MAX_REFERENCE_IMAGES} 张，当前 ${images.length} 张`)
  }
  const references = []
  for (let index = 0; index < images.length; index += 1) {
    const raw = images[index]
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new Error(`第 ${index + 1} 张参考图为空或不是字符串`)
    }
    const value = raw.trim()
    if (value.startsWith('data:image/')) {
      references.push(value)
      continue
    }
    if (/^https?:\/\//iu.test(value)) {
      references.push(value)
      continue
    }
    const filePath = resolveLocalPath(value)
    let info
    try {
      info = await stat(filePath)
    } catch {
      throw new Error(`第 ${index + 1} 张参考图不存在: ${value}`)
    }
    if (!info.isFile()) throw new Error(`第 ${index + 1} 张参考图不是文件: ${value}`)
    if (info.size > MAX_REFERENCE_BYTES) {
      throw new Error(`第 ${index + 1} 张参考图超过 ${Math.round(MAX_REFERENCE_BYTES / 1024 / 1024)}MB: ${value}`)
    }
    const mime = EXT_MIME[extname(filePath).toLowerCase()]
    if (!mime) {
      throw new Error(`第 ${index + 1} 张参考图格式不支持（支持 png/jpg/jpeg/webp/gif/bmp）: ${value}`)
    }
    const buffer = await readFile(filePath)
    references.push(`data:${mime};base64,${buffer.toString('base64')}`)
  }
  return references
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
  const endpoint = `${baseUrl()}/images/generations`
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
      `请求豆包生图失败: ${error instanceof Error ? error.message : String(error)}（endpoint: ${endpoint}）`,
    )
  }
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`豆包生图返回非 JSON（HTTP ${response.status}）: ${text.slice(0, 300)}`)
  }
  if (!response.ok) {
    const detail = payload?.error?.message || payload?.message || text.slice(0, 300)
    throw new Error(`豆包生图 HTTP ${response.status}: ${detail}`)
  }
  if (payload?.error) {
    throw new Error(`豆包生图接口错误: ${payload.error.message || JSON.stringify(payload.error)}`)
  }
  const item = Array.isArray(payload?.data) ? payload.data[0] : undefined
  if (!item) throw new Error('豆包生图没有返回图片数据，请确认模型已开通并支持当前参数')
  return item
}

async function generate(args) {
  ensureKey()
  const prompt = String(args.prompt ?? '').trim()
  if (!prompt) throw new Error('prompt 不能为空')
  const outputDir = String(args.output_dir ?? '').trim()
  if (!outputDir) throw new Error('output_dir 不能为空')

  const references = await resolveReferences(args.images)
  const selectedModel = String(args.model ?? '').trim() || model()
  const size = String(args.size ?? '').trim() || DEFAULT_SIZE
  const body = {
    model: selectedModel,
    prompt,
    size,
    response_format: 'url',
    watermark: args.watermark === true,
  }
  if (references.length === 1) body.image = references[0]
  if (references.length > 1) body.image = references

  const item = await requestGeneration(body)
  let buffer
  let mimeType = ''
  if (typeof item.b64_json === 'string' && item.b64_json.trim()) {
    buffer = Buffer.from(item.b64_json, 'base64')
  } else if (typeof item.url === 'string' && item.url.trim()) {
    const downloaded = await downloadImage(item.url)
    buffer = downloaded.buffer
    mimeType = downloaded.mimeType
  } else {
    throw new Error('豆包生图响应里既没有 url 也没有 b64_json')
  }
  if (buffer.length === 0) throw new Error('豆包生图返回的图片为空')

  const detected = detectImage(buffer, mimeType || 'image/png')
  const dir = resolveLocalPath(outputDir)
  await mkdir(dir, { recursive: true })
  const fileName = `image_${Date.now()}_${randomBytes(4).toString('hex')}${detected.ext}`
  const filePath = join(dir, fileName)
  await writeFile(filePath, buffer)

  const attached = args.preview !== false && buffer.length <= MAX_PREVIEW_BYTES
  const result = {
    provider: 'doubao',
    model: selectedModel,
    prompt,
    size,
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
      if (name === 'doubao_image_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      if (name === 'doubao_image_generate') {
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
