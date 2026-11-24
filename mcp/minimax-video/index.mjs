#!/usr/bin/env node
/**
 * MiniMax 影视级视频生成 MCP server。
 *
 * 按模型自动选择 API：
 *   - MiniMax-H3 / H3-Max → V2 异步接口，支持多模态参考
 *       POST /v2/video_generation
 *       GET  /v2/query/video_generation/{task_id}
 *   - MiniMax-Hailuo-* → V1 异步接口，支持文生视频与首/尾帧
 *       POST /v1/video_generation
 *       GET  /v1/query/video_generation
 *       GET  /v1/files/retrieve
 *
 * 环境变量：
 *   MINIMAX_VIDEO_API_KEY     必填
 *   MINIMAX_VIDEO_MODEL       可选，默认 MiniMax-H3
 *   MINIMAX_VIDEO_BASE_URL    可选，默认 https://api.minimaxi.com
 *   MINIMAX_VIDEO_TIMEOUT_MS  可选，默认 1800000（30 分钟）
 *   MINIMAX_VIDEO_POLL_MS     可选，默认 5000
 */

import { randomBytes } from 'node:crypto'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve as resolvePath } from 'node:path'

const SERVER_INFO = { name: 'sigma-minimax-video', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const DEFAULT_MODEL = 'MiniMax-H3'
const DEFAULT_BASE_URL = 'https://api.minimaxi.com'
const DEFAULT_DURATION = 6
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_POLL_MS = 5000
const MAX_IMAGE_BYTES = 20 * 1024 * 1024
const MAX_AUDIO_BYTES = 15 * 1024 * 1024
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024
const IMAGE_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}
const AUDIO_MIME = {
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
}
const H3_RATIOS = new Set(['adaptive', '21:9', '16:9', '4:3', '1:1', '3:4', '9:16'])

function env(name) {
  return String(process.env[name] ?? '').trim()
}

function apiKey() {
  return env('MINIMAX_VIDEO_API_KEY')
}

function model() {
  return env('MINIMAX_VIDEO_MODEL') || DEFAULT_MODEL
}

