import { toDisposable, type Disposable } from './disposable.ts'
import { errorMessage } from './errors.ts'
import type { LlmErrorCode, LlmMessage, LlmModelInfo, LlmToolSpec } from './llm.ts'
import type { Logger } from './logger.ts'

/**
 * loop 钩子契约。
 *
 * loop 只在固定位置交出事实、收回改动，不认识任何具体能力：
 * 压缩、注入、工具裁剪都由插件注册到对应插口，loop 本身不需要修改。
 */

/** 请求投影的输入：本次调用的全部事实，钩子只能读，不持有任何服务。 */
export interface RequestProjectionInput {
  readonly sessionId: string
  readonly provider: string
  readonly model: LlmModelInfo
  /** 当前要发出的消息；后续钩子看到的是上一个钩子改过的版本。 */
  readonly messages: readonly LlmMessage[]
  readonly tools: readonly LlmToolSpec[]
  readonly logger: Logger
}

/** 钩子的增量声明：只写自己改动的字段，没写出的沿用上一步的值。 */
export interface RequestProjectionPatch {
  messages?: LlmMessage[]
  tools?: LlmToolSpec[]
  /** 给出即拒绝本次请求：loop 以该失败码结束本轮，不再调用模型。 */
  reject?: { code: LlmErrorCode; message: string }
}

export interface RequestProjectionHook {
  /** 稳定名字：顺序并列时按注册顺序，出错时用它指出是谁。 */
  readonly name: string
  /** 越小越先执行；省略视为 0。 */
  readonly order?: number
  project(
    input: RequestProjectionInput,
  ): RequestProjectionPatch | void | Promise<RequestProjectionPatch | void>
}

export interface RequestProjectionResult {
  messages: LlmMessage[]
  tools: LlmToolSpec[]
  /** 被拒绝时给出拒绝方与原因。 */
  reject?: { hook: string; code: LlmErrorCode; message: string }
}

/** 步前的事实：本轮还没请求模型，钩子只能往会话里补消息。 */
export interface StepContext {
  readonly sessionId: string
  /** 会话工作目录：需要读文件的钩子（技能目录等）以它为基准。 */
  readonly cwd: string
  /** 本轮序号，从 0 开始；新会话的首轮恒为 0。 */
  readonly turn: number
  /** 到目前为止的完整消息，只读。 */
  readonly messages: readonly LlmMessage[]
  readonly logger: Logger
}

export interface BeforeStepHook {
  readonly name: string
  readonly order?: number
  /**
   * 只返回要新增的消息，不改写已有历史。
   * loop 负责把它们落盘后再发请求，保证「模型可见 ⟺ 已记录」。
   */
  beforeStep(input: StepContext): LlmMessage[] | void | Promise<LlmMessage[] | void>
}

/** 一个工具调用的结果，供工具后钩子观察。 */
export interface ToolOutcome {
  readonly callId: string
  readonly name: string
  readonly arguments: Record<string, unknown>
  readonly ok: boolean
  readonly content: string
  readonly data?: unknown
}

/** 一批工具执行完之后的事实。这批结果已经落盘，钩子只能补充新消息。 */
export interface ToolsFinishedContext {
  readonly sessionId: string
  readonly cwd: string
  readonly turn: number
  readonly outcomes: readonly ToolOutcome[]
  readonly logger: Logger
}

/** 一次工具调用的前置事实：参数已通过 schema 校验，但还没有执行。 */
export interface ToolCallContext {
  readonly sessionId: string
  readonly cwd: string
  readonly turn: number
  readonly callId: string
  readonly name: string
  readonly arguments: Readonly<Record<string, unknown>>
  readonly logger: Logger
}

/** 前置判定：放行或拒绝。没有「询问用户」——目前没有审批通道，不给空头承诺。 */
export type ToolDecision = { allow: true } | { allow: false; reason: string }

export interface BeforeToolHook {
  readonly name: string
  readonly order?: number
  /** 返回 allow:false 即拒绝执行；返回空表示放行。 */
  beforeTool(input: ToolCallContext): ToolDecision | void | Promise<ToolDecision | void>
}

export interface AfterToolsHook {
  readonly name: string
  readonly order?: number
  /** 只返回要新增的消息；loop 负责落盘。 */
  afterTools(input: ToolsFinishedContext): LlmMessage[] | void | Promise<LlmMessage[] | void>
}

/**
 * 收尾前的事实：模型本轮已经不再调用工具，但运行可能还在等后台子任务。
 * 钩子可以阻塞等待，并返回要注入的新消息；loop 落盘后继续下一轮。
 */
