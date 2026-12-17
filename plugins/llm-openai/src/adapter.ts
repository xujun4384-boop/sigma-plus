import {
  LlmError,
  contentText,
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
  type LlmImagePart,
} from '@sigma-plus/core'
import { modelInfoOf, type ResolvedRoute } from './config.ts'

interface WireToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

type WireContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

interface WireMessage {
  role: 'system' | 'developer' | 'user' | 'assistant' | 'tool'
  content: string | WireContentPart[] | null
  tool_calls?: WireToolCall[]
  tool_call_id?: string
  name?: string
  reasoning_content?: string
  /** 协议差异字段（例如 Kimi 的 thinking 回传）按 compat 动态写入。 */
  [key: string]: unknown
}

interface WireDelta {
  content?: unknown
  reasoning_content?: unknown
  reasoning?: unknown
  tool_calls?: Array<{
    index?: number
    id?: string
    function?: { name?: string; arguments?: string }
  }>
}

interface WireChoice {
  delta?: WireDelta
  finish_reason?: string | null
}

interface WireChunk {
  choices?: WireChoice[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    total_tokens?: number
    prompt_tokens_details?: { cached_tokens?: number }
    completion_tokens_details?: { reasoning_tokens?: number }
  }
  error?: { message?: string; type?: string; code?: string }
}

/**
 * OpenAI 兼容适配器：一份实现覆盖所有遵循 chat/completions 协议的服务。
 * 与厂商相关的只有 compat 表里的几个开关。
 */
export class OpenAiAdapter implements LlmProviderAdapter {
  readonly id: string
  readonly name: string | undefined
  readonly #route: ResolvedRoute
  readonly #credentials: CredentialStore
  readonly #fetch: typeof fetch

  constructor(route: ResolvedRoute, credentials: CredentialStore, fetchImpl?: typeof fetch) {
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
    // 未收录的模型：能力未知，只给兜底值，也不声明思考档位（避免误判不支持）。
    return {
      provider: this.id,
      id: model || this.defaultModel(),
      contextWindow: this.#route.defaultContextWindow,
      maxOutputTokens: this.#route.defaultMaxOutputTokens,
      inputModalities: ['text'],
    }
  }

  async *stream(request: LlmRequest, model: LlmModelInfo): AsyncIterable<LlmStreamChunk> {
    const body = this.#buildBody(request, model)
    const url = endpointUrl(this.#route.baseUrl, '/chat/completions')
    // 先解析凭据：缺 key 是配置问题，不能被下面的网络异常包装吞掉。
    const apiKey = this.#apiKey()

    let response: Response
    try {
      response = await this.#fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          authorization: `Bearer ${apiKey}`,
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
      if (event.data === '[DONE]') break
      const chunk = parseChunk(event.data, this.id)
      if (chunk.error) throw streamError(chunk, this.id)

      const usage = usageOf(chunk)
      if (usage) yield { type: 'usage', usage }

      const choice = chunk.choices?.[0]
      if (!choice) continue

      const delta = choice.delta
      if (delta) {
        const reasoning = reasoningOf(delta)
        if (reasoning) yield { type: 'reasoning', text: reasoning }
        if (typeof delta.content === 'string' && delta.content) {
          yield { type: 'text', text: delta.content }
        }
        for (const call of delta.tool_calls ?? []) {
          sawToolCall = true
          yield {
            type: 'tool-call',
            index: call.index ?? 0,
            ...(call.id ? { id: call.id } : {}),
            ...(call.function?.name ? { name: call.function.name } : {}),
            ...(call.function?.arguments ? { argumentsDelta: call.function.arguments } : {}),
          }
        }
      }

      if (choice.finish_reason) reason = finishReasonOf(choice.finish_reason)
    }

    // 部分服务端只在最后一个块给 finish_reason，甚至不给；有工具调用就按工具调用结束。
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

  #buildBody(request: LlmRequest, model: LlmModelInfo): Record<string, unknown> {
    const compat = this.#route.compat
    // 同一个服务端点下，不同模型的上限字段名和思考参数可能不同。
    const modelConfig = this.#route.models.find((item) => item.id === model.id)
    const wireMessages = compat.imageInLastMessageOnly
      ? hoistImagesToLastUser(request.messages)
      : request.messages
    const body: Record<string, unknown> = {
      model: model.id,
      messages: serializeMessages(wireMessages, compat, modelConfig?.reasoningHistoryField),
      stream: true,
    }
    if (request.tools.length > 0) {
      body.tools = request.tools.map((tool) => ({
        type: 'function',
        function: {
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        },
      }))
      body.tool_choice = 'auto'
    }
    if (compat.includeUsage) body.stream_options = { include_usage: true }
    if (request.temperature !== undefined) body.temperature = request.temperature

    const maxTokens = request.maxOutputTokens ?? model.maxOutputTokens
    if (maxTokens !== undefined) {
      body[modelConfig?.maxTokensField ?? compat.maxTokensField] = maxTokens
    }

    const reasoning = request.reasoning
    const params = modelConfig?.reasoningParams
    const hasEntry = reasoning !== undefined && params !== undefined
      && Object.prototype.hasOwnProperty.call(params, reasoning)
    if (hasEntry) {
      // 目录里给了逐档参数就照抄；值为 null 表示这一档不注入任何参数。
      const patch = params?.[reasoning]
      if (patch && typeof patch === 'object') Object.assign(body, patch)
    } else if (reasoning && reasoning !== 'off' && reasoning !== 'none') {
      if (compat.reasoningField === 'reasoning_effort') body.reasoning_effort = reasoning
      else if (compat.reasoningField === 'thinking') body.thinking = { type: 'enabled' }
    } else if (reasoning === 'off' && compat.reasoningField === 'thinking') {
      body.thinking = { type: 'disabled' }
    }

    return body
  }
}

/**
 * 部分上游只识别请求最后一条消息里的图片，历史消息里的图片会被静默丢弃。
 * 这里把历史带图消息的图片合并到最后一条 user 消息，并在原消息留下文字说明，
 * 让模型仍能拿到图片。最后一条不是 user（例如工具结果）时不处理，
 * 避免把 user 消息插进工具调用批次导致上游 400。
 */
export function hoistImagesToLastUser(messages: readonly LlmMessage[]): LlmMessage[] {
  const lastIndex = messages.length - 1
  const last = messages[lastIndex]
  if (!last || last.role !== 'user') return [...messages]

  const moved: LlmImagePart[] = []
  const output = messages.map((message, index) => {
    if (index === lastIndex || message.role !== 'user') return message
    const images = (message.images ?? []).filter((image) => image.data)
    if (images.length === 0) return message
    moved.push(...images)
    return {
      ...message,
      content: `${message.content}\n[此前的 ${images.length} 张图片已随最新一条消息一并发送]`.trim(),
      images: undefined,
    }
  })
  if (moved.length === 0) return output

  const lastUser = output[lastIndex]
  if (!lastUser || lastUser.role !== 'user') return output
  output[lastIndex] = { ...lastUser, images: [...(lastUser.images ?? []), ...moved] }
  return output
}

export function serializeMessages(
  messages: readonly LlmMessage[],
  compat: ResolvedRoute['compat'],
  historyFieldOverride?: string,
): WireMessage[] {
  const wire: WireMessage[] = []
  for (const message of messages) {
    if (message.role === 'system') {
      wire.push({
        role: compat.developerRole ? 'developer' : 'system',
        content: message.content,
      })
      continue
    }
    if (message.role === 'user') {
      const images = (message.images ?? []).filter((image) => image.data)
      if (images.length === 0) {
        wire.push({ role: 'user', content: message.content })
        continue
      }
      // 有图片时按内容块发送；纯文本仍走字符串，兼容只认字符串的端点。
      const parts: WireContentPart[] = []
      if (message.content.trim()) parts.push({ type: 'text', text: message.content })
      for (const image of images) {
        parts.push({
          type: 'image_url',
          image_url: { url: `data:${image.mediaType};base64,${image.data}` },
        })
      }
      wire.push({ role: 'user', content: parts })
      continue
    }
    if (message.role === 'tool') {
      wire.push({
        role: 'tool',
        content: message.content,
        tool_call_id: message.toolCallId,
        ...(compat.toolResultName && message.name ? { name: message.name } : {}),
      })
      continue
    }

    const calls = message.content.filter((block) => block.type === 'toolCall')
    const text = contentText(message.content)
    const entry: WireMessage = {
      role: 'assistant',
      content: text === '' && calls.length > 0 ? null : text,
    }
    if (calls.length > 0) {
      entry.tool_calls = calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments === '' ? '{}' : call.arguments },
      }))
    }
    const historyField = historyFieldOverride
      ?? (compat.reasoningContent ? 'reasoning_content' : undefined)
    if (historyField) {
      const reasoning = message.content
        .filter((block) => block.type === 'reasoning')
        .map((block) => block.text)
        .join('')
      if (reasoning) entry[historyField] = reasoning
    }
    wire.push(entry)
  }
  return wire
}

