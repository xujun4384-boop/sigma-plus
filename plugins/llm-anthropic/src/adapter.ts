import {
  LlmError,
  endpointUrl,
  httpFailure,
  isContextOverflow,
  readSse,
  retryAfterMsOf,
  transportFailure,
  type CredentialStore,
  type LlmMessage,
  type LlmModelInfo,
  type LlmProviderAdapter,
  type LlmRequest,
  type LlmStreamChunk,
  type LlmUsage,
} from '@sigma-plus/core'
import {
  modelInfoOf,
  type AnthropicModelConfig,
  type ResolvedAnthropicRoute,
} from './config.ts'

type WireBlock =
  | { type: 'text'; text: string }
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'thinking'; thinking: string; signature?: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string; is_error?: boolean }

interface WireMessage {
  role: 'user' | 'assistant'
  content: WireBlock[]
}

interface WireStreamEvent {
  type?: string
  index?: number
  content_block?: { type?: string; id?: string; name?: string }
  delta?: {
    type?: string
    text?: string
    thinking?: string
    signature?: string
    partial_json?: string
    stop_reason?: string | null
  }
  message?: { usage?: WireUsage }
  usage?: WireUsage
  error?: { type?: string; message?: string }
}

interface WireUsage {
  input_tokens?: number
  output_tokens?: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
}

/**
 * Anthropic Messages 适配器。
 * 与 OpenAI 系的关键差异都在这里收口：system 独立字段、tool_result 走 user 消息、
 * thinking 块带签名原样回传、输出上限必填。
 */
export class AnthropicAdapter implements LlmProviderAdapter {
  readonly id: string
  readonly name: string | undefined
  readonly #route: ResolvedAnthropicRoute
  readonly #credentials: CredentialStore
  readonly #fetch: typeof fetch

  constructor(route: ResolvedAnthropicRoute, credentials: CredentialStore, fetchImpl?: typeof fetch) {
    this.#route = route
    this.#credentials = credentials
    this.#fetch = fetchImpl ?? globalThis.fetch
    this.id = route.providerId
    this.name = route.name
  }

  defaultModel(): string {
    return this.#route.defaultModel ?? this.#route.models[0]?.id ?? ''
  }

  listModels(): readonly LlmModelInfo[] {
    return this.#route.models.map((model) => modelInfoOf(this.#route, model))
  }

  resolveModel(model: string): LlmModelInfo {
    const known = this.#route.models.find((item) => item.id === model)
    if (known) return modelInfoOf(this.#route, known)
    return {
      provider: this.id,
      id: model || this.defaultModel(),
      contextWindow: this.#route.defaultContextWindow,
      maxOutputTokens: this.#route.defaultMaxOutputTokens,
      inputModalities: ['text'],
    }
  }

  async *stream(request: LlmRequest, model: LlmModelInfo): AsyncIterable<LlmStreamChunk> {
    const maxTokens = request.maxOutputTokens ?? model.maxOutputTokens ?? this.#route.defaultMaxOutputTokens
    const modelConfig = this.#route.models.find((item) => item.id === model.id)
    const body = buildBody(request, model, maxTokens, this.#route, modelConfig)
    const url = endpointUrl(this.#route.baseUrl, '/messages')
    // 先解析凭据：缺 key 是配置问题，不能被下面的网络异常包装吞掉。
    const apiKey = this.#apiKey()

    let response: Response
    try {
      response = await this.#fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          'x-api-key': apiKey,
          'anthropic-version': this.#route.apiVersion,
          ...this.#route.headers,
        },
        body: JSON.stringify(body),
        ...(request.signal ? { signal: request.signal } : {}),
      })
    } catch (error) {
      throw new LlmError(transportFailure(error, this.id))
    }

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new LlmError(httpFailure(response.status, text, retryAfterMsOf(response)))
    }
    if (!response.body) {
      throw new LlmError({ code: 'NETWORK', message: `${this.id} 没有返回流式响应体` })
    }

    let reason: 'stop' | 'tool-calls' | 'max-tokens' = 'stop'
    let sawToolCall = false

