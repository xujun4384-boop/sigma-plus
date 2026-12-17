import {
  errorMessage,
  type LlmMessage,
  type LlmModelInfo,
  type LlmRouter,
  type LlmToolSpec,
} from '@sigma-plus/core'

/**
 * 摘要器：把被折叠的历史压成一份结构化 checkpoint。
 *
 * 两个刻意的设计：
 * 1. **复用前缀**：摘要请求带上与主请求相同的 system 与 tools，
 *    这样 provider 侧的提示缓存能命中同一段前缀（省一次冷启动的昂贵输入）。
 * 2. **shrink 校验**：摘要必须真的比被折叠内容短，且不能为空。
 *    不满足就放弃这次压缩（宁可再跑一轮，也不要把历史换成一份更长的「摘要」）。
 */

export interface SummarizeConfig {
  /** 送给摘要模型的原文上限（字符）。 */
  maxTranscriptChars?: number
  /** 摘要本身的字符上限；超过就视为失败。 */
  maxSummaryChars?: number
  /** 是否带主请求的 system + tools 前缀以便命中提示缓存。 */
  reusePrefix?: boolean
  /** 是否允许模板缺段（默认要求至少包含核心段）。 */
  minSections?: number
}

export const SUMMARY_SECTIONS = [
  '1. 原始目标：用户最初要完成什么',
  '2. 约束与偏好：用户明确说过不能改 / 必须遵守的限制',
  '3. 已确认的事实：已核实的技术结论、接口、路径与数据结构',
  '4. 已完成的工作：实际做过的改动与结果',
  '5. 关键文件：涉及的文件路径与关键位置',
  '6. 未完成事项：下一步要做什么、还剩哪些缺口',
  '7. 错误与应对：遇到的失败与已排除的尝试',
  '8. 当前状态：现在的进度、待确认的问题与需要用户决定的事',
] as const

export const SUMMARY_INSTRUCTION = [
  '你负责把一段进行中的对话压缩成 checkpoint，供后续继续工作使用。',
  '按下面 8 个段落输出，每段用「【段名】」开头：',
  ...SUMMARY_SECTIONS.map((line) => `  ${line}`),
  '要求：',
  '- 只写仍然有用的事实；已被推翻或只是寒暄的内容不要写。',
  '- 保留具体的路径、命令、参数、数值与结论，不要泛泛而谈。',
  '- 没有内容的段落写「无」，不要省略段落。',
  '- 只输出这份 checkpoint 本身，不要开场白、不要调用任何工具。',
].join('\n')

export interface SummaryOutcome {
  ok: boolean
  summary?: string
  /** 失败原因（成功时不填），用于日志。 */
  reason?: string
  /** 摘要文本长度，便于日志比对。 */
  chars?: number
}

/** 把被折叠的消息渲染成给摘要模型读的原文。 */
export function renderTranscript(messages: readonly LlmMessage[]): string {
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
export function clampTranscript(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  const head = Math.floor(maxChars * 0.3)
  const tail = maxChars - head
  return `${text.slice(0, head)}\n…（中间省略 ${text.length - maxChars} 字符）…\n${text.slice(-tail)}`
}

/** 数一下 checkpoint 里出现了几个段落标题。 */
export function countSections(summary: string): number {
  let count = 0
  for (const line of SUMMARY_SECTIONS) {
    const name = line.replace(/^\d+\.\s*/u, '').split('：')[0] ?? ''
    if (name && summary.includes(name)) count += 1
  }
  return count
}

/**
 * shrink 校验：摘要必须非空、在长度上限内、且显著短于被折叠的原文。
 * 任何一条不满足都算失败，交给调用方退回「不压缩」。
 */
export function checkSummary(
  summary: string,
  foldedChars: number,
  options: { maxSummaryChars?: number; minSections?: number } = {},
): SummaryOutcome {
  const text = summary.trim()
  if (!text) return { ok: false, reason: '摘要为空' }

  const maxSummaryChars = options.maxSummaryChars ?? 4000
  if (text.length > maxSummaryChars) {
    return { ok: false, reason: `摘要过长（${text.length} > ${maxSummaryChars}）`, chars: text.length }
  }

  // shrink：摘要至少要比被折叠的原文短一截，否则这次压缩没有意义。
  if (foldedChars > 0 && text.length >= foldedChars) {
    return {
      ok: false,
      reason: `摘要没有变短（摘要 ${text.length} ≥ 原文 ${foldedChars}）`,
      chars: text.length,
    }
  }

  // 段落数是「可选」校验：模板要求 8 段，但模型偶尔用别的标题措辞。
  // 默认 0 = 不卡格式（宁可收下可用摘要，也不要因为标题写法让压缩整个失效）。
  const minSections = options.minSections ?? 0
  const sections = countSections(text)
  if (sections < minSections) {
    return { ok: false, reason: `摘要缺少段落（仅 ${sections} 段，至少 ${minSections} 段）`, chars: text.length }
  }

  return { ok: true, summary: text, chars: text.length }
}

export interface SummarizeInput {
  llm: LlmRouter
  provider: string
  model: LlmModelInfo
  /** 要折叠掉的原文。 */
  transcript: string
  /** 主请求的 system 消息（复用前缀用）。 */
  system: readonly LlmMessage[]
  /** 主请求的工具清单（复用前缀用）。 */
  tools: readonly LlmToolSpec[]
  config?: SummarizeConfig
}

/** 调一次独立的 LLM，拿到 checkpoint 文本；失败抛错，由调用方决定退回。 */
export async function summarize(input: SummarizeInput): Promise<string> {
  const config = input.config ?? {}
  const maxChars = config.maxTranscriptChars ?? 12000
  const reusePrefix = config.reusePrefix ?? true

  const body = clampTranscript(input.transcript, maxChars)
  const instruction: LlmMessage = {
    role: 'user',
    content: `${SUMMARY_INSTRUCTION}\n\n以下是需要压缩的对话：\n<transcript>\n${body}\n</transcript>`,
    source: { kind: 'compaction-request' },
  }

  const messages: LlmMessage[] = reusePrefix
    ? [...input.system, instruction]
    : [{ role: 'system', content: SUMMARY_INSTRUCTION }, { role: 'user', content: body }]

  let text = ''
  let failure: string | undefined

  for await (const chunk of input.llm.stream({
    provider: input.provider,
    model: input.model.id,
    messages,
    // 带 tools 是为了让前缀与主请求一致（命中提示缓存）；
    // 指令里已明确要求不要调用工具，返回的 tool-call 块直接忽略。
    tools: reusePrefix ? input.tools : [],
  })) {
    if (chunk.type === 'text' && chunk.text) text += chunk.text
    if (chunk.type === 'finish' && (chunk.reason === 'error' || chunk.reason === 'aborted')) {
      failure = chunk.failure ? `${chunk.reason}: ${chunk.failure.message}` : chunk.reason
    }
  }

  if (failure) throw new Error(`摘要请求未完成（${failure}）`)
  return text
}

/** 一次完整的「生成 + 校验」；任何一步不通过都返回 ok:false，不抛错。 */
export async function summarizeChecked(
  input: SummarizeInput,
  options: { foldedChars: number },
): Promise<SummaryOutcome> {
  try {
    const raw = await summarize(input)
    return checkSummary(raw, options.foldedChars, {
      ...(input.config?.maxSummaryChars === undefined ? {} : { maxSummaryChars: input.config.maxSummaryChars }),
      ...(input.config?.minSections === undefined ? {} : { minSections: input.config.minSections }),
    })
  } catch (error) {
    return { ok: false, reason: errorMessage(error) }
  }
}
