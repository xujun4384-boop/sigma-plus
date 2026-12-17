import { toDisposable, type Disposable } from './disposable.ts'

/**
 * 与厂商无关的模型调用契约。
 *
 * 三层刻意分开：
 * - 内容块 / 消息：模型看到的一切，可原样落盘与回放；
 * - 流式块：只在传输层出现，由装配器还原成内容块；
 * - 模型能力：上下文窗口、输出上限、模态、思考档位，投影与预算只读它。
 *
 * 内核不认识任何具体厂商；provider 插件实现 LlmProviderAdapter，
 * 把自家协议差异收敛在适配器内部。
 */

// ── 内容块 ──

export interface LlmTextBlock {
  type: 'text'
  text: string
}

export interface LlmReasoningBlock {
  type: 'reasoning'
  text: string
  /** 厂商给的思考签名（Anthropic 的 signature 等），多轮要原样回传。 */
  signature?: string
}

export interface LlmToolCallBlock {
  type: 'toolCall'
  id: string
  name: string
  /** 原始 JSON 字符串：流式只能增量拼接，解析交给 loop。 */
  arguments: string
}

export type LlmContentBlock = LlmTextBlock | LlmReasoningBlock | LlmToolCallBlock

// ── 消息 ──

/**
 * 消息来源标记。宿主内部注入的消息（例如技能目录）会带 kind；
 * 供应商序列化忽略它，界面据此不把它当成用户输入展示。
 */
export interface LlmMessageSource {
  kind: string
}

/**
 * 随用户消息发送的图片。
 * data 是 base64，只在当前请求的内存里存在；会话日志只记 ref，
 * 回放时按 ref 从会话媒体目录读回，避免日志被 base64 撑爆。
 */
export interface LlmImagePart {
  mediaType: string
  data?: string
  ref?: string
  name?: string
}

export interface LlmSystemMessage {
  role: 'system'
  content: string
  source?: LlmMessageSource
}

export interface LlmUserMessage {
  role: 'user'
  content: string
  images?: readonly LlmImagePart[]
  source?: LlmMessageSource
}

export interface LlmAssistantMessage {
  role: 'assistant'
  content: readonly LlmContentBlock[]
  source?: LlmMessageSource
}

export interface LlmToolMessage {
  role: 'tool'
  toolCallId: string
  /** 部分协议（如 OpenAI 兼容）要求工具名一起回传。 */
  name?: string
  content: string
  isError?: boolean
  source?: LlmMessageSource
}

export type LlmMessage =
  | LlmSystemMessage
  | LlmUserMessage
  | LlmAssistantMessage
  | LlmToolMessage

export type LlmRole = LlmMessage['role']

/** 已解析的工具调用：loop 执行工具时用它，避免再处理 JSON 字符串。 */
export interface LlmToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

export interface LlmToolSpec {
  name: string
  description: string
  parameters: Record<string, unknown>
}

// ── 用量与结束原因 ──

export interface LlmUsage {
  inputTokens?: number
  outputTokens?: number
  /** 命中提示缓存的部分，与 inputTokens 互斥计数。 */
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
}

export type LlmFinishReason = 'stop' | 'tool-calls' | 'max-tokens' | 'aborted' | 'error'

export type LlmErrorCode =
  | 'NO_PROVIDER'
  | 'MISSING_CREDENTIAL'
  | 'INVALID_CREDENTIAL'
  | 'AUTH'
  | 'QUOTA'
  | 'RATE_LIMIT'
  | 'INVALID_REQUEST'
  | 'UNSUPPORTED_REASONING_EFFORT'
  | 'CONTEXT_WINDOW_EXCEEDED'
  | 'SERVER'
  | 'NETWORK'
  | 'ABORTED'
  | 'UNKNOWN'

export interface LlmFailure {
  code: LlmErrorCode
  message: string
  status?: number
  retryAfterMs?: number
}

/** 统一失败类型：provider 插件把 HTTP/协议错误都归一成它。 */
export class LlmError extends Error {
  readonly code: LlmErrorCode
  readonly status: number | undefined
  readonly retryAfterMs: number | undefined

  constructor(failure: LlmFailure) {
    super(failure.message)
    this.name = 'LlmError'
    this.code = failure.code
    this.status = failure.status
    this.retryAfterMs = failure.retryAfterMs
  }

  toFailure(): LlmFailure {
    return {
      code: this.code,
      message: this.message,
      ...(this.status === undefined ? {} : { status: this.status }),
      ...(this.retryAfterMs === undefined ? {} : { retryAfterMs: this.retryAfterMs }),
    }
  }
}

