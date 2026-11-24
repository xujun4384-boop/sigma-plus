#!/usr/bin/env node
/**
 * 豆包影视级视频生成（火山引擎 Ark / Seedance）MCP server。
 *
 * 基于官方「创建视频生成任务」异步接口：
 *   POST /contents/generations/tasks
 *   GET  /contents/generations/tasks/{id}
 *
 * 支持文生视频、首帧/首尾帧、全模态参考生视频（参考图/参考视频/参考音频），
 * 具体可用组合取决于所选 Seedance 模型。
 *
 * 环境变量：
 *   DOUBAO_VIDEO_API_KEY     必填
 *   DOUBAO_VIDEO_MODEL       可选，默认 doubao-seedance-2-0-fast-260128
 *   DOUBAO_VIDEO_BASE_URL    可选，默认 https://ark.cn-beijing.volces.com/api/v3
 *   DOUBAO_VIDEO_TIMEOUT_MS  可选，默认 1800000（30 分钟）
 *   DOUBAO_VIDEO_POLL_MS     可选，默认 5000
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve as resolvePath } from 'node:path'

const SERVER_INFO = { name: 'sigma-doubao-video', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const DEFAULT_MODEL = 'doubao-seedance-2-0-fast-260128'
const DEFAULT_BASE_URL = 'https://ark.cn-beijing.volces.com/api/v3'
const DEFAULT_RESOLUTION = '720p'
const DEFAULT_DURATION = 5
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_POLL_MS = 5000
const MAX_IMAGE_BYTES = 30 * 1024 * 1024
const MAX_AUDIO_BYTES = 15 * 1024 * 1024
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024
const IMAGE_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.gif': 'image/gif',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
}
const AUDIO_MIME = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
}

function env(name) {
  return String(process.env[name] ?? '').trim()
}

function apiKey() {
  return env('DOUBAO_VIDEO_API_KEY')
}

function model() {
  return env('DOUBAO_VIDEO_MODEL') || DEFAULT_MODEL
}

function baseUrl() {
  return (env('DOUBAO_VIDEO_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/u, '')
}

function timeoutMs() {
  const value = Number(env('DOUBAO_VIDEO_TIMEOUT_MS'))
  return Number.isFinite(value) && value >= 10000 ? value : DEFAULT_TIMEOUT_MS
}

function pollMs() {
  const value = Number(env('DOUBAO_VIDEO_POLL_MS'))
  return Number.isFinite(value) && value >= 500 ? value : DEFAULT_POLL_MS
}

const TOOLS = [
  {
    name: 'doubao_video_generate',
    description:
      '豆包 Seedance 影视级视频生成（火山引擎 Ark 异步任务）：提交任务、轮询到完成并把视频下载到本地。'
      + '支持：文生视频；首帧 / 首尾帧图生视频；全模态参考生视频（参考图 reference_images、参考视频 reference_videos、参考音频 reference_audios）。'
      + '首尾帧与 reference_* 互斥，不能同时使用。参考视频必须是公网 URL 或 asset://，本地图片/音频会转成 Base64。'
      + '不同 Seedance 模型支持的参考数量、分辨率、时长不同：2.5 支持最多 30 张参考图、30 秒；2.0 支持最多 9 张参考图、15 秒。'
      + '视频生成较慢且按秒计费，提交前先向用户确认模型、时长和分辨率。',
    inputSchema: {
      type: 'object',
      required: ['output_dir'],
      additionalProperties: false,
      properties: {
        prompt: { type: 'string', description: '视频提示词（中文建议 ≤500 字）。仅用参考素材时也可以留空，但至少要有一个输入' },
        output_dir: { type: 'string', description: '视频保存目录，绝对路径或相对当前工作目录；目录不存在会自动创建' },
        first_frame: { type: 'string', description: '首帧图片：本地路径、http(s) URL 或 data:image/...;base64' },
        last_frame: { type: 'string', description: '尾帧图片：本地路径、http(s) URL 或 data:image/...;base64' },
        reference_images: {
          type: 'array',
          items: { type: 'string' },
          description: '参考图列表（role=reference_image）。本地路径、http(s) URL 或 data:image/...;base64',
        },
        reference_videos: {
          type: 'array',
          items: { type: 'string' },
          description: '参考视频列表（role=reference_video），必须是公网 http(s) URL 或 asset:// 素材 ID',
        },
        reference_audios: {
          type: 'array',
          items: { type: 'string' },
          description: '参考音频列表（role=reference_audio）。本地 wav/mp3、http(s) URL 或 data:audio/...;base64',
        },
        model: { type: 'string', description: `Seedance 模型 ID，默认 ${DEFAULT_MODEL}；也可用账号下的 Endpoint ID` },
        resolution: { type: 'string', description: `分辨率，默认 ${DEFAULT_RESOLUTION}。2.5 支持 480p/720p/1080p；2.0 额外支持 4k` },
        ratio: { type: 'string', description: '宽高比：adaptive / 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16；有首帧时由图片决定' },
        duration: { type: 'integer', minimum: 1, description: `视频时长（秒），默认 ${DEFAULT_DURATION}；2.5 最长 30 秒，2.0 最长 15 秒` },
        generate_audio: { type: 'boolean', default: false, description: '是否生成同步音频（Seedance 2.5 / 2.0），默认 false' },
        watermark: { type: 'boolean', default: false, description: '是否添加 AI 水印，默认 false' },
        camera_fixed: { type: 'boolean', default: false, description: '是否固定镜头，默认 false' },
        seed: { type: 'integer', description: '随机种子，便于复现' },
        output_format: { type: 'string', enum: ['mp4', 'mov'], description: '输出格式（Seedance 2.5），默认 mp4' },
        return_last_frame: { type: 'boolean', default: false, description: '是否同时返回尾帧图片 URL（Seedance 2.5）' },
        wait: { type: 'boolean', default: true, description: '是否等待完成并下载，默认 true；false 时只返回 task_id' },
        poll_interval_ms: { type: 'integer', minimum: 500, description: '轮询间隔（毫秒），默认使用配置值' },
        timeout_ms: { type: 'integer', minimum: 10000, description: '最长等待时间（毫秒），默认使用配置值' },
      },
    },
  },
  {
    name: 'doubao_video_query',
    description:
      '查询豆包 Seedance 视频任务状态；任务成功且提供 output_dir 时顺带下载视频。'
      + '适合 doubao_video_generate 用 wait=false 提交后，稍后再来取结果。',
    inputSchema: {
      type: 'object',
      required: ['task_id'],
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', description: '创建任务时返回的 task_id' },
        output_dir: { type: 'string', description: '任务成功时把视频下载到这个目录；留空只查询状态' },
      },
    },
  },
  {
    name: 'doubao_video_status',
    description: '查看豆包视频生成配置：模型、服务端点、API Key 是否已配置。生成报错时先用它排查。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function status() {
  return {
    provider: 'doubao',
    model: model(),
    base_url: baseUrl(),
    key_configured: apiKey() !== '',
    default_resolution: DEFAULT_RESOLUTION,
    default_duration: DEFAULT_DURATION,
    timeout_ms: timeoutMs(),
    poll_interval_ms: pollMs(),
  }
}

function ensureKey() {
  if (!apiKey()) {
    throw new Error(
      '未配置火山引擎 API Key：请在 MCP 设置 → 豆包视频 → 凭据 中填写 DOUBAO_VIDEO_API_KEY'
      + '（火山引擎控制台 → Ark → API Key 管理），保存后重新加载。',
    )
  }
}

function resolveLocalPath(value) {
  return isAbsolute(value) ? value : resolvePath(process.cwd(), value)
}

/** 图片/音频可以本地转 Base64；视频只接受公网 URL 或素材 ID。 */
async function resolveMedia(value, kind, label) {
  const text = String(value ?? '').trim()
  if (!text) throw new Error(`${label} 不能为空`)
  if (/^data:(image|audio)\//iu.test(text)) {
    if (kind === 'video') throw new Error(`${label} 不支持 Base64，请提供公网 URL 或 asset://`)
    return text
  }
  if (/^https?:\/\//iu.test(text) || /^asset:\/\//iu.test(text)) return text
  if (kind === 'video') {
    throw new Error(`${label} 必须是公网 http(s) URL 或 asset:// 素材 ID，不支持本地视频文件: ${text}`)
  }

  const filePath = resolveLocalPath(text)
  let info
  try {
    info = await stat(filePath)
  } catch {
    throw new Error(`${label} 不存在: ${text}`)
  }
  if (!info.isFile()) throw new Error(`${label} 不是文件: ${text}`)
  const limit = kind === 'image' ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES
  if (info.size > limit) {
    throw new Error(`${label} 超过 ${Math.round(limit / 1024 / 1024)}MB: ${text}`)
  }
  const ext = extname(filePath).toLowerCase()
  const mime = kind === 'image' ? IMAGE_MIME[ext] : AUDIO_MIME[ext]
  if (!mime) {
    const supported = kind === 'image'
      ? 'jpg/jpeg/png/webp/bmp/tiff/gif/heic/heif'
      : 'wav/mp3'
    throw new Error(`${label} 格式不支持（支持 ${supported}）: ${text}`)
  }
  const buffer = await readFile(filePath)
  return `data:${mime};base64,${buffer.toString('base64')}`
}

async function buildContent(args) {
  const prompt = String(args.prompt ?? '').trim()
  const hasReference = ['reference_images', 'reference_videos', 'reference_audios']
    .some((key) => Array.isArray(args[key]) && args[key].length > 0)
  const hasFrame = Boolean(String(args.first_frame ?? '').trim() || String(args.last_frame ?? '').trim())
  if (hasReference && hasFrame) {
    throw new Error('首帧/尾帧与 reference_images / reference_videos / reference_audios 不能同时使用，请二选一')
  }

  const content = []
  if (prompt) content.push({ type: 'text', text: prompt })
  if (hasFrame) {
    if (String(args.first_frame ?? '').trim()) {
      content.push({
        type: 'image_url',
        role: 'first_frame',
        image_url: { url: await resolveMedia(args.first_frame, 'image', 'first_frame') },
      })
    }
    if (String(args.last_frame ?? '').trim()) {
      content.push({
        type: 'image_url',
        role: 'last_frame',
        image_url: { url: await resolveMedia(args.last_frame, 'image', 'last_frame') },
      })
    }
  }
  for (const [index, item] of (args.reference_images ?? []).entries()) {
    content.push({
      type: 'image_url',
      role: 'reference_image',
      image_url: { url: await resolveMedia(item, 'image', `reference_images[${index}]`) },
    })
  }
  for (const [index, item] of (args.reference_videos ?? []).entries()) {
    content.push({
      type: 'video_url',
      role: 'reference_video',
      video_url: { url: await resolveMedia(item, 'video', `reference_videos[${index}]`) },
    })
  }
  for (const [index, item] of (args.reference_audios ?? []).entries()) {
    content.push({
      type: 'audio_url',
      role: 'reference_audio',
      audio_url: { url: await resolveMedia(item, 'audio', `reference_audios[${index}]`) },
    })
  }
  if (content.length === 0) throw new Error('至少要提供 prompt、首尾帧或一个参考素材')
  return { content, hasFrame, hasReference }
}

function resolveRatio(args, hasFrame, hasReference) {
  const requested = String(args.ratio ?? '').trim()
  if (hasFrame) return 'adaptive'
  if (requested) {
    if (requested === 'adaptive' && !hasReference) return '16:9'
    return requested
  }
  return hasReference ? 'adaptive' : '16:9'
}

async function requestCreate(body) {
  const endpoint = `${baseUrl()}/contents/generations/tasks`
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
      signal: AbortSignal.timeout(60000),
    })
  } catch (error) {
    throw new Error(
      `提交豆包视频任务失败: ${error instanceof Error ? error.message : String(error)}（endpoint: ${endpoint}）`,
    )
  }
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`豆包视频接口返回非 JSON（HTTP ${response.status}）: ${text.slice(0, 300)}`)
  }
  if (!response.ok) {
    const detail = payload?.error?.message || payload?.message || text.slice(0, 300)
    throw new Error(`豆包视频接口 HTTP ${response.status}: ${detail}`)
  }
  if (payload?.error) {
    throw new Error(`豆包视频接口错误: ${payload.error.message || JSON.stringify(payload.error)}`)
  }
  const taskId = payload?.id || payload?.task_id
  if (!taskId) throw new Error('豆包视频接口没有返回任务 ID')
  return String(taskId)
}

