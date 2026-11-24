import {
  failure,
  success,
  type Context,
  type JsonSchema,
  type PromptSections,
  type ToolParameter,
  type ToolRegistry,
  type UserQuestionBroker,
  type UserQuestionIntent,
  type UserQuestionItem,
  type UserQuestionOption,
} from '@sigma-plus/core'

export const inject = ['tools', 'questions', 'prompt']

const PARAMETERS: Record<string, ToolParameter> = {
  questions: {
    type: 'array',
    required: true,
    description: '要问用户的问题；每个问题 id 在一次调用内唯一',
    items: {
      type: 'object',
      additionalProperties: true,
      properties: {
        id: { type: 'string', description: '稳定 id，会原样回传' },
        question: { type: 'string', description: '要问的具体问题' },
        header: { type: 'string', description: '可选短标题' },
        detail: { type: 'string', description: '可选补充说明' },
        options: {
          type: 'array',
          description: '可选项；推荐项放第一个并在 label 末尾标注（推荐）',
        },
        multi_select: { type: 'boolean', description: '是否允许多选，默认 false' },
        required: { type: 'boolean', description: '是否必答，默认 true' },
        // 兼容常见模型的旧写法：text/type 字段。
        text: { type: 'string' },
        type: { type: 'string' },
      },
    },
  },
  timeout: {
    type: 'integer',
    description: '等待用户回答的秒数；省略表示一直等到回答。超时后问题仍可回答，回答会作为新的用户消息进入会话。',
  },
  intent: {
    type: 'object',
    description: '可选展示意图：plan-review（审阅 detail 里的计划）或 approval（批准/拒绝权限）；只影响界面呈现。',
    additionalProperties: true,
  },
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {},
}

const TEXT_KEYS = ['question', 'text', 'title', 'label', 'content', 'prompt', 'description', 'desc']
const CHOICE_TYPES = new Set(['single_choice', 'single', 'radio', 'multi_choice', 'multi', 'checkbox'])

/**
 * 提问工具：把问题交给界面，等用户回答后作为普通工具结果回到循环。
 * 参数做宽容归一化——不同模型对 questions/options 的写法差异很大，
 * 但归一化只发生在边界，服务契约始终是 UserQuestionItem。
 */
export function apply(ctx: Context): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const questions = ctx.require<UserQuestionBroker>('questions')
  const prompt = ctx.require<PromptSections>('prompt')

  ctx.effect(() => prompt.section({
    id: 'tool-ask-user',
    title: '向用户确认',
    content: '缺关键事实就先问，不要猜：当继续任务所必需的信息无法从工具、文件或网络获得时，'
      + '先调用 ask_user_question 一次性问清，再开始产出。'
      + '不要把该问的问题留到最终答复里让用户回头补，也不要用假设、占位符或空字段代替。'
      + '能从工具获得的信息先查再问；一次尽量把相关问题合并。',
    order: 60,
  }))

  ctx.effect(() => tools.register<{ questions?: unknown; timeout?: unknown; intent?: unknown }>({
    name: 'ask_user_question',
    description: '任务进行中向用户提问，等待回答后继续执行。'
      + '适用于需要确认方向、选择方案、补充信息或澄清歧义。'
      + '缺少继续所必需的信息时先调用本工具，不要自行假设或留空。'
      + 'questions 是对象数组，每项包含 id、question、可选 options（label/description）、multi_select、header、detail。'
      + '推荐选项放第一个并在 label 末尾标注（推荐）。'
      + '问题 id 在一次调用内唯一，回答会按 id 原样回传。'
      + '某项回答 selected 为空且没有 custom，表示用户跳过了该题：继续执行，不要重复提问，也不要把它当作授权。',
    parameters: PARAMETERS,
    async execute(args, exec) {
      if (exec.delegated) {
        return failure('子代理不能向用户提问；请把未决问题或决定写进子代理的最终结果。')
      }
      const normalized = normalizeQuestions(args?.questions)
      if (typeof normalized === 'string') return failure(normalized)

      const timeout = normalizeTimeout(args?.timeout)
      if (typeof timeout === 'string') return failure(timeout)

      let result
      try {
        result = await questions.ask(exec.sessionId, normalized, {
          signal: exec.signal,
          ...(timeout > 0 ? { timeoutMs: timeout * 1000 } : {}),
          ...(exec.callId ? { callId: exec.callId } : {}),
        })
      } catch (error) {
        return failure(`提问失败: ${error instanceof Error ? error.message : String(error)}`)
      }
      if (result.outcome === 'cancelled') return failure('用户取消了这次提问，请先不依赖该问题的答案继续处理。')

      if (result.outcome === 'pending') {
        // 记一条 pending 事件：重启后可以从会话日志恢复出仍可回答的问题。
        await exec.emit('question/pending', {
          requestId: result.requestId,
          sessionId: result.sessionId,
          questions: normalized,
          createdAt: new Date().toISOString(),
          ...(result.callId ? { callId: result.callId } : {}),
        })
        const payload = {
          pending: true,
          callId: result.callId ?? result.requestId,
          requestId: result.requestId,
          message: '等待超时，问题仍可回答。这是一个未决的问题，不是用户跳过，也不是授权。'
            + '可以先继续做不依赖该答案的事；用户回答后会以新的用户消息进入会话。',
        }
        return success(JSON.stringify(payload), payload)
      }

      const payload = { answers: result.answers }
      return success(JSON.stringify(payload), payload)
    },
  }))
}