// ── 流式块 ──

export type LlmStreamChunk =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  /** 思考签名增量，归属最近一个 reasoning 块。 */
  | { type: 'signature'; signature: string }
  | {
    type: 'tool-call'
    /** 同一次回答里的工具调用序号，用于把增量拼到同一个块上。 */
    index: number
    id?: string
    name?: string
    argumentsDelta?: string
  }
  | { type: 'usage'; usage: LlmUsage }
  | { type: 'finish'; reason: LlmFinishReason; failure?: LlmFailure }

// ── 模型能力 ──

export type LlmModality = 'text' | 'image'

export interface LlmModelInfo {
  provider: string
  /** 厂商显示名（路由配置里的名称）；界面按厂商分组时用它做标题。 */
  providerName?: string
  id: string
  name?: string
  /** 上下文窗口（提示 + 输出）。 */
  contextWindow?: number
  maxOutputTokens?: number
  /** 仅用于界面展示的计费倍率（例如 0.3 显示为 ×0.3，0 表示免费）。 */
  displayMultiplier?: number
  inputModalities?: readonly LlmModality[]
  /** 可用思考档位 id，由 provider 定义（off/low/high/max…）。 */
  reasoningEfforts?: readonly string[]
  defaultReasoning?: string
}

// ── 请求 ──

export interface LlmRequest {
  /** 省略时用第一个注册的 provider。 */
  provider?: string
  /** 省略时用 provider 的默认模型。 */
  model?: string
  messages: readonly LlmMessage[]
  tools: readonly LlmToolSpec[]
  /** 思考档位 id；不支持的档位直接报错，不做静默降级。 */
  reasoning?: string
  maxOutputTokens?: number
  temperature?: number
  signal?: AbortSignal
}

export interface ResolvedLlmCall {
  adapter: LlmProviderAdapter
  model: LlmModelInfo
}

/**
 * 预置的模型服务目录项：设置里可以一键添加，用户只需要补凭据。
 *
 * 目录由 provider 插件声明（它最清楚自家协议与已知模型），
 * 内核只负责收集，不内置任何厂商信息。
 */
export interface LlmProviderPreset {
  /** 声明该预设的插件 id：保存时写回它的配置。 */
  pluginId: string
  /** 协议标识，用于界面分组（如 openai / anthropic）。 */
  protocol: string
  id: string
  name: string
  description?: string
  /** 直接并入该插件配置的服务端点对象。 */
  route: Record<string, unknown>
}

/** provider 插件实现的唯一必需接口。 */
export interface LlmProviderAdapter {
  readonly id: string
  readonly name?: string
  defaultModel(): string
  listModels(): readonly LlmModelInfo[]
  /** 未收录的模型也要能返回兜底能力，不能返回 undefined。 */
  resolveModel(model: string): LlmModelInfo
  stream(request: LlmRequest, model: LlmModelInfo): AsyncIterable<LlmStreamChunk>
}

// ── 流式装配 ──

export interface LlmAssembledMessage {
  content: LlmContentBlock[]
  usage?: LlmUsage
  finishReason: LlmFinishReason
  failure?: LlmFailure
}

/**
 * 把流式块还原成内容块。顺序保留：思考 → 回答 → 工具调用，
 * 同一类型的连续增量合并到同一个块。
 */
export class LlmMessageAssembler {
  readonly #content: LlmContentBlock[] = []
  readonly #toolIndexes = new Map<number, number>()
  #usage: LlmUsage | undefined
  #finish: { reason: LlmFinishReason; failure?: LlmFailure } | undefined

