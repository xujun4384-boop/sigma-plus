import {
  LlmError,
  LlmMessageAssembler,
  SESSION_EVENT,
  applyCompaction,
  contentText,
  contentToolCalls,
  errorMessage,
  orderToolBatches,
  estimateRequestTokens,
  replayMessages,
  validateToolArguments,
  type Agent,
  type AgentRunOptions,
  type AgentRunResult,
  type Context,
  type LlmImagePart,
  type LlmMessage,
  type LlmModelInfo,
  type LlmRouter,
  type LlmToolCall,
  type LlmToolSpec,
  type LlmUsage,
  type Logger,
  type LoopHooks,
  type RequestProjectionResult,
  type SessionEvent,
  type SessionHandle,
  type SessionStore,
  type ToolDefinition,
  type ToolImage,
  type ToolRegistry,
  type ToolResult,
} from '@sigma-plus/core'
import { exceedsImageLimit, imageSize, MAX_IMAGE_EDGE } from './image-size.ts'

export interface RetrySettings {
  /** 含首次在内的总尝试次数。 */
  maxAttempts: number
  baseDelayMs: number
  maxDelayMs: number
}

export interface AgentLoopSettings {
  maxIterations: number
  toolTimeoutMs: number
  provider: string
  model: string
  reasoning: string
  system?: string
  temperature?: number
  maxOutputTokens?: number
  hooks: LoopHooks
  retry: RetrySettings
  /** 收尾等待最多允许续跑几轮；0 表示不等待。 */
  settleRounds: number
}

interface ExecuteToolOptions {
  session: SessionHandle
  cwd: string
  turn: number
  tools: ToolRegistry
  call: LlmToolCall & { parseError?: string }
  signal?: AbortSignal
  delegated?: boolean
  depth?: number
  provider?: string
  model?: string
  reasoning?: string
  /** 本次运行允许使用的工具；不在集合里的调用直接拒绝。 */
  toolAllowed: (name: string) => boolean
  onEvent?: (event: SessionEvent) => void
  onStream?: (type: string, data: unknown) => void
}

class AbortedError extends Error {
  constructor() {
    super('任务已取消')
    this.name = 'AbortedError'
  }
}

class ToolTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`工具执行超时 (${timeoutMs}ms)`)
    this.name = 'ToolTimeoutError'
  }
}

/**
 * 最小可用的 agent loop：消息 → 模型（流式）→ 工具 → 回填，循环到没有工具调用为止。
 * 它不认识任何具体工具或 provider，只依赖 llm / tools / session 三个服务契约；
 * 每次请求前把事实交给 loop-hooks，裁剪与拒绝策略由钩子插件决定。
 */
export class AgentLoop implements Agent {
  readonly #ctx: Context
  readonly #settings: AgentLoopSettings

  constructor(ctx: Context, settings: AgentLoopSettings) {
    this.#ctx = ctx
    this.#settings = settings
  }

