import {
  estimateMessageTokens,
  estimateTokens,
  type LlmMessage,
  type LlmToolSpec,
} from '@sigma-plus/core'
import type { TokenMeter } from './tokens.ts'

/**
 * 剪枝：在「压缩成摘要」之前，先把工具结果里最占地方的部分砍掉。
 *
 * 这是轻量手段：只改本次请求的投影，会话日志保持原样（模型看到的变少，日志不丢证据）。
 * 剪完仍然超阈值，才轮到摘要压缩。
 */
export interface PruneConfig {
  /** 单条工具结果保留的字符上限；不超过它就不动。 */
  toolResultMaxChars?: number
  /** 保留开头多少字符（目标、结论、关键字段通常在最前面）。 */
  toolResultHeadChars?: number
  /** 保留结尾多少字符（最近的状态、报错尾部）。 */
  toolResultTailChars?: number
  /** 触发剪枝的阈值（占预算比例）；低于它连剪都不剪。 */
  pruneThresholdRatio?: number
}

export const PRUNE_DEFAULTS = {
  toolResultMaxChars: 8000,
  toolResultHeadChars: 4800,
  toolResultTailChars: 1600,
  pruneThresholdRatio: 0.6,
} as const

export interface PruneOutcome {
  messages: LlmMessage[]
  /** 被剪过的工具结果条数。 */
  pruned: number
  /** 估算省下的 token。 */
  savedTokens: number
}

/** 剪一条工具结果：头 + 省略标记 + 尾。 */
export function clipToolResult(
  content: string,
  options: { maxChars: number; headChars: number; tailChars: number },
): string {
  if (options.maxChars <= 0 || content.length <= options.maxChars) return content
  const head = Math.max(0, Math.min(options.headChars, options.maxChars))
  const tail = Math.max(0, Math.min(options.tailChars, options.maxChars - head))
  const omitted = content.length - head - tail
  if (omitted <= 0) return content
  const marker = `\n…（中间省略 ${omitted} 字符，完整内容在会话日志里）…\n`
  // 头尾都没留（配置成 0/0）时只留标记，至少让模型知道这里被剪过。
  return `${content.slice(0, head)}${marker}${tail > 0 ? content.slice(-tail) : ''}`
}

/**
 * 只剪工具结果：它是历史里最容易失控的部分，剪掉之后模型仍能继续干活。
 * 不修改入参，返回新的消息数组。
 */
export function pruneToolResults(
  messages: readonly LlmMessage[],
  config: PruneConfig = {},
): PruneOutcome {
  const maxChars = config.toolResultMaxChars ?? PRUNE_DEFAULTS.toolResultMaxChars
  const headChars = config.toolResultHeadChars ?? PRUNE_DEFAULTS.toolResultHeadChars
  const tailChars = config.toolResultTailChars ?? PRUNE_DEFAULTS.toolResultTailChars

  let pruned = 0
  let savedTokens = 0
  const next = messages.map((message) => {
    if (message.role !== 'tool') return message
    const clipped = clipToolResult(message.content, { maxChars, headChars, tailChars })
    if (clipped === message.content) return message
    pruned += 1
    savedTokens += estimateTokens(message.content) - estimateTokens(clipped)
    return { ...message, content: clipped }
  })

  return { messages: pruned === 0 ? [...messages] : next, pruned, savedTokens }
}

/**
 * 请求投影钩子的实现体：只有「已经接近窗口」才剪。
 * 没超阈值时原样返回，避免把本来还能用的细节白白丢掉。
 */
export function projectWithPrune(
  messages: readonly LlmMessage[],
  tools: readonly LlmToolSpec[],
  meter: TokenMeter,
  modelBudget: number | undefined,
  config: PruneConfig = {},
): PruneOutcome | undefined {
  if (modelBudget === undefined) return undefined
  const threshold = config.pruneThresholdRatio ?? PRUNE_DEFAULTS.pruneThresholdRatio
  const estimated = meter.measure(messages, tools)
  if (meter.ratio(estimated, modelBudget) < threshold) return undefined

  const outcome = pruneToolResults(messages, config)
  return outcome.pruned === 0 ? undefined : outcome
}

/** 剪枝后的估算总量（用于日志与自检）。 */
export function estimateAfterPrune(messages: readonly LlmMessage[]): number {
  return messages.reduce((total, message) => total + estimateMessageTokens(message), 0)
}