  push(chunk: LlmStreamChunk): void {
    switch (chunk.type) {
      case 'text':
        this.#appendText('text', chunk.text)
        break
      case 'reasoning':
        this.#appendText('reasoning', chunk.text)
        break
      case 'signature': {
        const last = this.#content[this.#content.length - 1]
        if (last?.type === 'reasoning') last.signature = `${last.signature ?? ''}${chunk.signature}`
        break
      }
      case 'tool-call':
        this.#appendToolCall(chunk)
        break
      case 'usage':
        this.#usage = { ...this.#usage, ...chunk.usage }
        break
      case 'finish':
        this.#finish = {
          reason: chunk.reason,
          ...(chunk.failure === undefined ? {} : { failure: chunk.failure }),
        }
        break
    }
  }

  result(): LlmAssembledMessage {
    const finish = this.#finish ?? { reason: 'stop' as const }
    // 被截断的回答里工具调用大概率不完整，留着会让 loop 调错工具。
    const content = finish.reason === 'max-tokens'
      ? this.#content.filter((block) => block.type !== 'toolCall')
      : [...this.#content]
    return {
      content,
      ...(this.#usage === undefined ? {} : { usage: this.#usage }),
      finishReason: finish.reason,
      ...(finish.failure === undefined ? {} : { failure: finish.failure }),
    }
  }

  #appendText(kind: 'text' | 'reasoning', delta: string): void {
    if (!delta) return
    const last = this.#content[this.#content.length - 1]
    if (last && last.type === kind) {
      last.text += delta
      return
    }
    this.#content.push(kind === 'text' ? { type: 'text', text: delta } : { type: 'reasoning', text: delta })
  }

  #appendToolCall(chunk: Extract<LlmStreamChunk, { type: 'tool-call' }>): void {
    const existing = this.#toolIndexes.get(chunk.index)
    if (existing === undefined) {
      this.#content.push({
        type: 'toolCall',
        id: chunk.id ?? `call_${chunk.index}`,
        name: chunk.name ?? '',
        arguments: chunk.argumentsDelta ?? '',
      })
      this.#toolIndexes.set(chunk.index, this.#content.length - 1)
      return
    }
    const block = this.#content[existing]
    if (!block || block.type !== 'toolCall') return
    if (chunk.id) block.id = chunk.id
    if (chunk.name) block.name = chunk.name
    if (chunk.argumentsDelta) block.arguments += chunk.argumentsDelta
  }
}

/** 内容块里的纯文本（用于兜底展示与结果返回）。 */
export function contentText(content: readonly LlmContentBlock[]): string {
  return content.filter((block) => block.type === 'text').map((block) => block.text).join('')
}

/** 内容块里的全部工具调用；参数解析失败时带上原因。 */
export function contentToolCalls(
  content: readonly LlmContentBlock[],
): Array<LlmToolCall & { parseError?: string }> {
  const calls: Array<LlmToolCall & { parseError?: string }> = []
  for (const block of content) {
    if (block.type !== 'toolCall') continue
    try {
      const parsed: unknown = block.arguments.trim() === '' ? {} : JSON.parse(block.arguments)
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        calls.push({
          id: block.id,
          name: block.name,
          arguments: {},
          parseError: '工具参数必须是 JSON 对象',
        })
        continue
      }
      calls.push({ id: block.id, name: block.name, arguments: parsed as Record<string, unknown> })
    } catch {
      calls.push({
        id: block.id,
        name: block.name,
        arguments: {},
        parseError: '工具参数不是合法 JSON',
      })
    }
  }
  return calls
}

/**
 * 工具批次必须连续：assistant 声明的 tool_calls 之后要先跟齐本批的 tool 结果，
 * 才能出现别的角色。严格的服务端（例如 Kimi Code）在批次中间遇到其它消息时，
 * 会判定剩余 tool_call_id 没有响应并直接 400。这里把夹在批次中间的消息后移，
 * 只影响发给模型的那份视图，不改动已落盘的历史顺序。
 */
export function orderToolBatches(messages: readonly LlmMessage[]): LlmMessage[] {
  const ordered: LlmMessage[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (!message) continue
    ordered.push(message)
    if (message.role !== 'assistant') continue

    const pending = new Set(
      message.content.filter((block) => block.type === 'toolCall').map((block) => block.id),
    )
    if (pending.size === 0) continue

    const deferred: LlmMessage[] = []
    let cursor = index + 1
    while (cursor < messages.length && pending.size > 0) {
      const next = messages[cursor]
      if (!next) break
      if (next.role === 'tool') {
        // 不属于本批的工具结果：说明历史本身缺了声明，交给后面的逻辑按原样处理。
        if (!pending.has(next.toolCallId)) break
        pending.delete(next.toolCallId)
        ordered.push(next)
        cursor += 1
        continue
      }
      deferred.push(next)
      cursor += 1
    }
    ordered.push(...deferred)
    index = cursor - 1
  }
  return ordered
}

// ── 路由服务 ──

export interface SelectLlmOptions {
  provider?: string
  model?: string
}

/**
 * llm 服务：按 provider + model 把请求路由到适配器。
 * 它不做序列化、不碰网络，只负责选路、校验档位、把异常归一成终止块。
 */
export class LlmRouter {
  readonly #adapters = new Map<string, LlmProviderAdapter>()
  readonly #order: string[] = []
  readonly #presets = new Map<string, LlmProviderPreset>()
  readonly #listeners = new Set<() => void>()