export interface FinishContext {
  readonly sessionId: string
  readonly cwd: string
  readonly turn: number
  readonly messages: readonly LlmMessage[]
  readonly logger: Logger
}

export interface FinishHook {
  readonly name: string
  readonly order?: number
  /**
   * 返回新增消息即继续下一轮（loop 有轮次上限保护）；返回空表示可以正常结束。
   * 钩子自身负责等待它托管的后台工作完成。
   */
  beforeFinish(input: FinishContext): LlmMessage[] | void | Promise<LlmMessage[] | void>
}

/** 压缩前的完整事实：历史、工具清单与当前模型都在这里。 */
export interface CompactionContext {
  readonly sessionId: string
  readonly cwd: string
  readonly turn: number
  readonly messages: readonly LlmMessage[]
  readonly tools: readonly LlmToolSpec[]
  readonly model: LlmModelInfo
  readonly provider: string
  readonly logger: Logger
}

export interface CompactionResult {
  /** 替代被折叠部分的摘要正文。 */
  summary: string
  /** 尾部保留多少条消息；0 表示只留摘要。 */
  keepCount: number
}

export interface CompactionHook {
  readonly name: string
  readonly order?: number
  /** 不需要压缩时返回空；第一个给出结果的钩子生效。 */
  compact(input: CompactionContext): CompactionResult | void | Promise<CompactionResult | void>
}

/** loop-hooks 服务契约：任何 loop 实现都可以读这些方法。 */
export interface LoopHooks {
  /** 注册步前钩子；返回的 disposable 撤销本次注册。 */
  beforeStep(hook: BeforeStepHook): Disposable
  /** 依次执行全部步前钩子，返回按顺序拼接的新增消息。 */
  applyBeforeStep(input: StepContext): Promise<LlmMessage[]>
  /** 注册工具前钩子；返回的 disposable 撤销本次注册。 */
  beforeTool(hook: BeforeToolHook): Disposable
  /** 依次检查；第一个拒绝即短路，返回拒绝方与原因。 */
  checkToolCall(input: ToolCallContext): Promise<{ hook: string; reason: string } | undefined>
  /** 注册工具后钩子；返回的 disposable 撤销本次注册。 */
  afterTools(hook: AfterToolsHook): Disposable
  /** 依次执行全部工具后钩子，返回按顺序拼接的新增消息。 */
  applyAfterTools(input: ToolsFinishedContext): Promise<LlmMessage[]>
  /** 注册压缩钩子；返回的 disposable 撤销本次注册。 */
  compact(hook: CompactionHook): Disposable
  /** 依次询问压缩钩子；第一个给出结果的生效。 */
  applyCompaction(
    input: CompactionContext,
  ): Promise<{ hook: string; result: CompactionResult } | undefined>
  /** 注册请求投影钩子；返回的 disposable 撤销本次注册。 */
  projectRequest(hook: RequestProjectionHook): Disposable
  /** 依次执行全部投影钩子并合并结果。 */
  applyRequestProjection(input: RequestProjectionInput): Promise<RequestProjectionResult>
  /** 注册收尾前钩子；返回的 disposable 撤销本次注册。 */
  beforeFinish?(hook: FinishHook): Disposable
  /** 依次执行全部收尾前钩子，返回按顺序拼接的新增消息。 */
  applyBeforeFinish?(input: FinishContext): Promise<LlmMessage[]>
}

/** 钩子自身抛错：带上钩子名，避免"模型看到的东西不对但不知道是谁改的"。 */
export class LoopHookError extends Error {
  readonly hook: string

  constructor(hook: string, message: string, options?: { cause?: unknown }) {
    super(`loop 钩子 ${hook} 执行失败: ${message}`, options)
    this.name = 'LoopHookError'
    this.hook = hook
  }
}

interface OrderedHook {
  readonly name: string
  readonly order?: number
}

/**
 * 默认实现：按 order 升序执行，order 相同时保持注册顺序。
 * 投影钩子给出 reject 后短路，后续钩子不再执行。
 */
export class LoopHookRegistry implements LoopHooks {
  readonly #stepHooks: BeforeStepHook[] = []
  readonly #toolHooks: BeforeToolHook[] = []
  readonly #afterHooks: AfterToolsHook[] = []
  readonly #compactionHooks: CompactionHook[] = []
  readonly #requestHooks: RequestProjectionHook[] = []
  readonly #finishHooks: FinishHook[] = []