function baseUrl() {
  return (env('MINIMAX_VIDEO_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/u, '')
}

function timeoutMs() {
  const value = Number(env('MINIMAX_VIDEO_TIMEOUT_MS'))
  return Number.isFinite(value) && value >= 10000 ? value : DEFAULT_TIMEOUT_MS
}

function pollMs() {
  const value = Number(env('MINIMAX_VIDEO_POLL_MS'))
  return Number.isFinite(value) && value >= 500 ? value : DEFAULT_POLL_MS
}

function isH3(selected) {
  return /^minimax-h3/iu.test(selected)
}

const TOOLS = [
  {
    name: 'minimax_video_generate',
    description:
      'MiniMax 影视级视频生成：按模型自动选择 H3 多模态接口或 Hailuo 首尾帧接口，提交任务、轮询并把视频下载到本地。'
      + 'MiniMax-H3 / H3-Max：支持文生视频、首帧/首尾帧、多模态参考（参考图 reference_images、参考视频 reference_videos、参考音频 reference_audios），最高 2K。'
      + 'MiniMax-Hailuo-2.3 系列：支持文生视频与首/尾帧，不支持多模态参考。'
      + '参考视频必须是公网 URL；本地图片/音频会转成 Base64 Data URL。首尾帧与 reference_* 互斥。'
      + '注意：H3 需要按量计费 API Key，Token Plan 订阅 Key 不支持 H3。视频按秒计费，提交前先向用户确认。',
    inputSchema: {
      type: 'object',
      required: ['prompt', 'output_dir'],
      additionalProperties: false,
      properties: {
        prompt: { type: 'string', description: '视频提示词（必填）。可用 [运镜指令] 描述镜头运动' },
        output_dir: { type: 'string', description: '视频保存目录，绝对路径或相对当前工作目录；目录不存在会自动创建' },
        first_frame: { type: 'string', description: '首帧图片：本地路径、http(s) URL 或 data:image/...;base64' },
        last_frame: { type: 'string', description: '尾帧图片：本地路径、http(s) URL 或 data:image/...;base64' },
        reference_images: {
          type: 'array',
          items: { type: 'string' },
          description: '参考图列表（仅 H3）：本地路径、http(s) URL 或 data:image/...;base64',
        },
        reference_videos: {
          type: 'array',
          items: { type: 'string' },
          description: '参考视频列表（仅 H3），必须是公网 http(s) URL',
        },
        reference_audios: {
          type: 'array',
          items: { type: 'string' },
          description: '参考音频列表（仅 H3）：本地 wav/mp3、http(s) URL 或 data:audio/...;base64',
        },
        model: {
          type: 'string',
          description: `模型 ID，默认 ${DEFAULT_MODEL}。H3/H3-Max 走 V2 多模态；MiniMax-Hailuo-2.3 系列走 V1`,
        },
        resolution: {
          type: 'string',
          description: '分辨率：H3 支持 768P/2K；H3-Max 支持 480P/768P；Hailuo 支持 768P/1080P',
        },
        ratio: {
          type: 'string',
          enum: [...H3_RATIOS],
          description: '宽高比（仅 H3）：adaptive / 21:9 / 16:9 / 4:3 / 1:1 / 3:4 / 9:16；有首帧时由图片决定',
        },
        duration: { type: 'integer', minimum: 4, description: `视频时长（秒），默认 ${DEFAULT_DURATION}；H3 4~15，Hailuo 6/10` },
        watermark: { type: 'boolean', default: false, description: '是否添加 AIGC 水印，默认 false' },
        prompt_optimizer: { type: 'boolean', default: true, description: 'Hailuo 是否自动优化提示词，默认 true' },
        fast_pretreatment: { type: 'boolean', default: false, description: 'Hailuo 是否缩短提示词优化耗时，默认 false' },
        wait: { type: 'boolean', default: true, description: '是否等待完成并下载，默认 true；false 时只返回 task_id' },
        poll_interval_ms: { type: 'integer', minimum: 500, description: '轮询间隔（毫秒），默认使用配置值' },
        timeout_ms: { type: 'integer', minimum: 10000, description: '最长等待时间（毫秒），默认使用配置值' },
      },
    },
  },
  {
    name: 'minimax_video_query',
    description:
      '查询 MiniMax 视频任务状态；任务成功且提供 output_dir 时顺带下载视频。'
      + '适合 minimax_video_generate 用 wait=false 提交后，稍后再来取结果。',
    inputSchema: {
      type: 'object',
      required: ['task_id'],
      additionalProperties: false,
      properties: {
        task_id: { type: 'string', description: '创建任务时返回的 task_id' },
        model: { type: 'string', description: '提交任务时使用的模型；H3 走 V2，Hailuo 走 V1。不填使用配置里的默认模型' },
        output_dir: { type: 'string', description: '任务成功时把视频下载到这个目录；留空只查询状态' },
      },
    },
  },
  {
    name: 'minimax_video_status',
    description: '查看 MiniMax 视频生成配置：模型、服务端点、API Key 是否已配置。生成报错时先用它排查。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function status() {
  return {
    provider: 'minimax',
    model: model(),
    api_version: isH3(model()) ? 'v2 (H3)' : 'v1 (Hailuo)',
    base_url: baseUrl(),
    key_configured: apiKey() !== '',
    default_duration: DEFAULT_DURATION,
    timeout_ms: timeoutMs(),
    poll_interval_ms: pollMs(),
  }
}

function ensureKey() {
  if (!apiKey()) {
    throw new Error(
      '未配置 MiniMax API Key：请在 MCP 设置 → MiniMax 视频 → 凭据 中填写 MINIMAX_VIDEO_API_KEY'
      + '（MiniMax 平台 → 接口密钥），保存后重新加载。',
    )
  }
}

function resolveLocalPath(value) {
  return isAbsolute(value) ? value : resolvePath(process.cwd(), value)
}

/** 图片/音频可以本地转 Base64；视频只接受公网 URL。 */
async function resolveMedia(value, kind, label) {
  const text = String(value ?? '').trim()
  if (!text) throw new Error(`${label} 不能为空`)
  if (/^data:(image|audio)\//iu.test(text)) {
    if (kind === 'video') throw new Error(`${label} 不支持 Base64，请提供公网 URL`)
    return text
  }
  if (/^https?:\/\//iu.test(text)) return text
  if (kind === 'video') {
    throw new Error(`${label} 必须是公网 http(s) URL，不支持本地视频文件: ${text}`)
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
    throw new Error(`${label} 格式不支持（图片支持 jpg/jpeg/png/webp；音频支持 wav/mp3）: ${text}`)
  }
  const buffer = await readFile(filePath)
  return `data:${mime};base64,${buffer.toString('base64')}`
}

async function buildH3Content(args, hasFrame, hasReference) {
  const content = []
  const prompt = String(args.prompt ?? '').trim()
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
  return content
}

function h3Ratio(args, hasFrame, hasReference) {
  const requested = String(args.ratio ?? '').trim()
  if (hasFrame) return 'adaptive'
  if (requested && H3_RATIOS.has(requested)) {
    if (requested === 'adaptive' && !hasReference) return '16:9'
    return requested
  }
  return hasReference ? 'adaptive' : '16:9'
}

async function requestJson(url, init, label) {
  let response
  try {
    response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(60000),
    })
  } catch (error) {
    throw new Error(`${label}失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`${label}返回非 JSON（HTTP ${response.status}）: ${text.slice(0, 300)}`)
  }
  if (!response.ok) {
    const detail = payload?.error?.message || payload?.base_resp?.status_msg || payload?.message || text.slice(0, 300)
    throw new Error(`${label} HTTP ${response.status}: ${detail}`)
  }
  if (payload?.error) {
    throw new Error(`${label}: ${payload.error.message || JSON.stringify(payload.error)}`)
  }
  const base = payload?.base_resp
  if (base && base.status_code !== undefined && base.status_code !== 0) {
    throw new Error(`${label}业务错误 ${base.status_code}: ${base.status_msg || '未知错误'}`)
  }
  return payload
}

async function createH3Task(args, selectedModel, hasFrame, hasReference) {
  const content = await buildH3Content(args, hasFrame, hasReference)
  const body = {
    model: selectedModel,
    content,
    resolution: String(args.resolution ?? '').trim().toUpperCase() || '768P',
    duration: Number.isInteger(args.duration) && args.duration > 0 ? args.duration : DEFAULT_DURATION,
    ratio: h3Ratio(args, hasFrame, hasReference),
    aigc_watermark: args.watermark === true,
  }
  const payload = await requestJson(`${baseUrl()}/v2/video_generation`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey()}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  }, '提交 MiniMax 视频任务')
  const taskId = payload?.task_id || payload?.task?.id
  if (!taskId) throw new Error('MiniMax 视频接口没有返回 task_id')
  return { taskId: String(taskId), body }
}

async function queryH3Task(taskId) {
  const payload = await requestJson(
    `${baseUrl()}/v2/query/video_generation/${encodeURIComponent(taskId)}`,
    { headers: { Authorization: `Bearer ${apiKey()}`, Accept: 'application/json' } },
    '查询 MiniMax 视频任务',
  )
  return payload?.task ?? payload
}

async function createHailuoTask(args, selectedModel) {
  const duration = Number.isInteger(args.duration) && args.duration > 0 ? args.duration : DEFAULT_DURATION
  const resolution = String(args.resolution ?? '').trim().toUpperCase() || '768P'
  if (resolution !== '768P' && resolution !== '1080P') {
    throw new Error('Hailuo 的 resolution 只支持 768P 或 1080P')
  }
  if (duration !== 6 && duration !== 10) {
    throw new Error('Hailuo 的 duration 只支持 6 或 10 秒')
  }
  if (resolution === '1080P' && duration !== 6) {
    throw new Error('Hailuo 1080P 仅支持 6 秒时长')
  }
  const body = {
    model: selectedModel,
    prompt: String(args.prompt ?? '').trim(),
    duration,
    resolution,
    prompt_optimizer: args.prompt_optimizer !== false,
    fast_pretreatment: args.fast_pretreatment === true,
    aigc_watermark: args.watermark === true,
  }
  if (String(args.first_frame ?? '').trim()) {
    body.first_frame_image = await resolveMedia(args.first_frame, 'image', 'first_frame')
  }
  if (String(args.last_frame ?? '').trim()) {
    body.last_frame_image = await resolveMedia(args.last_frame, 'image', 'last_frame')
  }
  const payload = await requestJson(`${baseUrl()}/v1/video_generation`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey()}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
  }, '提交 Hailuo 视频任务')
  const taskId = payload?.task_id
  if (!taskId) throw new Error('MiniMax 视频接口没有返回 task_id')
  return { taskId: String(taskId), body }
}

async function queryHailuoTask(taskId) {
  const payload = await requestJson(
    `${baseUrl()}/v1/query/video_generation?task_id=${encodeURIComponent(taskId)}`,
    { headers: { Authorization: `Bearer ${apiKey()}`, Accept: 'application/json' } },
    '查询 Hailuo 视频任务',
  )
  return payload
}

async function retrieveHailuoFile(fileId) {
  const payload = await requestJson(
    `${baseUrl()}/v1/files/retrieve?file_id=${encodeURIComponent(fileId)}`,
    { headers: { Authorization: `Bearer ${apiKey()}`, Accept: 'application/json' } },
    '获取 Hailuo 视频下载地址',
  )
  const url = payload?.file?.download_url
  if (!url) throw new Error('MiniMax 没有返回视频下载地址')
  return String(url)
}

async function waitForTask(taskId, selectedModel, intervalMs, maxWaitMs) {
  const h3 = isH3(selectedModel)
  const deadline = Date.now() + maxWaitMs
  let lastStatus = ''
  for (;;) {
    if (h3) {
      const task = await queryH3Task(taskId)
      const state = String(task?.status ?? '').toLowerCase()
      lastStatus = state
      if (state === 'succeeded' || state === 'success') return { task }
      if (['failed', 'cancelled', 'canceled', 'expired'].includes(state)) {
        throw new Error(`MiniMax 视频任务 ${taskId} 失败（${state}）：${task?.error?.message || '未知原因'}`)
      }
    } else {
      const task = await queryHailuoTask(taskId)
      const state = String(task?.status ?? '').toLowerCase()
      lastStatus = state
      if (state === 'success' || state === 'succeeded') return { task }
      if (['fail', 'failed', 'cancelled', 'canceled'].includes(state)) {
        throw new Error(`MiniMax 视频任务 ${taskId} 生成失败（${task?.status}）`)
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(`MiniMax 视频任务 ${taskId} 等待超时，最后状态：${lastStatus || 'unknown'}`)
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
}

function videoExtension(url) {
  const match = /\.(mp4|mov)(?:$|\?)/iu.exec(url)
  return match ? `.${match[1].toLowerCase()}` : '.mp4'
}

async function downloadVideo(url, outputDir) {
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
  const fileName = `video_${Date.now()}_${randomBytes(4).toString('hex')}${videoExtension(url)}`
  const filePath = join(dir, fileName)
  await writeFile(filePath, buffer)
  return { filePath, fileName, bytes: buffer.length }
}

async function resolveHailuoVideoUrl(task) {
  if (task?.file_id) return retrieveHailuoFile(String(task.file_id))
  if (task?.video_url) return String(task.video_url)
  throw new Error('任务成功但没有返回 file_id 或 video_url')
}

function summarizeH3(task) {
  return {
    provider: 'minimax',
    api_version: 'v2',
    task_id: String(task?.id ?? task?.task_id ?? ''),
    model: String(task?.model ?? ''),
    status: String(task?.status ?? ''),
    resolution: String(task?.resolution ?? ''),
    ratio: String(task?.ratio ?? ''),
    duration: task?.duration ?? null,
    video_url: String(task?.content?.url ?? ''),
    usage: task?.usage ?? null,
    error: task?.error ?? null,
  }
}

function summarizeHailuo(task) {
  return {
    provider: 'minimax',
    api_version: 'v1',
    task_id: String(task?.task_id ?? task?.id ?? ''),
    status: String(task?.status ?? ''),
    duration: task?.duration ?? null,
    resolution: task?.resolution ?? null,
    video_width: task?.video_width ?? null,
    video_height: task?.video_height ?? null,
    file_id: task?.file_id ?? null,
    error: task?.base_resp ?? null,
  }
}

async function generate(args) {
  ensureKey()
  const prompt = String(args.prompt ?? '').trim()
  if (!prompt) throw new Error('prompt 不能为空')
  const outputDir = String(args.output_dir ?? '').trim()
  if (!outputDir) throw new Error('output_dir 不能为空')

  const selectedModel = String(args.model ?? '').trim() || model()
  const h3 = isH3(selectedModel)
  const hasFrame = Boolean(String(args.first_frame ?? '').trim() || String(args.last_frame ?? '').trim())
  const hasReference = ['reference_images', 'reference_videos', 'reference_audios']
    .some((key) => Array.isArray(args[key]) && args[key].length > 0)
  if (hasReference && hasFrame) {
    throw new Error('首帧/尾帧与 reference_images / reference_videos / reference_audios 不能同时使用，请二选一')
  }
  if (!h3 && hasReference) {
    throw new Error('当前模型不支持多模态参考：Hailuo 只支持文生视频与首/尾帧。请改用 MiniMax-H3，或去掉 reference_* 参数')
  }

  const created = h3
    ? await createH3Task(args, selectedModel, hasFrame, hasReference)
    : await createHailuoTask(args, selectedModel)
  const mode = hasFrame ? 'first_last_frame' : hasReference ? 'reference' : 'text_to_video'

  if (args.wait === false) {
    return {
      text: JSON.stringify({
        provider: 'minimax',
        task_id: created.taskId,
        status: 'submitted',
        model: selectedModel,
        api_version: h3 ? 'v2' : 'v1',
        mode,
        note: '任务已提交。稍后用 minimax_video_query 查询状态，并传 output_dir 下载视频。',
      }, null, 2),
    }
  }

  const interval = Number.isInteger(args.poll_interval_ms) && args.poll_interval_ms >= 500
    ? args.poll_interval_ms
    : pollMs()
  const maxWait = Number.isInteger(args.timeout_ms) && args.timeout_ms >= 10000
    ? args.timeout_ms
    : timeoutMs()
  const { task } = await waitForTask(created.taskId, selectedModel, interval, maxWait)
  const videoUrl = h3
    ? String(task?.content?.url ?? '')
    : await resolveHailuoVideoUrl(task)
  if (!videoUrl) throw new Error('任务成功但没有返回视频地址')
  const downloaded = await downloadVideo(videoUrl, outputDir)

  const summary = h3 ? summarizeH3(task) : summarizeHailuo(task)
  return {
    text: JSON.stringify({
      ...summary,
      task_id: created.taskId,
      video_url: videoUrl,
      file_path: downloaded.filePath,
      file_name: downloaded.fileName,
      bytes: downloaded.bytes,
      mode,
    }, null, 2),
  }
}

async function query(args) {
  ensureKey()
  const taskId = String(args.task_id ?? '').trim()
  if (!taskId) throw new Error('task_id 不能为空')
  const selectedModel = String(args.model ?? '').trim() || model()
  const h3 = isH3(selectedModel)
  const task = h3 ? await queryH3Task(taskId) : await queryHailuoTask(taskId)
  const summary = h3 ? summarizeH3(task) : summarizeHailuo(task)
  const state = summary.status.toLowerCase()
  const succeeded = h3
    ? (state === 'succeeded' || state === 'success')
    : (state === 'success' || state === 'succeeded')
  if (succeeded && String(args.output_dir ?? '').trim()) {
    const videoUrl = h3 ? String(task?.content?.url ?? '') : await resolveHailuoVideoUrl(task)
    if (!videoUrl) throw new Error('任务成功但没有返回视频地址')
    const downloaded = await downloadVideo(videoUrl, args.output_dir)
    return {
      text: JSON.stringify({
        ...summary,
        video_url: videoUrl,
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
      if (name === 'minimax_video_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      if (name === 'minimax_video_generate') {
        const outcome = await generate(args)
        respond(id, { content: [{ type: 'text', text: outcome.text }] })
        return
      }
      if (name === 'minimax_video_query') {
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
