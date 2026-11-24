#!/usr/bin/env node
/**
 * MiniMax 语音合成（T2A v2）MCP server。
 *
 * 依赖为零：stdio + 一行一条 JSON-RPC。
 * 环境变量：
 *   MINIMAX_TTS_API_KEY            必填
 *   MINIMAX_TTS_DEFAULT_VOICE      可选（未传 voice_id 时使用）
 *   MINIMAX_TTS_DEFAULT_MODEL      可选（默认 speech-2.8-hd）
 *   MINIMAX_TTS_ENDPOINT           可选（默认 https://api.minimaxi.com；
 *                                  国际版用 https://api.minimax.io）
 * 文档：https://platform.minimaxi.com/document/T2A%20Large%20v2
 */

import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve as resolvePath } from 'node:path'
import {
  DEFAULT_MODEL,
  DEFAULT_VOICE_ID,
  listModels,
  listVoices,
  resolveModel,
  resolveVoice,
} from './voices.mjs'

// 默认走国内版（minimaxi.com，sk-cp- 开头的 key）；
// 国际版（minimax.io）用户需在配置里把端点改成 https://api.minimax.io。
const DEFAULT_ENDPOINT = 'https://api.minimaxi.com'
const API_PATH = '/v1/t2a_v2'
const SERVER_INFO = { name: 'sigma-minimax-tts', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'

function apiKey() {
  return (process.env.MINIMAX_TTS_API_KEY || '').trim()
}
function defaultVoice() {
  return (process.env.MINIMAX_TTS_DEFAULT_VOICE || '').trim()
}
function defaultModel() {
  return (process.env.MINIMAX_TTS_DEFAULT_MODEL || '').trim()
}
function endpoint() {
  return (process.env.MINIMAX_TTS_ENDPOINT || DEFAULT_ENDPOINT).replace(/\/+$/u, '')
}

const TOOLS = [
  {
    name: 'minimax_tts_synthesize',
    description:
      'MiniMax 语音合成（T2A v2）：把文本转成 mp3/wav/flac 音频，返回字级时间戳。' +
      `不传 voice_id 时使用默认配置，再空则用内置默认（${DEFAULT_VOICE_ID}）。` +
      '支持 speed/vol/pitch 调节，支持中英日韩等多种语言。',
    inputSchema: {
      type: 'object',
      required: ['text', 'output_path'],
      properties: {
        text: { type: 'string', description: '待合成文本，< 10,000 字符；分段用换行；可插入 <#秒#> 做停顿' },
        output_path: { type: 'string', description: '输出音频文件路径（绝对或相对当前工作目录）' },
        voice_id: { type: 'string', description: '音色 ID。留空走默认配置。调用 minimax_tts_list_voices 查看注册表，或使用未登记的自定义/复刻音色。' },
        model: {
          type: 'string',
          description: `模型版本，默认 ${DEFAULT_MODEL}`,
          enum: listModels().map((m) => m.id),
        },
        speed: { type: 'number', description: '语速 0.5~2.0，默认 1.0', minimum: 0.5, maximum: 2.0 },
        vol: { type: 'number', description: '音量 0.1~10.0，默认 1.0', minimum: 0.1, maximum: 10.0 },
        pitch: { type: 'integer', description: '音高 -12~12（半音），默认 0', minimum: -12, maximum: 12 },
        format: { type: 'string', description: '音频格式：mp3（默认）/ wav / flac', enum: ['mp3', 'wav', 'flac'] },
        sample_rate: { type: 'integer', description: '采样率，默认 32000', enum: [8000, 16000, 22050, 24000, 32000, 44100] },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'minimax_tts_list_voices',
    description: '列出 MiniMax 内置音色与可用模型版本。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

async function synthesize(args) {
  const key = apiKey()
  if (!key) {
    return {
      isError: true,
      text:
        'API Key 未配置：请在 Sigma 的 MCP 设置里为 minimax-tts 填写 MINIMAX_TTS_API_KEY，' +
        '保存后重连本 server。',
    }
  }

  const text = String(args.text ?? '').trim()
  if (!text) return { isError: true, text: 'text 不能为空' }
  const outputPath = String(args.output_path ?? '').trim()
  if (!outputPath) return { isError: true, text: 'output_path 不能为空' }

  const voiceId = resolveVoice(args.voice_id, defaultVoice())
  const model = resolveModel(args.model, defaultModel())
  const format = ['mp3', 'wav', 'flac'].includes(args.format) ? args.format : 'mp3'
  const sampleRate = Number.isFinite(args.sample_rate) ? Number(args.sample_rate) : 32000

  const voiceSetting = { voice_id: voiceId }
  if (Number.isFinite(args.speed)) voiceSetting.speed = Number(args.speed)
  if (Number.isFinite(args.vol)) voiceSetting.vol = Number(args.vol)
  if (Number.isInteger(args.pitch)) voiceSetting.pitch = Number(args.pitch)

  const body = {
    model,
    text,
    stream: false,
    voice_setting: voiceSetting,
    audio_setting: {
      format,
      sample_rate: sampleRate,
      bitrate: 128000,
      channel: 1,
    },
    // 字级时间戳：非流式下通过 subtitle_file URL 返回
    subtitle_enable: true,
    subtitle_type: 'word',
    output_format: 'hex',
    language_boost: 'auto',
  }

  let response
  try {
    response = await fetch(endpoint() + API_PATH, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    })
  } catch (error) {
    return {
      isError: true,
      text: `MiniMax TTS 请求失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const raw = await response.text()
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    return { isError: true, text: `MiniMax TTS 返回非 JSON（HTTP ${response.status}）：${raw.slice(0, 200)}` }
  }

  const statusCode = payload?.base_resp?.status_code
  if (statusCode !== 0) {
    const msg = payload?.base_resp?.status_msg ?? ''
    return { isError: true, text: `MiniMax TTS 错误（${statusCode}）：${msg}` }
  }
  const audioHex = payload?.data?.audio
  if (!audioHex) {
    return { isError: true, text: 'MiniMax TTS 未返回音频数据' }
  }

  const audio = Buffer.from(audioHex, 'hex')
  const finalPath = resolvePath(outputPath)
  await mkdir(dirname(finalPath), { recursive: true })
  await writeFile(finalPath, audio)

  // 字幕文件：非流式下通过 URL 返回（24h 有效）。下载并解析为字级时间戳。
  // 实际结构：[{ text, time_begin, time_end, timestamped_words: [{word, time_begin, time_end, ...}, ...] }, ...]
  const words = []
  let duration = 0
  const subtitleUrl = payload?.data?.subtitle_file
  if (subtitleUrl) {
    try {
      const subResp = await fetch(subtitleUrl, { signal: AbortSignal.timeout(15_000) })
      if (subResp.ok) {
        const subText = await subResp.text()
        const segments = JSON.parse(subText)
        if (Array.isArray(segments)) {
          for (const segment of segments) {
            const list = Array.isArray(segment?.timestamped_words) ? segment.timestamped_words : []
            for (const item of list) {
              const start = Number(item.time_begin ?? 0)
              const end = Number(item.time_end ?? 0)
              words.push({
                word: String(item.word ?? ''),
                startTime: start / 1000,
                endTime: end / 1000,
              })
            }
          }
        }
        if (words.length > 0) duration = words[words.length - 1].endTime
      }
    } catch {
      // 字幕拉取失败不致命：音频已落盘
    }
  }

  const extra = payload?.extra_info ?? {}
  return {
    isError: false,
    text: JSON.stringify({
      output_path: finalPath,
      voice_id: voiceId,
      model,
      format,
      duration: duration || Number(extra.audio_length ?? 0) / 1000,
      audio_bytes: audio.length,
      audio_length_ms: extra.audio_length,
      usage_characters: extra.usage_characters,
      trace_id: payload?.trace_id,
      words,
    }),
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
    if (name === 'minimax_tts_list_voices') {
      respond(id, {
        content: [{
          type: 'text',
          text: JSON.stringify({
            voices: listVoices(),
            models: listModels(),
            default_voice: DEFAULT_VOICE_ID,
            default_model: DEFAULT_MODEL,
          }),
        }],
      })
      return
    }
    if (name === 'minimax_tts_synthesize') {
      try {
        const outcome = await synthesize(args)
        respond(id, {
          content: [{ type: 'text', text: outcome.text }],
          ...(outcome.isError ? { isError: true } : {}),
        })
      } catch (error) {
        respondError(id, -32603, error instanceof Error ? error.message : String(error))
      }
      return
    }
    respondError(id, -32602, `未知工具: ${String(name)}`)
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