  async run(options: AgentRunOptions): Promise<AgentRunResult> {
    const llm = this.#ctx.require<LlmRouter>('llm')
    const tools = this.#ctx.require<ToolRegistry>('tools')
    const sessions = this.#ctx.require<SessionStore>('session')

    const provider = options.provider ?? this.#settings.provider
    const model = options.model ?? this.#settings.model
    const modelInfo = llm.resolve({
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
    })

    // 工具白名单/黑名单只影响本次运行，不改动全局注册表。
    const include = options.includeTools ? new Set(options.includeTools) : undefined
    const exclude = options.excludeTools ? new Set(options.excludeTools) : undefined
    const toolAllowed = (name: string): boolean => (
      (include === undefined || include.has(name)) && !(exclude?.has(name) === true)
    )
    const availableTools = (): LlmToolSpec[] => tools.toLlmTools().filter((tool) => toolAllowed(tool.name))

    // 恢复：同一个会话 id 续写，历史从日志回放，工作目录也沿用原会话。
    const resumed = options.sessionId ? await sessions.open(options.sessionId) : undefined
    const previous = resumed ? await resumed.read() : []
    const cwd = options.cwd ?? sessionCwd(previous) ?? process.cwd()

    const session = resumed ?? await sessions.create({
      cwd,
      model: modelInfo.model.id,
      provider: modelInfo.adapter.id,
      ...(options.newSessionId ? { id: options.newSessionId } : {}),
      ...(options.parentSessionId ? { parentSessionId: options.parentSessionId } : {}),
      ...(options.depth === undefined ? {} : { depth: options.depth }),
      ...(options.agentPreset ? { agentPreset: options.agentPreset } : {}),
    })

    const emit = async (type: string, data: unknown): Promise<void> => {
      const event = await session.append(type, data)
      options.onEvent?.(event)
    }

    const messages: LlmMessage[] = resumed ? replayMessages(previous) : []
    if (resumed) {
      // 中断可能留下「有工具调用、没有结果」的尾巴：补一条错误结果，否则下一次请求不合法。
      await this.#repairToolCalls(messages, emit)
    }

    // system 只在新建会话时注入；恢复时沿用日志里已有的那条。
    // 没有任何 system 内容时不额外造一条，工作目录随已有的 system 一起落盘。
    const composed = resumed
      ? undefined
      : composeSystem(options.system ?? this.#settings.system, this.#ctx.get('prompt')?.render())
    const system = composed ? withWorkspaceContext(composed, cwd) : undefined
    if (system) {
      const message: LlmMessage = { role: 'system', content: system }
      messages.push(message)
      await emit(SESSION_EVENT.message, { message })
    }

    const userImages = await this.#persistImages(session, options.images ?? [])
    const userMessage: LlmMessage = {
      role: 'user',
      content: options.prompt,
      ...(userImages.length > 0 ? { images: userImages } : {}),
    }
    messages.push(userMessage)
    await emit(SESSION_EVENT.message, { message: userMessage })

    const reasoning = options.reasoning ?? this.#settings.reasoning
    await emit(SESSION_EVENT.turnStart, {
      model: modelInfo.model.id,
      provider: modelInfo.adapter.id,
      ...(modelInfo.model.contextWindow ? { contextWindow: modelInfo.model.contextWindow } : {}),
      ...(reasoning ? { reasoning } : {}),
    })

    const maxIterations = options.maxIterations ?? this.#settings.maxIterations
    /** 收尾等待的剩余续跑次数：后台子任务未结束时注入结果再跑一轮。 */
    let settleRoundsLeft = this.#settings.settleRounds
    let lastText = ''
    let usage: LlmUsage | undefined
    /** 模型偶尔会吐出空工具名或半截 JSON；重试一次，避免把坏调用写进历史。 */
    let invalidToolCallRetries = 0

    for (let turn = 0; turn < maxIterations; turn += 1) {
      const failTurn = async (
        failure: { code: string; message: string },
      ): Promise<AgentRunResult> => {
        await emit(SESSION_EVENT.error, { ...failure })
        await emit(SESSION_EVENT.turnEnd, { reason: 'error', turn, ...(usage ? { usage } : {}) })
        return this.#result(session.id, lastText, messages, 'error', usage, failure)
      }

      if (options.signal?.aborted) {
        await emit(SESSION_EVENT.turnEnd, { reason: 'aborted', turn, ...(usage ? { usage } : {}) })
        return this.#result(session.id, lastText, messages, 'aborted', usage)
      }

      // 步前：钩子可以往会话里补消息，loop 负责落盘——历史只增不改。
      try {
        const injected = await this.#settings.hooks.applyBeforeStep({
          sessionId: session.id,
          cwd,
          turn,
          messages,
          logger: this.#ctx.logger,
        })
        for (const message of injected) {
          messages.push(message)
          await emit(SESSION_EVENT.message, { message })
        }
      } catch (error) {
        return failTurn({ code: 'UNKNOWN', message: errorMessage(error) })
      }

      // 压缩：插件在超预算时折叠历史；结果写进日志，回放能重建同样的列表。
      // 起点/终点事件让界面能把压缩显示成一次可展开的过程（与工具调用同一形态）：
      // compaction/start 在真正耗时之前落盘，compaction/end 一定成对出现。
      const compactionStartedAt = Date.now()
      await emit(SESSION_EVENT.compactionStart, {
        turn,
        estimatedTokens: estimateRequestTokens(messages, availableTools()),
        ...(modelInfo.model.contextWindow ? { contextWindow: modelInfo.model.contextWindow } : {}),
      })
      let compactionEnd: Record<string, unknown> = { turn, compacted: false }
      try {
        const compaction = await this.#settings.hooks.applyCompaction({
          sessionId: session.id,
          cwd,
          turn,
          messages,
          tools: availableTools(),
          model: modelInfo.model,
          provider: modelInfo.adapter.id,
          logger: this.#ctx.logger,
        })
        if (compaction) {
          const next = applyCompaction(messages, compaction.result)
          // 折叠掉的消息条数 = 折叠前的正文条数 − 保留的正文条数（摘要消息本身不算）。
          const beforeBody = messages.filter((m) => m.role !== 'system').length
          const dropped = Math.max(0, beforeBody - Math.max(0, Math.trunc(compaction.result.keepCount)))
          messages.splice(0, messages.length, ...next)
          await emit(SESSION_EVENT.compaction, {
            summary: compaction.result.summary,
            keepCount: compaction.result.keepCount,
            dropped,
            hook: compaction.hook,
          })
          compactionEnd = {
            turn,
            compacted: true,
            dropped,
            keepCount: compaction.result.keepCount,
            hook: compaction.hook,
          }
          this.#ctx.logger.debug(`上下文已压缩：折叠 ${dropped} 条消息（${compaction.hook}）`)
        }
      } catch (error) {
        await emit(SESSION_EVENT.compactionEnd, {
          turn,
          compacted: false,
          failed: true,
          durationMs: Date.now() - compactionStartedAt,
        })
        return failTurn({ code: 'UNKNOWN', message: errorMessage(error) })
      }
      await emit(SESSION_EVENT.compactionEnd, {
        ...compactionEnd,
        durationMs: Date.now() - compactionStartedAt,
        estimatedTokens: estimateRequestTokens(messages, availableTools()),
      })

      // 回合预算提示：让模型知道本轮还能调用几次模型，接近上限时主动收尾，
      // 而不是突然被 maxIterations 截断。带 source.kind 的消息只在模型侧可见。
      if (maxIterations > 0) {
        const remaining = Math.max(0, maxIterations - turn - 1)
        const reminder: LlmMessage = {
          role: 'user',
          content: `[回合预算] 本轮最多允许 ${maxIterations} 次模型调用；本次是第 ${turn + 1} 次，调用后还剩 ${remaining} 次。`
            + (remaining <= 2
              ? '\n次数即将用尽：请立刻停止调用工具，直接用已知信息给出收尾总结——已完成、未完成、建议的下一步，'
                + '并用 todo 工具保留下未完成的待办，下一轮继续时先读取它们。'
              : '\n剩余次数接近上限时，请主动收尾：总结已完成/未完成/下一步，把未完成项留在 todo 里供下一轮继续，不要突然中断。'),
          source: { kind: 'iteration-budget' },
        }
        messages.push(reminder)
        await emit(SESSION_EVENT.message, { message: reminder })
      }

      // 请求投影：loop 只把事实交出去，具体怎么裁剪由钩子决定。
      let request: RequestProjectionResult
      try {
        request = await this.#settings.hooks.applyRequestProjection({
          sessionId: session.id,
          provider: modelInfo.adapter.id,
          model: modelInfo.model,
          messages,
          tools: availableTools(),
          logger: this.#ctx.logger,
        })
      } catch (error) {
        return failTurn({ code: 'UNKNOWN', message: errorMessage(error) })
      }
      if (request.reject) {
        return failTurn({ code: request.reject.code, message: request.reject.message })
      }

      // 图片只在请求的副本里水合成 base64；会话里始终只留媒体引用。
      let requestMessages = await this.#prepareRequestMessages(session, request.messages, modelInfo.model)
      /** 含图片的请求被 400 拒绝后，本回合只降级一次，避免反复无效重试。 */
      let imagesDropped = false

      let assembler = new LlmMessageAssembler()
      let received = false
      let assembled!: ReturnType<LlmMessageAssembler['result']>

      for (let attempt = 1; ; attempt += 1) {
        try {
          for await (const chunk of llm.stream({
            ...(provider ? { provider } : {}),
            model: modelInfo.model.id,
            messages: requestMessages,
            tools: request.tools,
            ...(reasoning ? { reasoning } : {}),
            ...(this.#settings.temperature === undefined
              ? {}
              : { temperature: this.#settings.temperature }),
            ...(this.#settings.maxOutputTokens === undefined
              ? {}
              : { maxOutputTokens: this.#settings.maxOutputTokens }),
            ...(options.signal ? { signal: options.signal } : {}),
          })) {
            // finish 块不算「已经产出内容」：路由会把适配器异常归一成 finish。
            if (chunk.type !== 'finish') received = true
            assembler.push(chunk)
            if (chunk.type === 'text' && chunk.text) {
              options.onDelta?.({ kind: 'text', text: chunk.text })
            } else if (chunk.type === 'reasoning' && chunk.text) {
              options.onDelta?.({ kind: 'reasoning', text: chunk.text })
            }
          }
        } catch (error) {
          if (options.signal?.aborted) {
            await emit(SESSION_EVENT.turnEnd, { reason: 'aborted', turn, ...(usage ? { usage } : {}) })
            return this.#result(session.id, lastText, messages, 'aborted', usage)
          }

          const code = error instanceof LlmError ? error.code : 'UNKNOWN'
          // 很多服务用 400（INVALID_REQUEST）表示图片超限或格式不可用；去掉图片重试一次。
          if (code === 'INVALID_REQUEST' && !imagesDropped && hasRequestImages(requestMessages)) {
            this.#ctx.logger.warn('模型拒绝了含图片的请求（INVALID_REQUEST），去掉图片后重试一次')
            imagesDropped = true
            requestMessages = dropRequestImages(requestMessages)
            assembler = new LlmMessageAssembler()
            received = false
            continue
          }
          if (this.#shouldRetry(code, attempt, received)) {
            await this.#backoff(emit, attempt, code)
            assembler = new LlmMessageAssembler()
            received = false
            continue
          }

          const failure = { code: 'UNKNOWN' as const, message: errorMessage(error) }
          await emit(SESSION_EVENT.error, { ...failure })
          await emit(SESSION_EVENT.turnEnd, { reason: 'error', turn, ...(usage ? { usage } : {}) })
          throw error
        }

        const result = assembler.result()
        if (result.failure && result.failure.code === 'INVALID_REQUEST'
          && !imagesDropped && hasRequestImages(requestMessages)) {
          this.#ctx.logger.warn('模型拒绝了含图片的请求（INVALID_REQUEST），去掉图片后重试一次')
          imagesDropped = true
          requestMessages = dropRequestImages(requestMessages)
          assembler = new LlmMessageAssembler()
          received = false
          continue
        }
        // 路由把适配器异常归一成 finish，这里按同一套策略重试一次。
        if (result.failure && result.failure.code !== 'ABORTED' && this.#shouldRetry(result.failure.code, attempt, received)) {
          await this.#backoff(emit, attempt, result.failure.code)
          assembler = new LlmMessageAssembler()
          received = false
          continue
        }

        assembled = result
        break
      }
      if (assembled.usage) usage = { ...usage, ...assembled.usage }

      if (assembled.failure && assembled.failure.code !== 'ABORTED') {
        await emit(SESSION_EVENT.error, { ...assembled.failure })
        await emit(SESSION_EVENT.turnEnd, { reason: 'error', turn, ...(usage ? { usage } : {}) })
        return this.#result(
          session.id,
          lastText,
          messages,
          'error',
          usage,
          assembled.failure,
        )
      }
      if (assembled.finishReason === 'aborted' || options.signal?.aborted) {
        await emit(SESSION_EVENT.turnEnd, { reason: 'aborted', turn, ...(usage ? { usage } : {}) })
        return this.#result(session.id, lastText, messages, 'aborted', usage)
      }

      lastText = contentText(assembled.content)
      const toolCalls = contentToolCalls(assembled.content)
      const brokenCall = toolCalls.find((call) => call.name.trim() === '' || call.parseError !== undefined)
      if (brokenCall) {
        const reason = brokenCall.name.trim() === ''
          ? '空工具名'
          : (brokenCall.parseError ?? '参数不完整')
        if (invalidToolCallRetries === 0) {
          invalidToolCallRetries += 1
          this.#ctx.logger.warn(`模型返回了不完整的工具调用（${reason}），重试本轮请求`)
          continue
        }
        const failure = {
          code: 'INVALID_REQUEST' as const,
          message: `模型连续返回不完整的工具调用（${reason}），本轮已终止。`
            + '请重试；如果反复出现，请检查模型输出上限或换一个模型。',
        }
        await emit(SESSION_EVENT.error, { ...failure })
        await emit(SESSION_EVENT.turnEnd, { reason: 'error', turn, ...(usage ? { usage } : {}) })
        return this.#result(session.id, lastText, messages, 'error', usage, failure)
      }
      if (assembled.content.length > 0) {
        const assistantMessage: LlmMessage = { role: 'assistant', content: assembled.content }
        messages.push(assistantMessage)
        await emit(SESSION_EVENT.message, { message: assistantMessage })
      }

      if (toolCalls.length === 0) {
        // 收尾前给插件一次机会：后台子任务还在跑时等待它们，并把结果注入下一轮。
        const settled = await this.#settleBeforeFinish({
          sessionId: session.id,
          cwd,
          turn,
          messages,
          logger: this.#ctx.logger,
          settleRoundsLeft,
          emit,
        })
        if (settled) {
          settleRoundsLeft -= 1
          continue
        }
        await emit(SESSION_EVENT.turnEnd, {
          reason: 'complete',
          turn,
          ...(assembled.usage ? { usage: assembled.usage } : {}),
        })
        return this.#result(session.id, lastText, messages, 'complete', usage)
      }

      const results = await Promise.all(
        toolCalls.map((call) => this.#executeTool({
          session,
          cwd,
          turn,
          tools,
          call,
          toolAllowed,
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.delegated ? { delegated: true } : {}),
          ...(options.depth === undefined ? {} : { depth: options.depth }),
          provider: modelInfo.adapter.id,
          model: modelInfo.model.id,
          ...(reasoning ? { reasoning } : {}),
          ...(options.onEvent ? { onEvent: options.onEvent } : {}),
          ...(options.onStream ? { onStream: options.onStream } : {}),
        })),
      )

      const imageMessages: LlmMessage[] = []
      for (let index = 0; index < toolCalls.length; index += 1) {
        const call = toolCalls[index]
        const result = results[index]
        if (!call || !result) continue
        const toolMessage: LlmMessage = {
          role: 'tool',
          toolCallId: call.id,
          name: call.name,
          content: result.content,
          ...(result.ok ? {} : { isError: true }),
        }
        messages.push(toolMessage)
        await emit(SESSION_EVENT.message, { message: toolMessage })

        // 工具产出的图片单独成一条用户消息：OpenAI 的 tool 消息不能带图，
        // 统一走 user 图片块，两家协议都能吃。但图片消息必须排在本批所有
        // tool 结果之后，否则夹在批次中间会让严格的服务端认为后续调用没有响应。
        const toolImages = await this.#persistImages(session, result.images ?? [])
        if (toolImages.length > 0) {
          imageMessages.push({
            role: 'user',
            content: `[工具 ${call.name} 返回的 ${toolImages.length} 张图片]`,
            images: toolImages,
            source: { kind: 'tool-images' },
          })
        }
      }
      for (const imageMessage of imageMessages) {
        messages.push(imageMessage)
        await emit(SESSION_EVENT.message, { message: imageMessage })
      }

      // 工具后：钩子能看到本批结果，并可以补充消息（同样由 loop 落盘）。
      try {
        const injected = await this.#settings.hooks.applyAfterTools({
          sessionId: session.id,
          cwd,
          turn,
          outcomes: toolCalls.flatMap((call, index) => {
            const result = results[index]
            if (!result) return []
            return [{
              callId: call.id,
              name: call.name,
              arguments: call.arguments ?? {},
              ok: result.ok,
              content: result.content,
              ...(result.data === undefined ? {} : { data: result.data }),
            }]
          }),
          logger: this.#ctx.logger,
        })
        for (const message of injected) {
          messages.push(message)
          await emit(SESSION_EVENT.message, { message })
        }
      } catch (error) {
        return failTurn({ code: 'UNKNOWN', message: errorMessage(error) })
      }
    }

    // 轮次用尽也要先把后台子任务等完，避免父级结束时子任务还在跑。
    if (settleRoundsLeft > 0) {
      await this.#settleBeforeFinish({
        sessionId: session.id,
        cwd,
        turn: maxIterations,
        messages,
        logger: this.#ctx.logger,
        settleRoundsLeft,
        emit,
      })
    }
    await emit(SESSION_EVENT.turnEnd, { reason: 'max-iterations', turn: maxIterations, ...(usage ? { usage } : {}) })
    return this.#result(session.id, lastText, messages, 'max-iterations', usage)
  }

  /**
   * 收尾等待：把挂起的后台工作交给钩子，由它决定等待还是取消。
   * 钩子返回消息时落盘并继续下一轮；返回空表示可以结束。
   */
  async #settleBeforeFinish(input: {
    sessionId: string
    cwd: string
    turn: number
    messages: LlmMessage[]
    logger: Logger
    settleRoundsLeft: number
    emit: (type: string, data: unknown) => Promise<void>
  }): Promise<boolean> {
    if (!this.#settings.hooks.applyBeforeFinish || input.settleRoundsLeft <= 0) return false
    let injected: LlmMessage[]
    try {
      injected = await this.#settings.hooks.applyBeforeFinish({
        sessionId: input.sessionId,
        cwd: input.cwd,
        turn: input.turn,
        messages: input.messages,
        logger: input.logger,
      })
    } catch (error) {
      this.#ctx.logger.warn('收尾前钩子执行失败，按正常结束处理', error)
      return false
    }
    if (injected.length === 0) return false
    for (const message of injected) {
      input.messages.push(message)
      await input.emit(SESSION_EVENT.message, { message })
    }
    return true
  }

  /** 把图片写进会话媒体目录；日志与内存消息都只留引用。 */
  async #persistImages(
    session: SessionHandle,
    images: readonly (LlmImagePart | ToolImage)[],
  ): Promise<LlmImagePart[]> {
    const parts: LlmImagePart[] = []
    for (const image of images) {
      const name = image.name
      if (image.data) {
        try {
          const ref = await session.saveMedia(Buffer.from(image.data, 'base64'), image.mediaType)
          parts.push({ mediaType: image.mediaType, ref, ...(name ? { name } : {}) })
        } catch (error) {
          this.#ctx.logger.warn('图片写入会话媒体失败，已跳过', error)
        }
        continue
      }
      if ('ref' in image && image.ref) {
        parts.push({ mediaType: image.mediaType, ref: image.ref, ...(name ? { name } : {}) })
      }
    }
    return parts
  }

  /**
   * 请求前把媒体引用水合成 base64；模型不支持图片时降级成文字提示，
   * 不让整个请求因为个别模型没有视觉能力而失败。
   */
  async #prepareRequestMessages(
    session: SessionHandle,
    messages: readonly LlmMessage[],
    model: LlmModelInfo,
  ): Promise<LlmMessage[]> {
    const supportsImages = model.inputModalities === undefined || model.inputModalities.includes('image')
    const incomingImages = messages.reduce((count, message) => (
      message.role === 'user' && message.images?.length ? count + message.images.length : count
    ), 0)
    let missingImages = 0
    let oversizedImages = 0
    const prepared: LlmMessage[] = []
    for (const message of messages) {
      if (message.role !== 'user' || !message.images?.length) {
        prepared.push(message)
        continue
      }
      if (!supportsImages) {
        prepared.push({
          role: 'user',
          content: `${message.content}\n[已附加 ${message.images.length} 张图片，但当前模型不支持图片输入]`.trim(),
          ...(message.source ? { source: message.source } : {}),
        })
        continue
      }
      const images: LlmImagePart[] = []
      let missing = 0
      let oversized = 0
      for (const image of message.images) {
        let part: LlmImagePart
        if (image.data) {
          part = image
        } else {
          const bytes = image.ref ? await session.loadMedia(image.ref) : undefined
          if (!bytes) {
            missing += 1
            continue
          }
          part = { ...image, data: Buffer.from(bytes).toString('base64') }
        }
        // 超限图片会让服务端整轮 400；历史里图片每轮都要重发，必须在这里挡掉。
        if (part.data && exceedsImageLimit(imageSize(Buffer.from(part.data, 'base64')))) {
          oversized += 1
          continue
        }
        images.push(part)
      }
      const notes: string[] = []
      if (missing > 0) notes.push(`${missing} 张图片已丢失，无法再发给模型`)
      if (oversized > 0) {
        notes.push(`${oversized} 张图片的宽或高超过 ${MAX_IMAGE_EDGE}px 上限，已省略；需要细节可重新截图/压缩后再发`)
      }
      missingImages += missing
      oversizedImages += oversized
      prepared.push({
        ...message,
        ...(notes.length > 0 ? { content: `${message.content}\n[${notes.join('；')}]`.trim() } : {}),
        images,
      })
    }
    if (incomingImages > 0) {
      const sentImages = prepared.reduce((count, message) => (
        message.role === 'user' && message.images?.length ? count + message.images.length : count
      ), 0)
      this.#ctx.logger.info(`[图片诊断] ${model.provider}/${model.id} inputModalities=${JSON.stringify(model.inputModalities)} supportsImages=${supportsImages} 收到=${incomingImages} 实际发送=${sentImages} 丢失=${missingImages} 超限=${oversizedImages}`)
    }
    // 工具批次必须连续：工具返回的图片消息可能夹在多个 tool 结果之间，
    // 严格的服务端会因此判定后续 tool_call_id 无响应。发送前统一整理顺序。
    return orderToolBatches(prepared)
  }

  async #executeTool(options: ExecuteToolOptions): Promise<ToolResult> {
    const { session, cwd, tools, call } = options
    const emit = async (type: string, data: unknown): Promise<void> => {
      const event = await session.append(type, data)
      options.onEvent?.(event)
    }

    await emit(SESSION_EVENT.toolStart, {
      callId: call.id,
      name: call.name,
      arguments: call.arguments ?? {},
    })

    if (call.parseError) {
      return this.#failTool(emit, call, `${call.parseError}（${call.name}）`)
    }

    if (!options.toolAllowed(call.name)) {
      return this.#failTool(emit, call, `工具不在本次运行的白名单里: ${call.name}`)
    }

    const definition = tools.get(call.name)
    if (!definition) {
      return this.#failTool(emit, call, `未知工具: ${call.name}`)
    }

    const argumentErrors = validateToolArguments(definition, call.arguments ?? {})
    if (argumentErrors.length > 0) {
      return this.#failTool(emit, call, `参数不合法 -> ${argumentErrors.join('; ')}`)
    }

    // 工具前：插件可以拒绝这次调用（护栏类需求挂在这里，而不是写进 loop）。
    try {
      const denial = await this.#settings.hooks.checkToolCall({
        sessionId: session.id,
        cwd,
        turn: options.turn,
        callId: call.id,
        name: call.name,
        arguments: call.arguments ?? {},
        logger: this.#ctx.logger,
      })
      if (denial) {
        return this.#failTool(emit, call, `已拒绝执行（${denial.hook}）: ${denial.reason}`)
      }
    } catch (error) {
      return this.#failTool(emit, call, `工具前置检查失败: ${errorMessage(error)}`)
    }

    const toolContext = {
      sessionId: session.id,
      cwd,
      signal: options.signal ?? new AbortController().signal,
      logger: this.#ctx.logger.child(`tool:${call.name}`),
      callId: call.id,
      ...(options.delegated ? { delegated: true } : {}),
      ...(options.depth === undefined ? {} : { depth: options.depth }),
      ...(options.provider ? { provider: options.provider } : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.reasoning ? { reasoning: options.reasoning } : {}),
      ...(options.onStream ? { stream: options.onStream } : {}),
      progress: (message: string, data?: unknown): void => {
        void emit(SESSION_EVENT.toolProgress, {
          callId: call.id,
          name: call.name,
          message,
          ...(data === undefined ? {} : { data }),
        })
      },
      emit: (type: string, data?: unknown): Promise<SessionEvent> => (
        session.append(type, data)
      ),
    }

    const execute = (definition as unknown as ToolDefinition<Record<string, unknown>>).execute
    let result: ToolResult
    try {
      result = await this.#guard(
        Promise.resolve(execute(call.arguments ?? {}, toolContext)),
        options.signal,
        this.#settings.toolTimeoutMs,
      )
    } catch (error) {
      if (error instanceof AbortedError) {
        return this.#failTool(emit, call, '用户已取消任务')
      }
      result = {
        ok: false,
        content: error instanceof ToolTimeoutError
          ? error.message
          : `工具执行失败: ${errorMessage(error)}`,
      }
    }

    await emit(SESSION_EVENT.toolResult, {
      callId: call.id,
      name: call.name,
      ok: result.ok,
      content: result.content,
      ...(result.data === undefined ? {} : { data: result.data }),
    })
    return result
  }

  async #failTool(
    emit: (type: string, data: unknown) => Promise<void>,
    call: LlmToolCall,
    content: string,
  ): Promise<ToolResult> {
    const result: ToolResult = { ok: false, content }
    await emit(SESSION_EVENT.toolResult, {
      callId: call.id,
      name: call.name,
      ok: false,
      content,
    })
    return result
  }

  #guard<T>(promise: Promise<T>, signal: AbortSignal | undefined, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      function settle(fn: () => void): void {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        fn()
      }

      function onAbort(): void {
        settle(() => reject(new AbortedError()))
      }

      // timeoutMs <= 0 表示不设超时，只保留取消信号。
      if (timeoutMs > 0) {
        timer = setTimeout(() => settle(() => reject(new ToolTimeoutError(timeoutMs))), timeoutMs)
      }
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      promise.then(
        (value) => settle(() => resolve(value)),
        (error) => settle(() => reject(error)),
      )
    })
  }

  /**
   * 恢复会话时修复尾部：有工具调用但没有结果的，补一条「结果未知」的错误结果。
   * 不补的话，下一次请求会带着悬空的 tool_call 发出去，多数 provider 会直接拒绝。
   */
  async #repairToolCalls(
    messages: LlmMessage[],
    emit: (type: string, data: unknown) => Promise<void>,
  ): Promise<void> {
    const pending = new Map<string, string>()
    for (const message of messages) {
      if (message.role === 'assistant') {
        for (const block of message.content) {
          if (block.type === 'toolCall') pending.set(block.id, block.name)
        }
      } else if (message.role === 'tool') {
        pending.delete(message.toolCallId)
      }
    }

    for (const [toolCallId, name] of pending) {
      const message: LlmMessage = {
        role: 'tool',
        toolCallId,
        name,
        content: '这次工具调用没有留下结果：会话在它完成前中断了。结果未知，'
          + '请先确认它的副作用是否已经发生，再决定是否重试。',
        isError: true,
      }
      messages.push(message)
      await emit(SESSION_EVENT.message, { message })
    }
  }

  /** 只在「还没收到任何内容」时重试：半途重试会让模型和 UI 看到重复内容。 */
  #shouldRetry(code: string, attempt: number, received: boolean): boolean {
    return !received && attempt < this.#settings.retry.maxAttempts && RETRYABLE.has(code)
  }

  async #backoff(
    emit: (type: string, data: unknown) => Promise<void>,
    attempt: number,
    code: string,
  ): Promise<void> {
    const delayMs = backoffDelay(this.#settings.retry, attempt)
    await emit(SESSION_EVENT.retry, { attempt, code, delayMs })
    this.#ctx.logger.debug(`LLM 请求失败（${code}），${delayMs}ms 后重试`)
    await wait(delayMs)
  }

  #result(
    sessionId: string,
    text: string,
    messages: LlmMessage[],
    stopReason: AgentRunResult['stopReason'],
    usage?: LlmUsage,
    failure?: { code: string; message: string },
  ): AgentRunResult {
    return {
      sessionId,
      text,
      messages,
      stopReason,
      ...(usage === undefined ? {} : { usage }),
      ...(failure === undefined ? {} : { failure }),
    }
  }
}

