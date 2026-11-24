#!/usr/bin/env node
/**
 * DeepSeek 语音合成 MCP server。
 *
 * 依赖为零：stdio + 一行一条 JSON-RPC。
 * 环境变量：
 *   DEEPSEEK_TTS_API_KEY            必填（DeepSeek 开放平台 API Key）
 *   DEEPSEEK_TTS_DEFAULT_VOICE      可选（未传 voice_id 时使用）
 * 文档：https://api-docs.deepseek.com/guides/tts
 */

import { writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve as resolvePath } from 'node:path'
import { DEFAULT_VOICE_ID, listVoices, resolveVoice } from './voices.mjs'

const API_URL = 'https://api.deepseek.com/v1/tools/tts'
const SERVER_INFO = { name: 'sigma-deepseek-tts', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'

function apiKey() {
  return (process.env.DEEPSEEK_TTS_API_KEY || '').trim()
}
function defaultVoice() {
  return (process.env.DEEPSEEK_TTS_DEFAULT_VOICE || '').trim()
}

const TOOLS = [
  {
    name: 'deepseek_tts_synthesize',
    description:
      'DeepSeek 语音合成：把文本转成 wav/pcm 音频文件。' +
      '支持中文（含粤语）、英、日、韩、马来、阿拉伯、印尼、泰、越语；语言由文本自动识别。' +
      `不传 voice_id 时使用默认配置，再空则用内置默认（${DEFAULT_VOICE_ID}）。` +
      '不支持字级时间戳与语速控制。',
    inputSchema: {
      type: 'object',
      required: ['text', 'output_path'],
      properties: {
        text: { type: 'string', description: '待合成文本，最多 10,000 计费字符（中文 1 字=2 字符）' },
        output_path: {
          type: 'string',
          description: '输出文件路径（绝对路径，或相对当前工作目录）。扩展名决定不了格式，请用 format 参数。',
        },
        voice_id: {
          type: 'string',
          description: '音色 ID：stella（女声，默认）或 tide（男声）。留空走默认配置。',
          enum: ['stella', 'tide'],
        },
        format: {
          type: 'string',
          description: '音频格式：wav（默认）或 pcm（16-bit 单声道 24kHz 裸数据）',
          enum: ['wav', 'pcm'],
        },
        filter_markdown: {
          type: 'boolean',
          description: '是否在读出前剥离 Markdown 格式，默认 true',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'deepseek_tts_list_voices',
    description: '列出 DeepSeek TTS 支持的音色（stella / tide）。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
]

async function synthesize(args) {
  const key = apiKey()
  if (!key) {
    return {
      isError: true,
      text:
        'API Key 未配置：请在 Sigma 的 MCP 设置里为 deepseek-tts 填写 DEEPSEEK_TTS_API_KEY，' +
        '保存后重连本 server。',
    }
  }

  const text = String(args.text ?? '').trim()
  if (!text) return { isError: true, text: 'text 不能为空' }
  const outputPath = String(args.output_path ?? '').trim()
  if (!outputPath) return { isError: true, text: 'output_path 不能为空' }

  const voiceId = resolveVoice(args.voice_id, defaultVoice())
  const format = args.format === 'pcm' ? 'pcm' : 'wav'
  const filterMarkdown = args.filter_markdown !== false

  let response
  try {
    response = await fetch(API_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text,
        voice_id: voiceId,
        format,
        filter_markdown: filterMarkdown,
      }),
      signal: AbortSignal.timeout(120_000),
    })
  } catch (error) {
    return {
      isError: true,
      text: `DeepSeek TTS 请求失败：${error instanceof Error ? error.message : String(error)}`,
    }
  }

  if (!response.ok) {
    const text = await response.text()
    return { isError: true, text: `DeepSeek TTS HTTP ${response.status}：${text.slice(0, 300)}` }
  }

  // 音频作为响应体流式返回；这里直接落到磁盘。
  const finalPath = resolvePath(outputPath)
  await mkdir(dirname(finalPath), { recursive: true })
  const audio = Buffer.from(await response.arrayBuffer())
  await writeFile(finalPath, audio)

  return {
    isError: false,
    text: JSON.stringify({
      output_path: finalPath,
      voice_id: voiceId,
      format,
      audio_bytes: audio.length,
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
    if (name === 'deepseek_tts_list_voices') {
      respond(id, {
        content: [{ type: 'text', text: JSON.stringify({ voices: listVoices(), default: DEFAULT_VOICE_ID }) }],
      })
      return
    }
    if (name === 'deepseek_tts_synthesize') {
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