async function requestQuery(taskId) {
  const endpoint = `${baseUrl()}/contents/generations/tasks/${encodeURIComponent(taskId)}`
  let response
  try {
    response = await fetch(endpoint, {
      headers: { Authorization: `Bearer ${apiKey()}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(60000),
    })
  } catch (error) {
    throw new Error(`查询豆包视频任务失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`豆包视频查询返回非 JSON（HTTP ${response.status}）: ${text.slice(0, 300)}`)
  }
  if (!response.ok) {
    const detail = payload?.error?.message || payload?.message || text.slice(0, 300)
    throw new Error(`豆包视频查询 HTTP ${response.status}: ${detail}`)
  }
  if (payload?.error) {
    throw new Error(`豆包视频查询错误: ${payload.error.message || JSON.stringify(payload.error)}`)
  }
  return payload
}

async function waitForTask(taskId, intervalMs, maxWaitMs) {
  const deadline = Date.now() + maxWaitMs
  let last = null
  for (;;) {
    const task = await requestQuery(taskId)
    last = task
    const state = String(task.status ?? '').toLowerCase()
    if (state === 'succeeded' || state === 'success') return task
    if (['failed', 'cancelled', 'canceled', 'expired'].includes(state)) {
      const message = task?.error?.message || task?.error || '未知原因'
      throw new Error(`豆包视频任务 ${taskId} 失败（${state}）：${message}`)
    }
    if (Date.now() >= deadline) {
      throw new Error(`豆包视频任务 ${taskId} 等待超时，最后状态：${last?.status ?? 'unknown'}`)
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

function videoExtension(url, format) {
  if (format === 'mov') return '.mov'
  if (format === 'mp4') return '.mp4'
  const match = /\.(mp4|mov)(?:$|\?)/iu.exec(url)
  return match ? `.${match[1].toLowerCase()}` : '.mp4'
}

async function downloadVideo(url, outputDir, format) {
  let response
  try {
    response = await fetch(url, {
      redirect: 'follow',
      headers: { 'User-Agent': 'Sigma/1.0' },
      signal: AbortSignal.timeout(10 * 60 * 1000),
    })
  } catch (error) {
    throw new Error(`下载生成视频失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  if (!response.ok) throw new Error(`下载生成视频失败: HTTP ${response.status}`)
  const length = Number(response.headers.get('content-length') || 0)
  if (length > MAX_DOWNLOAD_BYTES) throw new Error('生成视频超过 1GB，拒绝保存')
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length === 0) throw new Error('下载生成视频失败: 内容为空')
  if (buffer.length > MAX_DOWNLOAD_BYTES) throw new Error('生成视频超过 1GB，拒绝保存')

  const dir = resolveLocalPath(outputDir)
  await mkdir(dir, { recursive: true })
  const fileName = `video_${Date.now()}_${randomBytes(4).toString('hex')}${videoExtension(url, format)}`
  const filePath = join(dir, fileName)
  await writeFile(filePath, buffer)
  return { filePath, fileName, bytes: buffer.length }
}

function summarizeTask(task) {
  return {
    provider: 'doubao',
    task_id: String(task.id ?? ''),
    model: String(task.model ?? ''),
    status: String(task.status ?? ''),
    resolution: String(task.resolution ?? ''),
    ratio: String(task.ratio ?? ''),
    duration: task.duration ?? task.frames ?? null,
    fps: task.framespersecond ?? null,
    generate_audio: task.generate_audio ?? null,
    output_format: task.output_format ?? null,
    seed: task.seed ?? null,
    usage: task.usage ?? null,
    video_url: String(task?.content?.video_url ?? ''),
    last_frame_url: String(task?.content?.last_frame_url ?? ''),
    error: task.error ?? null,
  }
}

async function generate(args) {
  ensureKey()
  const outputDir = String(args.output_dir ?? '').trim()
  if (!outputDir) throw new Error('output_dir 不能为空')
  const { content, hasFrame, hasReference } = await buildContent(args)
  const selectedModel = String(args.model ?? '').trim() || model()
  const duration = Number.isInteger(args.duration) && args.duration > 0 ? args.duration : DEFAULT_DURATION
  const body = {
    model: selectedModel,
    content,
    resolution: String(args.resolution ?? '').trim().toLowerCase() || DEFAULT_RESOLUTION,
    ratio: resolveRatio(args, hasFrame, hasReference),
    duration,
    watermark: args.watermark === true,
    camera_fixed: args.camera_fixed === true,
    generate_audio: args.generate_audio === true,
  }
  if (Number.isInteger(args.seed)) body.seed = args.seed
  if (args.output_format === 'mp4' || args.output_format === 'mov') body.output_format = args.output_format
  if (args.return_last_frame === true) body.return_last_frame = true

  const taskId = await requestCreate(body)
  if (args.wait === false) {
    return {
      text: JSON.stringify({
        provider: 'doubao',
        task_id: taskId,
        status: 'submitted',
        model: selectedModel,
        mode: hasFrame ? 'first_last_frame' : hasReference ? 'reference' : 'text_to_video',
        note: '任务已提交。稍后用 doubao_video_query 查询状态，并传 output_dir 下载视频。',
      }, null, 2),
    }
  }

  const interval = Number.isInteger(args.poll_interval_ms) && args.poll_interval_ms >= 500
    ? args.poll_interval_ms
    : pollMs()
  const maxWait = Number.isInteger(args.timeout_ms) && args.timeout_ms >= 10000
    ? args.timeout_ms
    : timeoutMs()
  const task = await waitForTask(taskId, interval, maxWait)
  const videoUrl = String(task?.content?.video_url ?? '')
  if (!videoUrl) throw new Error('任务成功但没有返回 video_url')
  const downloaded = await downloadVideo(videoUrl, outputDir, body.output_format)
  return {
    text: JSON.stringify({
      ...summarizeTask(task),
      file_path: downloaded.filePath,
      file_name: downloaded.fileName,
      bytes: downloaded.bytes,
      mode: hasFrame ? 'first_last_frame' : hasReference ? 'reference' : 'text_to_video',
    }, null, 2),
  }
}

async function query(args) {
  ensureKey()
  const taskId = String(args.task_id ?? '').trim()
  if (!taskId) throw new Error('task_id 不能为空')
  const task = await requestQuery(taskId)
  const summary = summarizeTask(task)
  const state = summary.status.toLowerCase()
  if ((state === 'succeeded' || state === 'success')
    && String(args.output_dir ?? '').trim()) {
    if (!summary.video_url) throw new Error('任务成功但没有返回 video_url')
    const downloaded = await downloadVideo(summary.video_url, args.output_dir, summary.output_format)
    return {
      text: JSON.stringify({
        ...summary,
        file_path: downloaded.filePath,
        file_name: downloaded.fileName,
        bytes: downloaded.bytes,
      }, null, 2),
    }
  }
  return { text: JSON.stringify(summary, null, 2) }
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
      if (name === 'doubao_video_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      if (name === 'doubao_video_generate') {
        const outcome = await generate(args)
        respond(id, { content: [{ type: 'text', text: outcome.text }] })
        return
      }
      if (name === 'doubao_video_query') {
        const outcome = await query(args)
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