/**
 * timeout 语义：省略或 -1 表示一直等；正整数是限时秒数。
 * @returns 秒数（-1 归一成 0 表示无限等待），或可读错误。
 */
export function normalizeTimeout(raw: unknown): number | string {
  if (raw === undefined || raw === null) return 0
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < -1) {
    return 'timeout 必须是 -1 或非负整数秒'
  }
  return raw > 0 ? raw : 0
}

function normalizeIntent(raw: unknown): UserQuestionIntent | undefined {
  if (!isObject(raw)) return undefined
  const approve = typeof raw.approve === 'string' ? raw.approve : ''
  if (!approve) return undefined
  if (raw.kind === 'plan-review') return { kind: 'plan-review', approve }
  if (raw.kind !== 'approval') return undefined
  const reject = typeof raw.reject === 'string' ? raw.reject : ''
  if (!reject) return undefined
  return {
    kind: 'approval',
    approve,
    reject,
    ...(typeof raw.always === 'string' && raw.always ? { always: raw.always } : {}),
  }
}

/**
 * 把模型给的 questions 收敛成固定契约。
 * @returns 归一化后的问题列表，或可读的错误信息。
 */
export function normalizeQuestions(raw: unknown): UserQuestionItem[] | string {
  const list = coerceList(raw)
  if (list.length === 0) return 'questions 至少要包含一个问题'

  const questions: UserQuestionItem[] = []
  const seen = new Set<string>()
  for (const [index, item] of list.entries()) {
    const question = normalizeQuestion(item, index)
    if (typeof question === 'string') return question
    if (seen.has(question.id)) return `问题 id 重复: ${question.id}`
    seen.add(question.id)
    questions.push(question)
  }
  return questions
}

/** questions 允许数组、JSON 字符串或包着数组的对象。 */
function coerceList(raw: unknown): unknown[] {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed) return []
    try {
      return coerceList(JSON.parse(trimmed))
    } catch {
      return []
    }
  }
  if (isObject(raw)) {
    for (const key of ['questions', 'question_list', 'items', 'list', 'data']) {
      if (raw[key] !== undefined) return coerceList(raw[key])
    }
    if (isQuestionLike(raw)) return [raw]
  }
  return []
}

function normalizeQuestion(raw: unknown, index: number): UserQuestionItem | string {
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return `第 ${index + 1} 题缺少题干`
    return { id: `q${index + 1}`, question: text }
  }
  if (!isObject(raw)) return `第 ${index + 1} 题必须是对象或字符串`

  const text = firstText(raw, TEXT_KEYS)
  if (!text) return `第 ${index + 1} 题缺少题干（question/text）`

  const id = firstText(raw, ['id', 'name', 'key']) ?? `q${index + 1}`
  const header = firstText(raw, ['header', 'heading'])
  const detail = firstText(raw, ['detail', 'description', 'desc'])
  const options = normalizeOptions(raw.options)
  const declaredType = firstText(raw, ['type'])?.toLowerCase().replace(/[-\s]/gu, '_')
  const multiSelect = raw.multi_select === true
    || raw.multiSelect === true
    || declaredType === 'multi_choice'
    || declaredType === 'multi'
    || declaredType === 'checkbox'

  // 选择题没有可选项时退化成开放问答，避免界面渲染出无法作答的题。
  const choice = options.length > 0
    && (!declaredType || CHOICE_TYPES.has(declaredType))
  const required = raw.required !== false
  const intent = normalizeIntent(raw.intent)

  return {
    id,
    question: text,
    ...(header ? { header } : {}),
    // description 已经被用作题干兜底时不再重复当补充说明。
    ...(detail && detail !== text ? { detail } : {}),
    ...(choice ? { options } : {}),
    ...(choice && multiSelect ? { multiSelect: true } : {}),
    ...(required ? {} : { required: false }),
    ...(intent ? { intent } : {}),
  }
}

/** options 支持字符串数组与 {label, description} 数组。 */
function normalizeOptions(raw: unknown): UserQuestionOption[] {
  if (!Array.isArray(raw)) return []
  const options: UserQuestionOption[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      const label = item.trim()
      if (label) options.push({ label })
      continue
    }
    if (!isObject(item)) continue
    const label = firstText(item, ['label', 'text', 'title', 'value', 'name'])
    if (!label) continue
    const description = firstText(item, ['description', 'desc', 'detail'])
    options.push({ label, ...(description ? { description } : {}) })
  }
  return options
}

function firstText(raw: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = raw[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function isQuestionLike(raw: Record<string, unknown>): boolean {
  return TEXT_KEYS.some((key) => typeof raw[key] === 'string')
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
