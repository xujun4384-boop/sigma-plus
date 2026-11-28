import {
  BUDGET_DEFAULTS,
  estimateRequestTokens,
  promptBudget,
  trimHistoryImages,
  truncateToolResults,
  type Context,
  type JsonSchema,
  type LlmBudgetOptions,
  type LoopHooks,
  type RequestProjectionHook,
} from '@sigma-plus/core'

export interface ContextBudgetConfig {
  contextWindow?: number
  reserveTokens?: number
  toolResultMaxChars?: number
  toolResultHeadChars?: number
  toolResultTailChars?: number
  requestImageMaxCount?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    contextWindow: { type: 'integer', minimum: 1, description: '覆盖模型上下文窗口（代理窗口与模型名不符时用）' },
    reserveTokens: {
      type: 'integer',
      minimum: 0,
      default: BUDGET_DEFAULTS.reserveTokens,
      description: '上下文安全余量',
    },
    toolResultMaxChars: {
      type: 'integer',
      minimum: 0,
      default: BUDGET_DEFAULTS.toolResultMaxChars,
      description: '单条工具结果保留的最大字符数（0 表示不截断）',
    },
    toolResultHeadChars: {
      type: 'integer',
      minimum: 0,
      default: BUDGET_DEFAULTS.toolResultHeadChars,
      description: '截断时保留的头部字符数',
    },
    toolResultTailChars: {
      type: 'integer',
      minimum: 0,
      default: BUDGET_DEFAULTS.toolResultTailChars,
      description: '截断时保留的尾部字符数',
    },
    requestImageMaxCount: {
      type: 'integer',
      minimum: 0,
      default: BUDGET_DEFAULTS.requestImageMaxCount,
      description: '每次请求最多携带多少张历史图片；更早的图片不随请求发送，可避免请求体超限（0 表示不裁剪）',
    },
  },
}

export const inject = ['loop-hooks']

/**
 * 预算插件：把「截断 + 超窗判定」从 loop 里搬出来。
 * loop 不关心窗口与字符数，只负责在请求前把 messages/tools 交出来。
 */
export function apply(ctx: Context, config: ContextBudgetConfig): void {
  const hooks = ctx.require<LoopHooks>('loop-hooks')
  ctx.effect(() => hooks.projectRequest(createBudgetHook(config)))
}

/** 独立构造函数：便于不起内核直接测钩子行为。 */
export function createBudgetHook(options: LlmBudgetOptions = {}): RequestProjectionHook {
  return {
    name: 'context-budget',
    // 预算面对的是最终请求，必须看到其它钩子注入的内容，所以排在最后。
    order: 1000,
    project(input) {
      // 图片先裁：它不进 token 估算，但会直接放大请求体。
      const images = trimHistoryImages(input.messages, options)
      if (images.dropped > 0) {
        input.logger.debug(`已省略 ${images.dropped} 张较早的图片以控制请求体积`)
      }
      const truncated = truncateToolResults(images.messages, options)
      if (truncated.truncated > 0) {
        input.logger.debug(`已截断 ${truncated.truncated} 条工具结果以适配上下文`)
      }

      const budget = promptBudget(input.model, options)
      if (budget === undefined) return { messages: truncated.messages }

      const estimated = estimateRequestTokens(truncated.messages, input.tools)
      if (estimated <= budget) return { messages: truncated.messages }

      const window = options.contextWindow ?? input.model.contextWindow
      const output = options.maxOutputTokens ?? input.model.maxOutputTokens ?? 0
      const reserve = options.reserveTokens ?? BUDGET_DEFAULTS.reserveTokens
      return {
        messages: truncated.messages,
        reject: {
          code: 'CONTEXT_WINDOW_EXCEEDED',
          message: `上下文约 ${estimated} tokens，超出可用预算 ${budget}`
            + `（模型 ${input.provider}/${input.model.id} 窗口 ${window ?? '未知'}，`
            + `输出预留 ${output}，安全余量 ${reserve}）。`
            + '请缩短输入、减少工具结果，或换用更大窗口的模型。',
        },
      }
    },
  }
}
