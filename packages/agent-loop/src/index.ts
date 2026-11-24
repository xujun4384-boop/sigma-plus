import {
  LoopHookRegistry,
  type Agent,
  type AgentRunOptions,
  type AgentRunResult,
  type AfterToolsHook,
  type BeforeStepHook,
  type BeforeToolHook,
  type CompactionContext,
  type CompactionHook,
  type CompactionResult,
  type Context,
  type Disposable,
  type FinishContext,
  type FinishHook,
  type JsonSchema,
  type LlmMessage,
  type LoopHooks,
  type RequestProjectionHook,
  type RequestProjectionInput,
  type RequestProjectionResult,
  type StepContext,
  type ToolCallContext,
  type ToolsFinishedContext,
} from '@sigma-plus/core'
import { AgentLoop } from './loop.ts'

export interface AgentLoopConfig {
  maxIterations?: number
  toolTimeoutMs?: number
  provider?: string
  model?: string
  reasoning?: string
  system?: string
  temperature?: number
  maxOutputTokens?: number
  retryMaxAttempts?: number
  retryBaseDelayMs?: number
  retryMaxDelayMs?: number
  /** 收尾等待最多允许续跑几轮；0 表示不做收尾等待。 */
  settleRounds?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    maxIterations: {
      type: 'integer',
      minimum: 1,
      default: 50,
      title: '最大循环轮次',
      description: '单次任务最多调用模型多少轮；每轮是一次模型请求，不是工具次数',
    },
    toolTimeoutMs: { type: 'integer', minimum: 0, default: 120000, description: '单个工具超时（毫秒）；0 表示不设超时' },
    provider: { type: 'string', default: '', description: 'provider 路由 id；留空使用第一个注册的 provider' },
    model: { type: 'string', default: '', description: '模型 id；留空使用 provider 的默认模型' },
    reasoning: { type: 'string', default: '', description: '思考档位（取值由模型声明，如 off/low/high/max）' },
    system: { type: 'string', description: '系统提示词' },
    temperature: { type: 'number', minimum: 0, maximum: 2, description: '采样温度' },
    maxOutputTokens: { type: 'integer', minimum: 1, description: '单轮输出上限' },
    retryMaxAttempts: {
      type: 'integer',
      minimum: 1,
      default: 3,
      description: 'LLM 请求最多尝试次数（含首次）；只重试限流/服务端/网络错误',
    },
    retryBaseDelayMs: { type: 'integer', minimum: 0, default: 500, description: '退避起始间隔（毫秒）' },
    retryMaxDelayMs: { type: 'integer', minimum: 0, default: 8000, description: '退避间隔上限（毫秒）' },
    settleRounds: {
      type: 'integer',
      minimum: 0,
      default: 2,
      description: '收尾等待最多续跑几轮：后台子任务未结束时，钩子注入结果后继续几轮',
    },
  },
}

/**
 * loop 本身就是一个服务插件：注入 llm / tools / session，向内核提供 agent 服务。
 * 同时提供 loop-hooks，让别的插件在不改这个包的前提下改写请求。
 * 想换一套 loop 只需要替换这个插件，不需要改内核。
 */
export default class AgentLoopPlugin implements Agent, LoopHooks {
  static inject = ['llm', 'tools', 'session']
  static provides = ['agent', 'loop-hooks']
  static Config = Config

  readonly #hooks = new LoopHookRegistry()
  readonly #loop: AgentLoop

  constructor(ctx: Context, config: AgentLoopConfig) {
    // 默认值只来自插件配置声明；代码里不再写死具体轮数。
    const defaultMaxIterations = Number(Config.properties?.maxIterations?.default ?? 1)
    this.#loop = new AgentLoop(ctx, {
      maxIterations: config.maxIterations ?? defaultMaxIterations,
      toolTimeoutMs: config.toolTimeoutMs ?? 120000,
      provider: config.provider ?? '',
      model: config.model ?? '',
      reasoning: config.reasoning ?? '',
      ...(config.system ? { system: config.system } : {}),
      ...(config.temperature === undefined ? {} : { temperature: config.temperature }),
      ...(config.maxOutputTokens === undefined ? {} : { maxOutputTokens: config.maxOutputTokens }),
      hooks: this.#hooks,
      retry: {
        maxAttempts: config.retryMaxAttempts ?? 3,
        baseDelayMs: config.retryBaseDelayMs ?? 500,
        maxDelayMs: config.retryMaxDelayMs ?? 8000,
      },
      settleRounds: config.settleRounds ?? 2,
    })
  }

  run(options: AgentRunOptions): Promise<AgentRunResult> {
    return this.#loop.run(options)
  }

  beforeStep(hook: BeforeStepHook): Disposable {
    return this.#hooks.beforeStep(hook)
  }

  applyBeforeStep(input: StepContext): Promise<LlmMessage[]> {
    return this.#hooks.applyBeforeStep(input)
  }

  afterTools(hook: AfterToolsHook): Disposable {
    return this.#hooks.afterTools(hook)
  }

  beforeTool(hook: BeforeToolHook): Disposable {
    return this.#hooks.beforeTool(hook)
  }

  checkToolCall(input: ToolCallContext): Promise<{ hook: string; reason: string } | undefined> {
    return this.#hooks.checkToolCall(input)
  }

  compact(hook: CompactionHook): Disposable {
    return this.#hooks.compact(hook)
  }

  applyCompaction(
    input: CompactionContext,
  ): Promise<{ hook: string; result: CompactionResult } | undefined> {
    return this.#hooks.applyCompaction(input)
  }

  applyAfterTools(input: ToolsFinishedContext): Promise<LlmMessage[]> {
    return this.#hooks.applyAfterTools(input)
  }

  projectRequest(hook: RequestProjectionHook): Disposable {
    return this.#hooks.projectRequest(hook)
  }

  applyRequestProjection(input: RequestProjectionInput): Promise<RequestProjectionResult> {
    return this.#hooks.applyRequestProjection(input)
  }

  beforeFinish(hook: FinishHook): Disposable {
    return this.#hooks.beforeFinish(hook)
  }

  applyBeforeFinish(input: FinishContext): Promise<LlmMessage[]> {
    return this.#hooks.applyBeforeFinish(input)
  }
}
