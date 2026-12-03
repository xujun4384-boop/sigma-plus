import { randomUUID } from 'node:crypto'
import type {
  Agent,
  AgentDelta,
  AgentRunOptions,
  AgentRunResult,
  LlmImagePart,
  Logger,
  SessionEvent,
} from '@sigma-plus/core'
import { CREATOR_SYSTEM_PROMPT } from '../../ui-chat/src/index.ts'
import type { RemoteHub } from './hub.ts'
import { TOPIC, type ActiveRunInfo } from './protocol.ts'

export type AgentRuntimeEvent =
  | { kind: 'event'; runId: string; sessionId?: string; origin: RunOrigin; event: SessionEvent }
  | { kind: 'delta'; runId: string; sessionId?: string; origin: RunOrigin; delta: AgentDelta }
  | { kind: 'stream'; runId: string; sessionId?: string; origin: RunOrigin; type: string; data: unknown }
  | { kind: 'state'; runId: string; sessionId?: string; origin: RunOrigin; active: boolean; phase: 'started' | 'finished' }

export interface WorkspaceService {
  root(): string
  extras(): string[]
  roots(): string[]
}

const RUN_ID: unique symbol = Symbol('sigma.remote.runId')
const RUN_ORIGIN: unique symbol = Symbol('sigma.remote.origin')
const RUN_CONTROLLER: unique symbol = Symbol('sigma.remote.controller')

type RunOrigin = 'desktop' | 'remote'

type DecoratedOptions = AgentRunOptions & {
  [RUN_ID]?: string
  [RUN_ORIGIN]?: RunOrigin
  [RUN_CONTROLLER]?: AbortController
}

interface ActiveRun {
  runId: string
  sessionId?: string
  origin: RunOrigin
  startedAt: string
  controller?: AbortController
  streamingText: string
  streamingReasoning: string
}

export interface RemoteRunInput {
  runId?: string
  sessionId?: string
  prompt: string
  provider?: string
  model?: string
  reasoning?: string
  /** Agent / Creator；由宿主决定是否映射为 Creator 的系统提示词。 */
  mode?: string
  /** 手机端随消息发送的图片；与桌面端走同一套 image parts。 */
  images?: readonly LlmImagePart[]
}

/** 同一会话已有运行在进行；上层据此返回 SESSION_BUSY，而不是当成模型失败。 */
export class SessionBusyError extends Error {
  constructor() {
    super('会话正在运行，请等待当前回合结束')
    this.name = 'SessionBusyError'
  }
}

export interface RemoteRunResult extends AgentRunResult {
  runId: string
}

/**
 * 在不改 loop 的前提下装饰 agent 服务：
 * - 把任意来源（桌面/手机）的 onEvent/onDelta/onStream 转发给远程客户端
 * - 统一分配 runId，并对同一会话做互斥
 * - 插件卸载时恢复原方法
 */
export class AgentBridge {
  readonly #hub: RemoteHub
  readonly #workspace: WorkspaceService
  readonly #logger: Logger
  readonly #locks = new Map<string, string>()
  readonly #active = new Map<string, ActiveRun>()
  #listener: ((event: AgentRuntimeEvent) => void) | undefined
  #lastEvent: AgentRuntimeEvent | undefined
  #agent: Agent | undefined
  #originalRun: Agent['run'] | undefined
  #wrapper: Agent['run'] | undefined

  constructor(hub: RemoteHub, workspace: WorkspaceService, logger: Logger) {
    this.#hub = hub
    this.#workspace = workspace
    this.#logger = logger
  }