    for await (const event of readSse(response)) {
      if (!event.data) continue
      const chunk = parseEvent(event.data, this.id)
      const kind = event.event ?? chunk.type

      switch (kind) {
        case 'message_start': {
          const usage = usageOf(chunk.message?.usage)
          if (usage) yield { type: 'usage', usage }
          break
        }
        case 'content_block_start': {
          if (chunk.content_block?.type === 'tool_use') {
            sawToolCall = true
            yield {
              type: 'tool-call',
              index: chunk.index ?? 0,
              ...(chunk.content_block.id ? { id: chunk.content_block.id } : {}),
              ...(chunk.content_block.name ? { name: chunk.content_block.name } : {}),
            }
          }
          break
        }
        case 'content_block_delta': {
          const delta = chunk.delta
          if (!delta) break
          if (delta.type === 'text_delta' && delta.text) {
            yield { type: 'text', text: delta.text }
          } else if (delta.type === 'thinking_delta' && delta.thinking) {
            yield { type: 'reasoning', text: delta.thinking }
          } else if (delta.type === 'signature_delta' && delta.signature) {
            yield { type: 'signature', signature: delta.signature }
          } else if (delta.type === 'input_json_delta' && delta.partial_json) {
            yield {
              type: 'tool-call',
              index: chunk.index ?? 0,
              argumentsDelta: delta.partial_json,
            }
          }
          break
        }
        case 'message_delta': {
          const usage = usageOf(chunk.usage)
          if (usage) yield { type: 'usage', usage }
          if (chunk.delta?.stop_reason) reason = finishReasonOf(chunk.delta.stop_reason)
          break
        }
        case 'error': {
          throw streamError(chunk, this.id)
        }
        default:
          break
      }
    }

    if (sawToolCall && reason === 'stop') reason = 'tool-calls'
    yield { type: 'finish', reason }
  }

  #apiKey(): string {
    const { apiKeyKey, apiKeyEnv, providerId } = this.#route
    const value = this.#credentials.get({
      // 托管仓库里按环境变量名存的值也要能取到，否则界面上填的 key 不生效。
      ...(apiKeyKey ?? apiKeyEnv ? { key: apiKeyKey ?? apiKeyEnv } : {}),
      ...(apiKeyEnv ? { env: apiKeyEnv } : {}),
    })
    if (value) return value
    const hint = [
      apiKeyEnv ? `环境变量 ${apiKeyEnv}` : '',
      apiKeyKey ? `托管凭据 ${apiKeyKey}` : '',
    ].filter(Boolean).join(' 或 ')
    throw new LlmError({
      code: 'MISSING_CREDENTIAL',
      message: hint
        ? `缺少 ${providerId} 的 API Key：请设置${hint}`
        : `缺少 ${providerId} 的 API Key：请在插件配置里填写 apiKeyEnv 或 apiKeyKey`,
    })
  }
}

function buildBody(
  request: LlmRequest,
  model: LlmModelInfo,
  maxTokens: number,
  route: ResolvedAnthropicRoute,
  modelConfig?: AnthropicModelConfig,
): Record<string, unknown> {
  // 目录里给了逐档参数就照抄（Kimi 用 output_config、MiniMax 用 adaptive），
  // 只有自定义路由才回退到 budget_tokens 的方案。
  const hasParams = request.reasoning !== undefined && modelConfig?.reasoningParams !== undefined
    && Object.prototype.hasOwnProperty.call(modelConfig.reasoningParams, request.reasoning)
  const params = hasParams ? modelConfig?.reasoningParams?.[request.reasoning ?? ''] : undefined
  const thinking = hasParams
    ? { enabled: isThinkingEnabled(params) }
    : resolveThinking(request.reasoning, maxTokens, route)
  const { system, messages } = serializeMessages(request.messages, thinking.enabled)

  const body: Record<string, unknown> = {
    model: model.id,
    max_tokens: maxTokens,
    messages,
    stream: true,
  }
  if (system) body.system = system
  if (hasParams) {
    if (params && typeof params === 'object') Object.assign(body, params)
  } else if (thinking.enabled && 'budgetTokens' in thinking) {
    body.thinking = { type: 'enabled', budget_tokens: thinking.budgetTokens }
  }
  if (request.tools.length > 0) {
    body.tools = request.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    }))
  }
  if (request.temperature !== undefined) body.temperature = request.temperature
  return body
}

/** 带 thinking 块的请求才回放历史思考；off/disabled 时剥离，避免服务端 400。 */
function isThinkingEnabled(params: Record<string, unknown> | null | undefined): boolean {
  if (!params) return false
  const thinking = params.thinking
  if (typeof thinking !== 'object' || thinking === null) return false
  const type = (thinking as { type?: unknown }).type
  return typeof type === 'string' && type !== 'disabled'
}

function resolveThinking(
  reasoning: string | undefined,
  maxTokens: number,
  route: ResolvedAnthropicRoute,
): { enabled: boolean; budgetTokens: number } {
  if (!reasoning || reasoning === 'off' || reasoning === 'none') {
    return { enabled: false, budgetTokens: 0 }
  }
  const budgetTokens = route.thinkingBudgets?.[reasoning]
  if (!budgetTokens) {
    throw new LlmError({
      code: 'INVALID_REQUEST',
      message: `路由 ${route.providerId} 未配置 thinkingBudgets.${reasoning}，无法启用思考`,
    })
  }
  if (budgetTokens >= maxTokens) {
    throw new LlmError({
      code: 'INVALID_REQUEST',
      message: `思考预算 ${budgetTokens} 必须小于输出上限 ${maxTokens}（路由 ${route.providerId}）`,
    })
  }
  return { enabled: true, budgetTokens }
}

