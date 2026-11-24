import { randomUUID } from 'node:crypto'
import {
  LlmError,
  type Context,
  type JsonSchema,
  type LlmErrorCode,
  type LlmModelInfo,
  type LlmProviderAdapter,
  type LlmRequest,
  type LlmRouter,
  type LlmStreamChunk,
} from '@sigma-plus/core'

export interface MockToolCall {
  id?: string
  name: string
  arguments?: Record<string, unknown>
  /** 直接指定流式参数原文，用来模拟截断/非法 JSON。 */
  rawArguments?: string
}

/** 让某一轮确定性地失败若干次，用来验证重试与错误处理。 */
export interface MockFailure {
  code?: string
  message?: string
  count?: number
}

export interface MockTurn {
  reasoning?: string
  text?: string
  toolCalls?: MockToolCall[]
  failures?: MockFailure
}

export interface MockConfig {
  model?: string
  contextWindow?: number
  maxOutputTokens?: number
  /** 模拟模型能力；不含 image 时，带图片的请求会像真实厂商一样报错。 */
  inputModalities?: Array<'text' | 'image'>
  /** 每轮上报的 token 用量，默认 32/16；用于验证界面统计。 */
  usage?: { inputTokens?: number; outputTokens?: number }
  turns: MockTurn[]
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['turns'],
  properties: {
    model: { type: 'string', default: 'mock-1', description: '暴露给路由的模型 id' },
    contextWindow: { type: 'integer', minimum: 1, default: 128000, description: '模拟的上下文窗口' },
    maxOutputTokens: { type: 'integer', minimum: 1, default: 4096, description: '模拟的输出上限' },
    inputModalities: {
      type: 'array',
      default: ['text'],
      description: '模拟模型的输入模态；不含 image 时，带图片的请求会报错',
      items: { type: 'string', enum: ['text', 'image'] },
    },
    usage: {
      type: 'object',
      additionalProperties: false,
      description: '每轮上报的 token 用量（默认 32/16），用于验证界面统计',
      properties: {
        inputTokens: { type: 'integer', minimum: 0, default: 32 },
        outputTokens: { type: 'integer', minimum: 0, default: 16 },
      },
    },
    turns: {
      type: 'array',
      description: '按轮编排的模型响应',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          reasoning: { type: 'string', description: '思考内容（流式输出为 reasoning 块）' },
          text: { type: 'string' },
          failures: {
            type: 'object',
            additionalProperties: false,
            description: '按次数确定性地抛出错误，用于验证重试路径',
            properties: {
              code: { type: 'string', default: 'SERVER', description: 'LlmErrorCode，如 RATE_LIMIT / SERVER / AUTH' },
              message: { type: 'string', description: '错误信息' },
              count: { type: 'integer', minimum: 1, default: 1, description: '失败次数' },
            },
          },
          toolCalls: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['name'],
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                arguments: { type: 'object', additionalProperties: true },
                rawArguments: { type: 'string', description: '直接指定参数原文，模拟截断或非法 JSON' },
              },
            },
          },
        },
      },
    },
  },
}

/** 流式分片长度：让 UI 的分片渲染路径真正被走到。 */
const CHUNK_SIZE = 6

/**
 * 可编排的 provider：按"已出现的 assistant 消息数"取下一回合。
 * 它不是"假模型"，而是一个确定性的 provider 适配器，用于测试和离线演示。
 */
export default class MockProvider {
  static inject = ['llm']
  static Config = Config

  constructor(ctx: Context, config: MockConfig) {
    const llm = ctx.require<LlmRouter>('llm')
    ctx.effect(() => llm.register(new MockAdapter(config)))
  }
}

class MockAdapter implements LlmProviderAdapter {
  readonly id = 'mock'
  readonly name = 'Mock'
  readonly #config: MockConfig
  readonly #info: LlmModelInfo
  /** 每轮已注入的失败次数：同一轮重试时不会无限失败。 */
  readonly #attempts = new Map<number, number>()

  constructor(config: MockConfig) {
    this.#config = config
    this.#info = {
      provider: this.id,
      id: config.model ?? 'mock-1',
      name: 'Mock 模型',
      contextWindow: config.contextWindow ?? 128000,
      maxOutputTokens: config.maxOutputTokens ?? 4096,
      inputModalities: config.inputModalities ?? ['text'],
      reasoningEfforts: ['off', 'low', 'high'],
      defaultReasoning: 'off',
    }
  }

  defaultModel(): string {
    return this.#info.id
  }

  listModels(): readonly LlmModelInfo[] {
    return [this.#info]
  }

  resolveModel(model: string): LlmModelInfo {
    return { ...this.#info, id: model || this.#info.id }
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamChunk> {
    if (!this.#info.inputModalities?.includes('image')) {
      const hasImage = request.messages.some((message) => (
        message.role === 'user' && message.images?.some((image) => image.data)
      ))
      if (hasImage) {
        throw new LlmError({ code: 'INVALID_REQUEST', message: 'mock 模型不支持图片输入' })
      }
    }

    const turnIndex = request.messages.filter((message) => message.role === 'assistant').length
    const turn = this.#config.turns[turnIndex] ?? { text: '' }

    const failures = turn.failures
    if (failures !== undefined) {
      const used = this.#attempts.get(turnIndex) ?? 0
      if (used < (failures.count ?? 1)) {
        this.#attempts.set(turnIndex, used + 1)
        throw new LlmError({
          code: (failures.code ?? 'SERVER') as LlmErrorCode,
          message: failures.message ?? `mock 第 ${turnIndex + 1} 轮失败`,
        })
      }
    }

    if (turn.reasoning) {
      for (const text of split(turn.reasoning)) {
        yield { type: 'reasoning', text }
      }
      yield { type: 'signature', signature: 'mock-thinking-signature' }
    }

    for (const text of split(turn.text ?? '')) {
      yield { type: 'text', text }
    }

    const toolCalls = (turn.toolCalls ?? []).map((call, index) => ({
      index,
      id: call.id ?? randomUUID(),
      name: call.name,
      args: call.rawArguments ?? JSON.stringify(call.arguments ?? {}),
    }))

    // 工具调用也按增量给出：先 id/name，再分片参数，覆盖装配器的拼接路径。
    for (const pending of toolCalls) {
      yield { type: 'tool-call', index: pending.index, id: pending.id, name: pending.name }
      for (const delta of split(pending.args)) {
        yield { type: 'tool-call', index: pending.index, argumentsDelta: delta }
      }
    }

    yield {
      type: 'usage',
      usage: { inputTokens: this.#config.usage?.inputTokens ?? 32, outputTokens: this.#config.usage?.outputTokens ?? 16 },
    }
    yield { type: 'finish', reason: toolCalls.length > 0 ? 'tool-calls' : 'stop' }
  }
}

function split(text: string): string[] {
  if (!text) return []
  const chars = [...text]
  const chunks: string[] = []
  for (let index = 0; index < chars.length; index += CHUNK_SIZE) {
    chunks.push(chars.slice(index, index + CHUNK_SIZE).join(''))
  }
  return chunks
}