function parseChunk(data: string, provider: string): WireChunk {
  try {
    return JSON.parse(data) as WireChunk
  } catch {
    throw new LlmError({
      code: 'INVALID_REQUEST',
      message: `${provider} 返回了无法解析的流式数据: ${data.slice(0, 200)}`,
    })
  }
}

function streamError(chunk: WireChunk, provider: string): LlmError {
  const message = chunk.error?.message ?? '未知错误'
  const text = `${chunk.error?.type ?? ''} ${chunk.error?.code ?? ''} ${message}`
  const code = isContextOverflow(text)
    ? 'CONTEXT_WINDOW_EXCEEDED'
    : /rate.?limit|too many requests/iu.test(text)
      ? 'RATE_LIMIT'
      : /quota|balance|insufficient/iu.test(text)
        ? 'QUOTA'
        : 'INVALID_REQUEST'
  return new LlmError({ code, message: `${provider} 返回错误：${message}` })
}

function reasoningOf(delta: WireDelta): string {
  if (typeof delta.reasoning_content === 'string') return delta.reasoning_content
  if (typeof delta.reasoning === 'string') return delta.reasoning
  return ''
}

function usageOf(chunk: WireChunk): LlmUsage | undefined {
  const usage = chunk.usage
  if (!usage) return undefined
  // OpenAI 系的 prompt_tokens 已包含命中缓存的部分，而 LlmUsage 约定
  // inputTokens 与 cacheReadTokens 互斥计数；这里减掉缓存部分避免重复统计。
  const cached = usage.prompt_tokens_details?.cached_tokens
  const inputTokens = usage.prompt_tokens === undefined
    ? undefined
    : Math.max(0, usage.prompt_tokens - (cached ?? 0))
  return {
    ...(inputTokens === undefined ? {} : { inputTokens }),
    ...(usage.completion_tokens === undefined ? {} : { outputTokens: usage.completion_tokens }),
    ...(cached === undefined ? {} : { cacheReadTokens: cached }),
    ...(usage.completion_tokens_details?.reasoning_tokens === undefined
      ? {}
      : { reasoningTokens: usage.completion_tokens_details.reasoning_tokens }),
  }
}

function finishReasonOf(reason: string): 'stop' | 'tool-calls' | 'max-tokens' {
  if (reason === 'tool_calls' || reason === 'function_call') return 'tool-calls'
  if (reason === 'length') return 'max-tokens'
  return 'stop'
}
