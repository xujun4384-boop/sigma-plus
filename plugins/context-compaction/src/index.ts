import {
  errorMessage,
  estimateMessageTokens,
  estimateRequestTokens,
  promptBudget,
  type CompactionHook,
  type Context,
  type JsonSchema,
  type LlmMessage,
  type LlmRouter,
  type LoopHooks,
} from '@sigma-plus/core'

export interface CompactionConfig {
  /** 估算用量超过预算的这个比例就压缩。 */
  thresholdRatio?: number
  /** 尾部保留内容约占预算的比例。 */
  retainRatio?: number
  /** 给输出与安全留的余量。 */
  reserveTokens?: number
  /** 送给摘要模型的原文上限（字符）。 */
  maxTranscriptChars?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    thresholdRatio: {
      type: 'number',
      minimum: 0.1,
      maximum: 1,
      default: 0.8,
      description: '估算用量超过预算的这个比例就触发压缩',
    },
    retainRatio: {
      type: 'number',
      minimum: 0,
      maximum: 0.8,
      default: 0.16,
      description: '尾部保留内容约占预算的比例',
    },
    reserveTokens: {
      type: 'integer',
      minimum: 0,
      default: 2048,
      description: '计算预算时给输出与安全留的余量',
    },
    maxTranscriptChars: {
      type: 'integer',
      minimum: 1000,
      default: 12000,
      description: '送给摘要模型的原文上限（字符）',
    },
  },
}

export const inject = ['llm', 'loop-hooks']

/**
 * 上下文压缩：把超预算的历史折叠成「一段摘要 + 最近若干条」。
 * 摘要由一次独立的 LLM 调用生成；失败只告警，不影响本轮。
 */
export function apply(ctx: Context, config: CompactionConfig): void {
  const hooks = ctx.require<LoopHooks>('loop-hooks')
  const llm = ctx.require<LlmRouter>('llm')
  ctx.effect(() => hooks.compact(createCompactionHook(llm, config)))
}

const SUMMARY_INSTRUCTION = '你负责把一段进行中的对话压缩成摘要，供后续继续工作使用。\n'
  + '保留：用户目标与约束、已确认的决定、改动过的文件与关键改动、尚未完成的事项、遇到的错误与结论。\n'
  + '丢弃：寒暄、重复内容、已被推翻的尝试。\n'
  + '用紧凑的要点列表输出，不要开场白。'

export function createCompactionHook(llm: LlmRouter, config: CompactionConfig = {}): CompactionHook {
  const threshold = config.thresholdRatio ?? 0.8
  const retain = config.retainRatio ?? 0.16
  const reserve = config.reserveTokens ?? 2048
  const maxChars = config.maxTranscriptChars ?? 12000

  return {
    name: 'context-compaction',
    async compact(input) {
      const budget = promptBudget(input.model, { reserveTokens: reserve })
      if (budget === undefined || budget <= 0) return

      const estimated = estimateRequestTokens(input.messages, input.tools)
      if (estimated <= budget * threshold) return

      const keepCount = selectKeepCount(input.messages, Math.floor(budget * retain))
      const folded = input.messages
        .slice(0, input.messages.length - keepCount)
        .filter((message) => message.role !== 'system')
      if (folded.length < 2) return

      const transcript = clampTranscript(renderTranscript(folded), maxChars)
      try {
        const summary = await summarize(llm, input.provider, input.model.id, transcript)
        return summary ? { summary, keepCount } : undefined
      } catch (error) {
        // 压缩失败不该让这一轮失败：下一轮还会再试，最坏情况只是继续膨胀。
        input.logger.warn(`上下文压缩失败，本轮继续: ${errorMessage(error)}`)
        return undefined
      }
    },
  }
}

/** 从尾部往前累计，直到够 retainTokens；跳过的部分就是要折叠的。 */
function selectKeepCount(messages: readonly LlmMessage[], retainTokens: number): number {
  let total = 0
  let count = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role === 'system') break
    total += estimateMessageTokens(message)
    count += 1
    if (total >= retainTokens) break
  }
  return count
}

function renderTranscript(messages: readonly LlmMessage[]): string {
  return messages.map(describe).filter((line) => line !== '').join('\n\n')
}

function describe(message: LlmMessage): string {
  switch (message.role) {
    case 'user':
      return `[用户] ${message.content}`
    case 'assistant': {
      const parts = message.content.map((block) => {
        if (block.type === 'text') return block.text
        if (block.type === 'toolCall') return `[调用工具 ${block.name} ${block.arguments}]`
        return `[思考] ${block.text}`
      })
      return `[助手] ${parts.join('\n')}`
    }
    case 'tool':
      return `[工具结果 ${message.name ?? ''}] ${message.content}`
    default:
      return ''
  }
}

/** 超长原文保留开头（目标）与结尾（最近状态），中间省略。 */
function clampTranscript(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = Math.floor(maxChars * 0.3)
  const tail = maxChars - head
  return `${text.slice(0, head)}\n…（中间省略 ${text.length - maxChars} 字符）…\n${text.slice(-tail)}`
}

async function summarize(
  llm: LlmRouter,
  provider: string,
  model: string,
  transcript: string,
): Promise<string> {
  let text = ''
  for await (const chunk of llm.stream({
    provider,
    model,
    messages: [
      { role: 'system', content: SUMMARY_INSTRUCTION },
      { role: 'user', content: transcript },
    ],
    tools: [],
  })) {
    if (chunk.type === 'text' && chunk.text) text += chunk.text
    if (chunk.type === 'finish' && (chunk.reason === 'error' || chunk.reason === 'aborted')) {
      throw new Error(`摘要请求未完成（${chunk.reason}）`)
    }
  }
  return text.trim()
}
