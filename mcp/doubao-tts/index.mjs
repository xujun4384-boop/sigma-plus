#!/usr/bin/env node
/**
 * 豆包语音合成（火山引擎 openspeech）MCP server。
 *
 * 依赖为零：stdio + 一行一条 JSON-RPC。
 * API Key 与默认音色均由宿主通过环境变量注入：
 *   DOUBAO_TTS_API_KEY            必填（火山 openspeech 控制台 → API Key 管理）
 *   DOUBAO_TTS_DEFAULT_SPEAKER    可选（未传 speaker 参数时使用）
 * 本进程不会把 key 写进任何输出。
 */

import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve as resolvePath } from 'node:path'
import {
  DEFAULT_RESOURCE_ID,
  DEFAULT_VOICE_ID,
  RESOURCE_TTS_1_0,
  listVoices,
  resolveResource,
  resolveVoice,
} from './voices.mjs'

const API_URL = 'https://openspeech.bytedance.com/api/v3/tts/unidirectional'
const SERVER_INFO = { name: 'sigma-doubao-tts', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
/** 流式接口成功码（非流式示例为 0，实际流式返回 20000000） */
const OK_CODES = new Set([0, 20000000])

function apiKey() {
  return (process.env.DOUBAO_TTS_API_KEY || '').trim()
}

function defaultSpeaker() {
  return (process.env.DOUBAO_TTS_DEFAULT_SPEAKER || '').trim()
}

const TOOLS = [
  {
    name: 'doubao_tts_synthesize',
    description:
      '豆包语音合成：把文本转成 mp3 旁白，返回字级时间戳。' +
      '时间戳可用于逐字字幕对齐或按旁白时长反推分镜时长。' +
      `不传 speaker 时使用环境变量 DOUBAO_TTS_DEFAULT_SPEAKER，再空则用内置默认（${DEFAULT_VOICE_ID}）。`,
    inputSchema: {
      type: 'object',
      required: ['text', 'output_path'],
      properties: {
        text: { type: 'string', description: '待合成的旁白文本' },
        output_path: {
          type: 'string',
          description: '输出 mp3 路径（绝对路径，或相对当前工作目录）',
        },
        speaker: {
          type: 'string',
          description:
            '音色 ID。留空走默认配置。常见音色：' +
            listVoices()
              .map((v) => `${v.id}（${v.label}）`)
              .join('、'),
        },
        speech_rate: {
          type: 'integer',
          description: '语速 -50~100；100=2 倍速，-50=0.5 倍速；0 或不填为原速',
          minimum: -50,
          maximum: 100,
        },
        loudness_rate: {
          type: 'integer',
          description: '音量 -50~100；0 或不填为原音量',
          minimum: -50,
          maximum: 100,
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'doubao_tts_list_voices',
    description:
      '列出内置音色注册表（id、中文名、所属 resource_id）。音色 ID 是自由字符串，用户也可以使用未登记的自定义音色。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

function makeUuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID()
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`
}

async function synthesize(args) {
  const key = apiKey()
  if (!key) {
    return {
      isError: true,
      text:
        'API Key 未配置：请在 Sigma 的 MCP 设置里为 doubao-tts 填写 DOUBAO_TTS_API_KEY ' +
        '（火山引擎 openspeech 控制台 → API Key 管理），保存后重连本 server。',
    }
  }

  const text = String(args.text ?? '').trim()
  if (!text) return { isError: true, text: 'text 不能为空' }
  const outputPath = String(args.output_path ?? '').trim()
  if (!outputPath) return { isError: true, text: 'output_path 不能为空' }

  const speaker = resolveVoice(args.speaker, defaultSpeaker())
  const resourceId = resolveResource(speaker)
  const speechRate = Number.isFinite(args.speech_rate) ? Number(args.speech_rate) : 0
  const loudnessRate = Number.isFinite(args.loudness_rate) ? Number(args.loudness_rate) : 0

  const audioParams = {
    format: 'mp3',
    sample_rate: 24000,
    enable_subtitle: true,
  }
  // 1.0 音色需显式开启字级时间戳；2.0 默认返回
  if (resourceId === RESOURCE_TTS_1_0) audioParams.enable_timestamp = true
  if (speechRate) audioParams.speech_rate = speechRate
  if (loudnessRate) audioParams.loudness_rate = loudnessRate

  const body = {
    req_params: { text, speaker, audio_params: audioParams },
  }

  let response
  try {
    response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'X-Api-Key': key,
        'X-Api-Resource-Id': resourceId,
        'X-Api-Request-Id': makeUuid(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120_000),
    })
  } catch (error) {
    return {
      isError: true,
      text: `豆包 TTS 请求失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  const raw = await response.text()
  if (!response.ok) {
    return {
      isError: true,
      text: `豆包 TTS HTTP ${response.status}：${raw.slice(0, 300)}`,
    }
  }

  // 单向流式接口返回 NDJSON：每行一个 JSON 对象
  const chunks = []
  const words = []
  let code
  let message = ''
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let obj
    try {
      obj = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (obj?.data) chunks.push(Buffer.from(obj.data, 'base64'))
    // 流式接口对每个分句返回一条 sentence.words，必须累积
    const sentence = obj?.sentence
    if (sentence && Array.isArray(sentence.words) && sentence.words.length > 0) {
      words.push(...sentence.words)
    }
    if (obj?.code !== undefined && obj?.code !== null) code = obj.code
    if (obj?.message) message = String(obj.message)
  }

  if (chunks.length === 0) {
    return {
      isError: true,
      text: `豆包 TTS 未返回音频（code=${code ?? '未知'}, message=${message || '无'}）`,
    }
  }
  if (code !== undefined && !OK_CODES.has(code)) {
    return { isError: true, text: `豆包 TTS 返回错误（code=${code}）：${message}` }
  }

  const audio = Buffer.concat(chunks)
  const finalPath = resolvePath(outputPath)
  await mkdir(dirname(finalPath), { recursive: true })
  await writeFile(finalPath, audio)

  const duration = words.length > 0 ? Number(words[words.length - 1]?.endTime ?? 0) : 0
  const result = {
    output_path: finalPath,
    speaker,
    resource_id: resourceId,
    duration,
    audio_bytes: audio.length,
    words,
  }
  return { isError: false, text: JSON.stringify(result) }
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
    if (name === 'doubao_tts_list_voices') {
      respond(id, {
        content: [{ type: 'text', text: JSON.stringify({ voices: listVoices(), default: DEFAULT_VOICE_ID, default_resource: DEFAULT_RESOURCE_ID }) }],
      })
      return
    }
    if (name === 'doubao_tts_synthesize') {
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