  bind(agent: Agent): void {
    if (this.#agent === agent && this.#wrapper) return
    this.unbind()

    const original = agent.run
    const wrapper: Agent['run'] = (options) => this.#runDecorated(agent, original, options)
    try {
      agent.run = wrapper
    } catch (error) {
      this.#logger.warn('无法装饰 agent.run，远程流式将不可用', error)
      return
    }
    this.#agent = agent
    this.#originalRun = original
    this.#wrapper = wrapper
  }

  unbind(): void {
    const agent = this.#agent
    const wrapper = this.#wrapper
    const original = this.#originalRun
    if (agent && wrapper && original && agent.run === wrapper) {
      try {
        agent.run = original
      } catch (error) {
        this.#logger.warn('恢复 agent.run 失败', error)
      }
    }
    this.#agent = undefined
    this.#originalRun = undefined
    this.#wrapper = undefined
    this.#locks.clear()
    this.#active.clear()
  }

  async runRemote(input: RemoteRunInput): Promise<RemoteRunResult> {
    const agent = this.#agent
    if (!agent) throw new Error('agent 服务未就绪')
    if (this.#active.size > 0) throw new SessionBusyError()

    const runId = input.runId ?? randomUUID()
    if (this.#active.has(runId)) throw new Error(`runId 已在运行: ${runId}`)

    const controller = new AbortController()
    const options: DecoratedOptions = {
      prompt: input.prompt,
      signal: controller.signal,
      [RUN_ID]: runId,
      [RUN_ORIGIN]: 'remote',
      [RUN_CONTROLLER]: controller,
      ...(input.sessionId ? { sessionId: input.sessionId } : { cwd: this.#workspace.root() }),
      ...(input.provider ? { provider: input.provider } : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.reasoning ? { reasoning: input.reasoning } : {}),
      ...(input.mode === 'creator' ? { system: CREATOR_SYSTEM_PROMPT } : {}),
      ...(input.images?.length ? { images: [...input.images] } : {}),
    }

    try {
      const result = await agent.run(options)
      return { runId, ...result }
    } finally {
      this.#active.delete(runId)
      this.#releaseLocks(runId)
    }
  }

  cancel(runId: string): boolean {
    const active = this.#active.get(runId)
    if (!active?.controller) return false
    active.controller.abort()
    this.#active.delete(runId)
    this.#releaseLocks(runId)
    return true
  }

  /** 桌面宿主复用同一个事件源；插件未启用时桌面仍走原有 IPC。 */
  setListener(listener: ((event: AgentRuntimeEvent) => void) | undefined): () => void {
    this.#listener = listener
    if (listener && this.#lastEvent) listener(this.#lastEvent)
    return () => {
      if (this.#listener === listener) this.#listener = undefined
    }
  }

  #emit(event: AgentRuntimeEvent): void {
    this.#listener?.(event)
    if (event.kind === 'event' || event.kind === 'state') this.#lastEvent = event
    if (event.kind === 'state' && !event.sessionId) return
    if (event.kind === 'event') {
      this.#hub.publish(TOPIC.agentEvent, {
        runId: event.runId,
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        origin: event.origin,
        event: event.event,
      })
    } else if (event.kind === 'delta') {
      this.#hub.publish(TOPIC.agentDelta, {
        runId: event.runId,
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        origin: event.origin,
        delta: event.delta,
      })
    } else if (event.kind === 'stream') {
      this.#hub.publish(TOPIC.agentStream, {
        runId: event.runId,
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        origin: event.origin,
        type: event.type,
        data: event.data,
      })
    } else {
      const snapshot = [...this.#active.values()].map((run) => ({
        runId: run.runId,
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
        origin: run.origin,
        startedAt: run.startedAt,
        ...(run.streamingText ? { streamingText: run.streamingText } : {}),
        ...(run.streamingReasoning ? { streamingReasoning: run.streamingReasoning } : {}),
      }))
      this.#hub.publish('agent/state', {
        runId: event.runId,
        ...(event.sessionId ? { sessionId: event.sessionId } : {}),
        origin: event.origin,
        active: event.active,
        phase: event.phase,
        runs: snapshot,
      })
    }
  }

  #publishState(active: ActiveRun, phase: 'started' | 'finished'): void {
    this.#emit({
      kind: 'state',
      runId: active.runId,
      ...(active.sessionId ? { sessionId: active.sessionId } : {}),
      origin: active.origin,
      active: phase === 'started',
      phase,
    })
  }

  activeRuns(): ActiveRunInfo[] {
    return [...this.#active.values()].map((run) => ({
      runId: run.runId,
      ...(run.sessionId ? { sessionId: run.sessionId } : {}),
      origin: run.origin,
      startedAt: run.startedAt,
      ...(run.streamingText ? { streamingText: run.streamingText } : {}),
      ...(run.streamingReasoning ? { streamingReasoning: run.streamingReasoning } : {}),
    }))
  }

  async #runDecorated(
    agent: Agent,
    original: Agent['run'],
    options: AgentRunOptions,
  ): Promise<AgentRunResult> {
    const decorated = options as DecoratedOptions
    const runId = decorated[RUN_ID] ?? randomUUID()
    const origin = decorated[RUN_ORIGIN] ?? 'desktop'
    const requestedSession = typeof options.sessionId === 'string' && options.sessionId
      ? options.sessionId
      : undefined

    if (requestedSession) {
      const holder = this.#locks.get(requestedSession)
      if (holder && holder !== runId) {
        throw new SessionBusyError()
      }
      this.#locks.set(requestedSession, runId)
    }

    let sessionId = requestedSession
    const active: ActiveRun = {
      runId,
      ...(sessionId ? { sessionId } : {}),
      origin,
      startedAt: new Date().toISOString(),
      streamingText: '',
      streamingReasoning: '',
      // 手机退出不会结束 run；controller 只在用户显式取消时触发。
      // 没有 signal 的调用也要能取消；已有 signal 时组合两者，不覆盖宿主传入的取消源。
      controller: decorated[RUN_CONTROLLER] ?? new AbortController(),
    }
    this.#active.set(runId, active)
    this.#publishState(active, 'started')

    const onEvent = (event: SessionEvent): void => {
      options.onEvent?.(event)
      if (event.sessionId && !sessionId) {
        sessionId = event.sessionId
        active.sessionId = sessionId
        if (!this.#locks.has(sessionId)) this.#locks.set(sessionId, runId)
        this.#publishState(active, 'started')
      }
      if (event.type === 'message') {
        const message = (event.data as { message?: { role?: unknown; content?: unknown } } | undefined)?.message
        if (message?.role === 'assistant') {
          // 持久 assistant 消息已经替代流式正文，恢复时不能再次拼接重复内容。
          active.streamingText = ''
          active.streamingReasoning = ''
        }
      }
      this.#emit({
        kind: 'event',
        runId,
        // 第一个 session/meta 事件就把新会话 id 广播出去，观察者据此绑定。
        ...(event.sessionId || sessionId ? { sessionId: event.sessionId || sessionId } : {}),
        origin,
        event,
      })
    }

    const onDelta = (delta: AgentDelta): void => {
      options.onDelta?.(delta)
      if (delta.kind === 'text') active.streamingText += delta.text
      if (delta.kind === 'reasoning') active.streamingReasoning += delta.text
      this.#emit({
        kind: 'delta',
        runId,
        ...(sessionId ? { sessionId } : {}),
        origin,
        delta,
      })
    }

    const onStream = (type: string, data: unknown): void => {
      options.onStream?.(type, data)
      this.#emit({
        kind: 'stream',
        runId,
        ...(sessionId ? { sessionId } : {}),
        origin,
        type,
        data,
      })
    }

    try {
      const signal = active.controller?.signal ?? options.signal
      if (active.controller && options.signal && options.signal !== signal) {
        if (options.signal.aborted) active.controller.abort()
        else options.signal.addEventListener('abort', () => active.controller?.abort(), { once: true })
      }
      return await original.call(agent, {
        ...options,
        ...(signal ? { signal } : {}),
        onEvent,
        onDelta,
        onStream,
      })
    } finally {
      this.#active.delete(runId)
      this.#releaseLocks(runId)
      this.#publishState(active, 'finished')
    }
  }

  #releaseLocks(runId: string): void {
    for (const [sessionId, holder] of this.#locks) {
      if (holder === runId) this.#locks.delete(sessionId)
    }
  }
}