  beforeStep(hook: BeforeStepHook): Disposable {
    return registerHook(this.#stepHooks, hook, '步前钩子')
  }

  async applyBeforeStep(input: StepContext): Promise<LlmMessage[]> {
    const injected: LlmMessage[] = []
    for (const hook of [...this.#stepHooks]) {
      let messages: LlmMessage[] | void
      try {
        messages = await hook.beforeStep({ ...input, messages: [...input.messages, ...injected] })
      } catch (error) {
        throw new LoopHookError(hook.name, errorMessage(error), { cause: error })
      }
      if (messages) injected.push(...messages)
    }
    return injected
  }

  projectRequest(hook: RequestProjectionHook): Disposable {
    return registerHook(this.#requestHooks, hook, '请求投影钩子')
  }

  afterTools(hook: AfterToolsHook): Disposable {
    return registerHook(this.#afterHooks, hook, '工具后钩子')
  }

  beforeTool(hook: BeforeToolHook): Disposable {
    return registerHook(this.#toolHooks, hook, '工具前钩子')
  }

  compact(hook: CompactionHook): Disposable {
    return registerHook(this.#compactionHooks, hook, '压缩钩子')
  }

  beforeFinish(hook: FinishHook): Disposable {
    return registerHook(this.#finishHooks, hook, '收尾前钩子')
  }

  async applyBeforeFinish(input: FinishContext): Promise<LlmMessage[]> {
    const injected: LlmMessage[] = []
    for (const hook of [...this.#finishHooks]) {
      let messages: LlmMessage[] | void
      try {
        messages = await hook.beforeFinish({ ...input, messages: [...input.messages, ...injected] })
      } catch (error) {
        throw new LoopHookError(hook.name, errorMessage(error), { cause: error })
      }
      if (messages) injected.push(...messages)
    }
    return injected
  }

  async applyCompaction(
    input: CompactionContext,
  ): Promise<{ hook: string; result: CompactionResult } | undefined> {
    for (const hook of [...this.#compactionHooks]) {
      let result: CompactionResult | void
      try {
        result = await hook.compact({ ...input, messages: [...input.messages] })
      } catch (error) {
        throw new LoopHookError(hook.name, errorMessage(error), { cause: error })
      }
      if (result) return { hook: hook.name, result }
    }
    return undefined
  }

  async checkToolCall(input: ToolCallContext): Promise<{ hook: string; reason: string } | undefined> {
    for (const hook of [...this.#toolHooks]) {
      let decision: ToolDecision | void
      try {
        decision = await hook.beforeTool(input)
      } catch (error) {
        throw new LoopHookError(hook.name, errorMessage(error), { cause: error })
      }
      if (decision && !decision.allow) return { hook: hook.name, reason: decision.reason }
    }
    return undefined
  }

  async applyAfterTools(input: ToolsFinishedContext): Promise<LlmMessage[]> {
    const injected: LlmMessage[] = []
    for (const hook of [...this.#afterHooks]) {
      let messages: LlmMessage[] | void
      try {
        messages = await hook.afterTools({ ...input, outcomes: [...input.outcomes] })
      } catch (error) {
        throw new LoopHookError(hook.name, errorMessage(error), { cause: error })
      }
      if (messages) injected.push(...messages)
    }
    return injected
  }

  async applyRequestProjection(input: RequestProjectionInput): Promise<RequestProjectionResult> {
    let messages: LlmMessage[] = [...input.messages]
    let tools: LlmToolSpec[] = [...input.tools]

    for (const hook of [...this.#requestHooks]) {
      let patch: RequestProjectionPatch | void
      try {
        patch = await hook.project({ ...input, messages, tools })
      } catch (error) {
        throw new LoopHookError(hook.name, errorMessage(error), { cause: error })
      }
      if (!patch) continue
      if (patch.messages) messages = patch.messages
      if (patch.tools) tools = patch.tools
      if (patch.reject) return { messages, tools, reject: { hook: hook.name, ...patch.reject } }
    }

    return { messages, tools }
  }
}

function registerHook<T extends OrderedHook>(list: T[], hook: T, label: string): Disposable {
  if (!hook.name) throw new Error(`${label}必须有 name`)
  if (list.includes(hook)) throw new Error(`${label}重复注册: ${hook.name}`)
  list.push(hook)
  list.sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
  return toDisposable(() => {
    const index = list.indexOf(hook)
    if (index >= 0) list.splice(index, 1)
  })
}
