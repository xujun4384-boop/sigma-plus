import { existsSync } from 'node:fs'
import { isAbsolute, normalize, resolve } from 'node:path'
import type { LlmMessage } from '@sigma-plus/core'

/**
 * 确定性上下文锚点：压缩时由代码（不调用模型）从被折叠的历史里提取
 * 「最近用户消息原文」与「最近涉及的文件路径」，附在 checkpoint 后面。
 *
 * 作用是在摘要模型漏写时兜底，保证用户意图与动过的文件不会随折叠消失；
 * 输出有严格条数与长度上限，不把文件全文或大段历史塞回上下文。
 */

export const CONTEXT_ANCHOR_TITLE = '【上下文锚点（确定性生成）】'

export interface ContextAnchorOptions {
  /** 最多保留几条最近的真实用户消息。 */
  maxUserMessages?: number
  /** 单条用户消息最多保留多少字符（超出截断并标注）。 */
  maxUserMessageChars?: number
  /** 最多列出多少个最近涉及的文件路径。 */
  maxFiles?: number
}

export const ANCHOR_DEFAULTS = {
  maxUserMessages: 2,
  maxUserMessageChars: 1800,
  maxFiles: 10,
} as const

export interface ContextAnchor {
  userMessages: string[]
  files: string[]
}

/** 宿主注入消息带 source；只有没有 source 的 user 消息才算真实用户输入。 */
function isRealUserMessage(message: LlmMessage): message is Extract<LlmMessage, { role: 'user' }> {
  return message.role === 'user' && message.source === undefined && message.content.trim() !== ''
}

function clipText(text: string, maxChars: number): string {
  const normalized = text.replace(/\r\n/gu, '\n').trim()
  if (normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, maxChars)}…（原消息共 ${normalized.length} 字符，已截断）`
}

function parseArguments(raw: unknown): unknown {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return undefined
  }
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
  if (depth > 8) return
  if (typeof value === 'string') {
    out.push(value)
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStrings(item, out, depth + 1)
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const item of Object.values(value as Record<string, unknown>)) collectStrings(item, out, depth + 1)
  }
}

/** 判断一个字符串是否是可能的文件路径（不按工具名或字段名硬编码，只看值的形态）。 */
function looksLikePath(value: string): boolean {
  if (value.length === 0 || value.length > 320) return false
  if (/[\0\r\n]/u.test(value)) return false
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/u.test(value)) {
    // Windows 盘符（C:\...）之外带协议前缀的值（URL、data: 等）不当作路径。
    return /^[a-zA-Z]:[\\/]/u.test(value)
  }
  if (/^(?:\\\\|\/)/u.test(value)) return true
  if (!/[\\/]/u.test(value)) return false
  // 相对路径：排除带空白或 Shell/表达式元字符的片段，避免把命令或代码误当路径。
  if (/[\s"'`$|&;<>(){}*?]/u.test(value)) return false
  return !/^[-]/.test(value)
}

/** 从工具调用参数中通用提取最近涉及的现存文件路径（最新的在前）。 */
export function extractTouchedFiles(
  messages: readonly LlmMessage[],
  cwd: string,
  maxFiles: number = ANCHOR_DEFAULTS.maxFiles,
): string[] {
  if (maxFiles <= 0) return []
  const candidates: string[] = []
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const block of message.content) {
      if (block.type !== 'toolCall') continue
      const parsed = parseArguments(block.arguments)
      if (parsed === undefined) continue
      const strings: string[] = []
      collectStrings(parsed, strings)
      for (const value of strings) {
        if (looksLikePath(value)) candidates.push(value)
      }
    }
  }

  const seen = new Set<string>()
  const files: string[] = []
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const raw = candidates[index]
    if (!raw) continue
    if (!isAbsolute(raw) && !cwd.trim()) continue
    const full = normalize(isAbsolute(raw) ? raw : resolve(cwd, raw))
    const key = process.platform === 'win32' ? full.toLowerCase() : full
    if (seen.has(key)) continue
    if (!existsSync(full)) continue
    seen.add(key)
    files.push(full)
    if (files.length >= maxFiles) break
  }
  return files
}

export function extractContextAnchor(
  messages: readonly LlmMessage[],
  cwd: string,
  options: ContextAnchorOptions = {},
): ContextAnchor {
  const maxUserMessages = options.maxUserMessages ?? ANCHOR_DEFAULTS.maxUserMessages
  const maxUserMessageChars = options.maxUserMessageChars ?? ANCHOR_DEFAULTS.maxUserMessageChars
  const maxFiles = options.maxFiles ?? ANCHOR_DEFAULTS.maxFiles

  const userMessages: string[] = []
  if (maxUserMessages > 0) {
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (!message || !isRealUserMessage(message)) continue
      userMessages.push(clipText(message.content, maxUserMessageChars))
      if (userMessages.length >= maxUserMessages) break
    }
    userMessages.reverse()
  }

  return {
    userMessages,
    files: extractTouchedFiles(messages, cwd, maxFiles),
  }
}

/** 把锚点渲染成 checkpoint 末尾的确定性文本；没有可保留内容时返回 undefined。 */
export function buildContextAnchor(
  messages: readonly LlmMessage[],
  cwd: string,
  options: ContextAnchorOptions = {},
): string | undefined {
  const anchor = extractContextAnchor(messages, cwd, options)
  if (anchor.userMessages.length === 0 && anchor.files.length === 0) return undefined
  const parts: string[] = [CONTEXT_ANCHOR_TITLE, '（以下内容由程序从被折叠历史中确定性提取，不是模型摘要；完整原文仍保存在会话日志中。）']
  if (anchor.userMessages.length > 0) {
    parts.push('最近用户消息原文：')
    for (const message of anchor.userMessages) {
      parts.push(`- ${message.split('\n').join('\n  ')}`)
    }
  }
  if (anchor.files.length > 0) {
    parts.push('最近涉及的文件路径：')
    for (const file of anchor.files) parts.push(`- ${file}`)
  }
  return parts.join('\n')
}