  /** 注册预置服务目录；返回的 disposable 会移除本次登记的全部项。 */
  registerPresets(presets: readonly LlmProviderPreset[]): Disposable {
    const keys: string[] = []
    for (const preset of presets) {
      if (!preset.pluginId || !preset.id) {
        throw new Error('provider 预设必须有 pluginId 与 id')
      }
      const key = `${preset.pluginId}:${preset.id}`
      if (this.#presets.has(key)) throw new Error(`provider 预设重复: ${key}`)
      this.#presets.set(key, preset)
      keys.push(key)
    }
    return toDisposable(() => {
      for (const key of keys) this.#presets.delete(key)
    })
  }

  providerPresets(): LlmProviderPreset[] {
    return [...this.#presets.values()]
  }

  register(adapter: LlmProviderAdapter): Disposable {
    if (!adapter.id) throw new Error('provider 必须有 id')
    if (this.#adapters.has(adapter.id)) {
      throw new Error(`provider 重复注册: ${adapter.id}`)
    }
    this.#adapters.set(adapter.id, adapter)
    this.#order.push(adapter.id)
    this.#notify()
    return toDisposable(() => {
      if (this.#adapters.get(adapter.id) !== adapter) return
      this.#adapters.delete(adapter.id)
      const index = this.#order.indexOf(adapter.id)
      if (index >= 0) this.#order.splice(index, 1)
      this.#notify()
    })
  }

  get(id: string): LlmProviderAdapter | undefined {
    return this.#adapters.get(id)
  }

  adapters(): LlmProviderAdapter[] {
    return this.#order
      .map((id) => this.#adapters.get(id))
      .filter((adapter): adapter is LlmProviderAdapter => adapter !== undefined)
  }

  listModels(): LlmModelInfo[] {
    return this.adapters().flatMap((adapter) => [...adapter.listModels()])
  }

  resolve(options: SelectLlmOptions = {}): ResolvedLlmCall {
    const adapter = options.provider
      ? this.#adapters.get(options.provider)
      : this.adapters()[0]
    if (!adapter) {
      throw new LlmError({
        code: 'NO_PROVIDER',
        message: options.provider
          ? `未注册的 provider: ${options.provider}`
          : '没有任何 provider 插件注册到 llm 服务',
      })
    }
    const model = options.model && options.model !== ''
      ? options.model
      : adapter.defaultModel()
    return { adapter, model: adapter.resolveModel(model) }
  }

  async *stream(request: LlmRequest): AsyncIterable<LlmStreamChunk> {
    let call: ResolvedLlmCall
    try {
      call = this.resolve(request)
    } catch (error) {
      yield { type: 'finish', reason: 'error', failure: toFailure(error) }
      return
    }

    const reasoning = request.reasoning && request.reasoning !== ''
      ? request.reasoning
      : call.model.defaultReasoning
    const efforts = call.model.reasoningEfforts
    if (reasoning && efforts && !efforts.includes(reasoning)) {
      yield {
        type: 'finish',
        reason: 'error',
        failure: {
          code: 'UNSUPPORTED_REASONING_EFFORT',
          message: `模型 ${call.model.id} 不支持思考档位 "${reasoning}"，可用: ${efforts.join(', ')}`,
        },
      }
      return
    }

    const routed: LlmRequest = {
      ...request,
      provider: call.adapter.id,
      model: call.model.id,
      ...(reasoning === undefined ? {} : { reasoning }),
    }

    let finished = false
    try {
      for await (const chunk of call.adapter.stream(routed, call.model)) {
        if (chunk.type === 'finish') finished = true
        yield chunk
      }
    } catch (error) {
      if (finished) return
      yield {
        type: 'finish',
        reason: request.signal?.aborted ? 'aborted' : 'error',
        failure: toFailure(error),
      }
      return
    }

    if (!finished) {
      yield {
        type: 'finish',
        reason: request.signal?.aborted ? 'aborted' : 'stop',
        ...(request.signal?.aborted
          ? { failure: { code: 'ABORTED' as const, message: '请求已取消' } }
          : {}),
      }
    }
  }

  onChange(listener: () => void): Disposable {
    this.#listeners.add(listener)
    return toDisposable(() => {
      this.#listeners.delete(listener)
    })
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      } catch {
        // 单个监听器失败不影响注册结果。
      }
    }
  }
}

export function toFailure(error: unknown): LlmFailure {
  if (error instanceof LlmError) return error.toFailure()
  if (error instanceof Error) {
    const name = (error as { name?: string }).name
    if (name === 'AbortError') return { code: 'ABORTED', message: '请求已取消' }
    return { code: 'UNKNOWN', message: error.message }
  }
  return { code: 'UNKNOWN', message: String(error) }
}