/** 基线 system 与插件分段按顺序拼接；两段都为空时不产生 system 消息。 */
function composeSystem(base: string | undefined, sections: string | undefined): string {
  return [base?.trim(), sections?.trim()]
    .filter((part): part is string => Boolean(part))
    .join('\n\n')
}

/** 模型需要知道自己在哪个项目里工作；工作目录随 system 一起落盘。 */
function withWorkspaceContext(base: string | undefined, cwd: string): string {
  return [base?.trim(), `[当前工作目录: ${cwd}]`]
    .filter((part): part is string => Boolean(part))
    .join('\n\n')
}

/** 请求视图里是否还带图片（只影响本次发送，不动会话历史）。 */
function hasRequestImages(messages: readonly LlmMessage[]): boolean {
  return messages.some((message) => message.role === 'user' && (message.images?.length ?? 0) > 0)
}

/**
 * 去掉请求副本里的图片并补一条说明。
 * 用于服务端以 400 拒绝含图片请求时的降级重试，避免整轮对话被一张图卡死。
 */
function dropRequestImages(messages: readonly LlmMessage[]): LlmMessage[] {
  return messages.map((message) => {
    if (message.role !== 'user' || !message.images?.length) return message
    return {
      role: 'user',
      content: `${message.content}\n[${message.images.length} 张图片已省略：模型拒绝了含图片的请求]`.trim(),
      ...(message.source ? { source: message.source } : {}),
    }
  })
}

/** 只重试「换一次可能就好」的失败：限流、服务端、网络。 */
const RETRYABLE = new Set(['RATE_LIMIT', 'SERVER', 'NETWORK'])

/** 从会话头事件里取回工作目录，用于恢复时沿用。 */
function sessionCwd(events: readonly SessionEvent[]): string | undefined {
  const meta = events.find((event) => event.type === SESSION_EVENT.meta)
  const data = meta?.data as { cwd?: unknown } | undefined
  return typeof data?.cwd === 'string' ? data.cwd : undefined
}

/** 指数退避 + 10% 抖动，避免多个请求同一时刻打回上游。 */
function backoffDelay(settings: RetrySettings, attempt: number): number {
  const base = Math.min(settings.baseDelayMs * 2 ** (attempt - 1), settings.maxDelayMs)
  return Math.round(base * (0.9 + Math.random() * 0.2))
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}