/**
 * 消息序列化。三个必须先处理的差异：
 * 1. system 是独立字段，不进 messages；
 * 2. 工具结果放在 user 消息的 tool_result 块里，并与相邻同角色消息合并；
 * 3. 关闭思考时不能回传 thinking 块，否则服务端直接 400。
 */
export function serializeMessages(
  messages: readonly LlmMessage[],
  replayThinking: boolean,
): { system: string; messages: WireMessage[] } {
  const systemParts: string[] = []
  const wire: WireMessage[] = []

  const push = (role: 'user' | 'assistant', blocks: WireBlock[]): void => {
    if (blocks.length === 0) return
    const last = wire[wire.length - 1]
    if (last && last.role === role) {
      last.content.push(...blocks)
      return
    }
    wire.push({ role, content: blocks })
  }

  for (const message of messages) {
    if (message.role === 'system') {
      if (message.content.trim()) systemParts.push(message.content)
      continue
    }
    if (message.role === 'user') {
      const blocks: WireBlock[] = []
      if (message.content) blocks.push({ type: 'text', text: message.content })
      for (const image of message.images ?? []) {
        if (!image.data) continue
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: image.mediaType, data: image.data },
        })
      }
      // 空文本消息也要保留，避免把「用户只发了图片」变成两条消息之间的空档。
      if (blocks.length === 0) blocks.push({ type: 'text', text: '' })
      push('user', blocks)
      continue
    }
    if (message.role === 'tool') {
      push('user', [{
        type: 'tool_result',
        tool_use_id: message.toolCallId,
        content: message.content,
        ...(message.isError ? { is_error: true } : {}),
      }])
      continue
    }

    const blocks: WireBlock[] = []
    for (const block of message.content) {
      if (block.type === 'text') {
        if (block.text) blocks.push({ type: 'text', text: block.text })
        continue
      }
      if (block.type === 'reasoning') {
        if (!replayThinking || !block.text) continue
        blocks.push({
          type: 'thinking',
          thinking: block.text,
          ...(block.signature ? { signature: block.signature } : {}),
        })
        continue
      }
      blocks.push({
        type: 'tool_use',
        id: block.id,
        name: block.name,
        input: parseArguments(block.arguments),
      })
    }
    push('assistant', blocks)
  }

  return { system: systemParts.join('\n\n'), messages: wire }
}

function parseArguments(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {}
  } catch {
    return {}
  }
}

function parseEvent(data: string, provider: string): WireStreamEvent {
  try {
    return JSON.parse(data) as WireStreamEvent
  } catch {
    throw new LlmError({
      code: 'INVALID_REQUEST',
      message: `${provider} 返回了无法解析的流式数据: ${data.slice(0, 200)}`,
    })
  }
}

function streamError(chunk: WireStreamEvent, provider: string): LlmError {
  const type = chunk.error?.type ?? ''
  const message = chunk.error?.message ?? '未知错误'
  const code = type === 'authentication_error'
    ? 'AUTH'
    : type === 'permission_error'
      ? 'AUTH'
      : type === 'rate_limit_error'
        ? 'RATE_LIMIT'
        : type === 'overloaded_error'
          ? 'SERVER'
          : isContextOverflow(`${type} ${message}`)
            ? 'CONTEXT_WINDOW_EXCEEDED'
            : 'INVALID_REQUEST'
  return new LlmError({ code, message: `${provider} 返回错误：${message}` })
}

function usageOf(usage: WireUsage | undefined): LlmUsage | undefined {
  if (!usage) return undefined
  return {
    ...(usage.input_tokens === undefined ? {} : { inputTokens: usage.input_tokens }),
    ...(usage.output_tokens === undefined ? {} : { outputTokens: usage.output_tokens }),
    ...(usage.cache_read_input_tokens === undefined
      ? {}
      : { cacheReadTokens: usage.cache_read_input_tokens }),
    ...(usage.cache_creation_input_tokens === undefined
      ? {}
      : { cacheWriteTokens: usage.cache_creation_input_tokens }),
  }
}

function finishReasonOf(reason: string): 'stop' | 'tool-calls' | 'max-tokens' {
  if (reason === 'tool_use') return 'tool-calls'
  if (reason === 'max_tokens') return 'max-tokens'
  return 'stop'
}
