import {
  estimateRequestTokens,
  promptBudget,
  type LlmMessage,
  type LlmModelInfo,
  type LlmToolSpec,
} from '@sigma-plus/core'

/**
 * token 计量：压缩、剪枝、摘要三个判断共用同一把尺子。
 *
 * 口径完全沿用 core 的估算（ASCII ≈ 4 字符/token，其它文字 ≈ 1 字符/token），
 * 只用于「是否接近窗口」，不用于计费。
 */
export interface TokenMeterOptions {
  /** 给输出与安全留的余量。 */
  reserveTokens?: number
}

export interface TokenMeter {
  /** 当前可用于输入的预算；模型没声明窗口时返回 undefined（无法判定，调用方应放弃决策）。 */
  budget(model: LlmModelInfo, extraReserve?: number): number | undefined
  /** 一次请求的估算总量（消息 + 工具清单）。 */
  measure(messages: readonly LlmMessage[], tools: readonly LlmToolSpec[]): number
  /** 占预算的比例；预算未知时返回 0。 */
  ratio(estimated: number, budget: number | undefined): number
}

export function createTokenMeter(options: TokenMeterOptions = {}): TokenMeter {
  const reserveTokens = options.reserveTokens ?? 2048

  return {
    budget(model, extraReserve = 0) {
      const budget = promptBudget(model, { reserveTokens: reserveTokens + extraReserve })
      return budget !== undefined && budget > 0 ? budget : undefined
    },
    measure(messages, tools) {
      return estimateRequestTokens(messages, tools)
    },
    ratio(estimated, budget) {
      if (budget === undefined || budget <= 0) return 0
      return estimated / budget
    },
  }
}
