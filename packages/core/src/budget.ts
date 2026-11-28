import type { LlmMessage, LlmModelInfo, LlmToolSpec } from './llm.ts'

/**
 * 上下文预算：估算、工具结果截断、超窗判定。
 *
 * 这里刻意不依赖任何 provider：窗口与输出上限来自 LlmModelInfo，
 * 估算用与语言无关的粗粒度规则，真实用量由 provider 返回的 usage 校准（后续接入）。
 */

export interface LlmBudgetOptions {
  /** 覆盖模型窗口（有些代理的真实窗口和模型名对不上）。 */
  contextWindow?: number
  maxOutputTokens?: number
  /** 给下一轮留的余量。 */
  reserveTokens?: number
  /** 单条工具结果超过这个字数就截断（0 表示不截断）。 */
  toolResultMaxChars?: number
  toolResultHeadChars?: number
  toolResultTailChars?: number
  /** 请求里最多带多少张历史图片；更早的图片不再随请求发送（0 表示不裁剪）。 */
  requestImageMaxCount?: number
}

export const BUDGET_DEFAULTS = {
  reserveTokens: 2048,
  toolResultMaxChars: 16000,
  toolResultHeadChars: 12000,
  toolResultTailChars: 2000,
  requestImageMaxCount: 8,
} as const

/**
 * 粗粒度 token 估算：ASCII 约 4 字符/token，其它文字（中日常用）约 1 字符/token。
 * 只用于判断"是否超窗"，不用于计费。
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  let ascii = 0
  let wide = 0
  for (const char of text) {
    if (char.codePointAt(0) !== undefined && char.codePointAt(0)! <= 0x7f) ascii += 1
    else wide += 1
  }
  return Math.ceil(ascii / 4) + wide
}

export function estimateMessageTokens(message: LlmMessage): number {
  const overhead = 4
  switch (message.role) {
    case 'system':
    case 'user':
      return estimateTokens(message.content) + overhead
    case 'assistant':
      return message.content.reduce((total, block) => {
        if (block.type === 'toolCall') {
          return total + estimateTokens(block.name) + estimateTokens(block.arguments) + overhead
        }
        return total + estimateTokens(block.text) + overhead
      }, overhead)
    case 'tool':
      return estimateTokens(message.content) + estimateTokens(message.name ?? '') + overhead
  }
}

export function estimateToolsTokens(tools: readonly LlmToolSpec[]): number {
  return tools.reduce(
    (total, tool) => total + estimateTokens(tool.name) + estimateTokens(tool.description)
      + estimateTokens(JSON.stringify(tool.parameters)),
    0,
  )
}

export function estimateRequestTokens(
  messages: readonly LlmMessage[],
  tools: readonly LlmToolSpec[],
): number {
  return messages.reduce((total, message) => total + estimateMessageTokens(message), 0)
    + estimateToolsTokens(tools)
}

export interface TruncateResult {
  messages: LlmMessage[]
  /** 被截断的工具结果条数。 */
  truncated: number
}

/**
 * 只截断工具结果：它们是历史里最容易失控的部分，且截断后模型仍能干活。
 * 不修改入参，落盘的会话日志保持完整。
 */
export function truncateToolResults(
  messages: readonly LlmMessage[],
  options: LlmBudgetOptions = {},
): TruncateResult {
  const max = options.toolResultMaxChars ?? BUDGET_DEFAULTS.toolResultMaxChars
  const head = options.toolResultHeadChars ?? BUDGET_DEFAULTS.toolResultHeadChars
  const tail = options.toolResultTailChars ?? BUDGET_DEFAULTS.toolResultTailChars
  if (max <= 0) return { messages: [...messages], truncated: 0 }

  let truncated = 0
  const output = messages.map((message) => {
    if (message.role !== 'tool') return message
    const length = [...message.content].length
    if (length <= max) return message
    const chars = [...message.content]
    const keepHead = Math.max(0, Math.min(head, max))
    const keepTail = Math.max(0, Math.min(tail, max - keepHead))
    const removed = length - keepHead - keepTail
    truncated += 1
    return {
      ...message,
      content: `${chars.slice(0, keepHead).join('')}\n…（工具结果已截断 ${removed} 字符）…\n${
        keepTail > 0 ? chars.slice(length - keepTail).join('') : ''
      }`,
    }
  })
  return { messages: output, truncated }
}

/**
 * 按数量裁剪历史图片：图片不进 token 估算，却会在每次请求里被水合成 base64，
 * 因此读图较多的长会话会把请求体撑到超过服务端 body 上限（HTTP 413）。
 * 只改请求副本，会话日志与媒体文件保持完整；被裁掉的消息会留下文字占位，
 * 模型需要时可以重新读取原文件。
 */
export function trimHistoryImages(
  messages: readonly LlmMessage[],
  options: LlmBudgetOptions = {},
): { messages: LlmMessage[]; dropped: number } {
  const max = options.requestImageMaxCount ?? BUDGET_DEFAULTS.requestImageMaxCount
  if (max <= 0) return { messages: [...messages], dropped: 0 }
  const total = messages.reduce((count, message) => (
    message.role === 'user' && message.images?.length ? count + message.images.length : count
  ), 0)
  if (total <= max) return { messages: [...messages], dropped: 0 }

  let remaining = max
  let dropped = 0
  const output = [...messages]
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (message?.role !== 'user' || !message.images?.length) continue
    if (remaining >= message.images.length) {
      remaining -= message.images.length
      continue
    }
    const kept = message.images.slice(message.images.length - remaining)
    dropped += message.images.length - kept.length
    remaining = 0
    output[index] = kept.length > 0
      ? { ...message, images: kept }
      : {
          ...message,
          content: `${message.content}\n[较早的 ${message.images.length} 张图片已省略以控制请求体积；需要时请重新读取原文件]`.trim(),
          images: undefined,
        }
  }
  return { messages: output, dropped }
}

/**
 * 按模型能力算出提示侧可用的 token 预算。
 * 提示与输出共用同一个窗口：部分模型目录会把「输出上限」标得和窗口一样大
 * （例如 1M 窗口 / 1M 输出），直接用窗口减输出会把预算压成 0，
 * 任何请求都会被判超窗，所以输出预留最多只占可用窗口的一半。
 */
export function promptBudget(model: LlmModelInfo, options: LlmBudgetOptions = {}): number | undefined {
  const window = options.contextWindow ?? model.contextWindow
  if (!window) return undefined
  const reserve = options.reserveTokens ?? BUDGET_DEFAULTS.reserveTokens
  const usable = Math.max(0, window - reserve)
  const requested = Math.max(0, options.maxOutputTokens ?? model.maxOutputTokens ?? 0)
  const output = Math.min(requested, Math.floor(usable / 2))
  return usable - output
}
