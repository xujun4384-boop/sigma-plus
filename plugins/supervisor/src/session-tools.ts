import { basename } from 'node:path'
import type {
  Agent,
  AgentRunResult,
  ApprovalBroker,
  ApprovalRequest,
  Context,
  PluginRpcRegistry,
  SessionEvent,
  SessionStore,
  ToolRegistry,
  UserQuestionAnswerItem,
  UserQuestionBroker,
  UserQuestionRequest,
} from '@sigma-plus/core'
import { SESSION_EVENT, errorMessage, failure, success } from '@sigma-plus/core'
import {
  SUPERVISOR_MESSAGE_PREFIX,
  type PendingSessionConfirmation,
  type PendingSessionQuestion,
} from './domain.ts'

/**
 * 管家的跨工作区普通会话控制工具。
 *
 * 微信对话会话（supervisor-chat）开放全部会话控制工具；定时自主唤醒仅开放续跑、待处理登记与停止
 * （send / pending / stop），因为代答提问/代点审批必须先经用户在微信中明确确认，只在对话侧结算。
 * 每日定时巡检仍保持只读（只额外开放只读的会话状态查询），不开放任何会话控制。
 * 发送消息等价于用户自己在目标会话里发一条消息。
 */

export const SUPERVISOR_SESSION_SEND_TOOL = 'supervisor_session_send'
export const SUPERVISOR_SESSION_PENDING_TOOL = 'supervisor_session_pending'
export const SUPERVISOR_SESSION_ANSWER_TOOL = 'supervisor_session_answer_question'
export const SUPERVISOR_SESSION_APPROVAL_TOOL = 'supervisor_session_approval'
export const SUPERVISOR_SESSION_STOP_TOOL = 'supervisor_session_stop'
export const SUPERVISOR_SESSION_STATUS_TOOL = 'supervisor_session_status'

export const SUPERVISOR_SESSION_TOOLS = [
  SUPERVISOR_SESSION_SEND_TOOL,
  SUPERVISOR_SESSION_PENDING_TOOL,
  SUPERVISOR_SESSION_ANSWER_TOOL,
  SUPERVISOR_SESSION_APPROVAL_TOOL,
  SUPERVISOR_SESSION_STOP_TOOL,
  SUPERVISOR_SESSION_STATUS_TOOL,
] as const

/** 自主唤醒开放的会话控制子集：可续跑、登记待处理项与停止，不能代替用户回答/审批。 */
export const SUPERVISOR_WAKEUP_SESSION_TOOLS = [
  SUPERVISOR_SESSION_SEND_TOOL,
  SUPERVISOR_SESSION_PENDING_TOOL,
  SUPERVISOR_SESSION_STOP_TOOL,
] as const

export interface SessionToolHost {
  isAllowedWorkspace(workspace: string): boolean
  rememberWorkspace(workspace: string): void
  isSelfWorkspace(workspace: string): boolean
  isReservedSession(sessionId: string): boolean
  listSessionConfirmations(): PendingSessionConfirmation[]
  getSessionConfirmation(kind: 'question' | 'approval', sessionId: string, requestId: string): PendingSessionConfirmation | undefined
  addSessionConfirmation(entry: PendingSessionConfirmation): Promise<void>
  removeSessionConfirmation(confirmationId: string): Promise<void>
}

interface ManagedAppsService {
  appIdForSession?(sessionId: string): string | undefined
  builderSessionId?(sessionId: string): string | undefined
}

interface TargetSessionInfo {
  sessionId: string
  workspace: string
  title?: string
  meta: Record<string, unknown>
  events: SessionEvent[]
}

interface RunRoute {
  provider: string
  model: string
  reasoning?: string
}

interface LlmSelectionServiceLike {
  get(): { provider: string; model: string; reasoning?: string } | null
}

/** 普通会话跟随全局模型选择；电脑端没有全局选择时再退回会话自己的路由。 */
function globalRoute(ctx: Context): RunRoute | undefined {
  const selection = ctx.get<LlmSelectionServiceLike>('llm-selection')?.get()
  if (!selection?.provider || !selection.model) return undefined
  return {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoning ? { reasoning: selection.reasoning } : {}),
  }
}

type RunOutcome =
  | { kind: 'result'; result: AgentRunResult }
  | { kind: 'error'; name: string; message: string }

interface TrackedRun {
  sessionId: string
  startedAt: string
  controller: AbortController
  promise: Promise<RunOutcome>
  settled: boolean
  outcome?: RunOutcome
}

interface ActiveRunInfoLike {
  runId: string
  sessionId?: string
  origin?: string
  startedAt?: string
  streamingText?: string
  streamingReasoning?: string
}

interface ActiveRunsSnapshot {
  available: boolean
  runs: ActiveRunInfoLike[]
  error?: string
}

type WaitResult =
  | { status: 'completed'; reply: string; stopReason: string }
  | { status: 'error'; error: string; code?: string }
  | { status: 'busy'; error: string }
  | { status: 'awaiting-question'; entries: PendingSessionConfirmation[] }
  | { status: 'awaiting-approval'; entries: PendingSessionConfirmation[] }
  | { status: 'timeout' }

const SESSION_SEND_DEFAULT_TIMEOUT_MS = 100_000
const SESSION_SEND_MAX_TIMEOUT_MS = 110_000
const MAX_REPLY_CHARS = 4000

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function clampTimeout(value: unknown): number {
  const requested = typeof value === 'number' && Number.isFinite(value)
    ? Math.trunc(value)
    : SESSION_SEND_DEFAULT_TIMEOUT_MS
  return Math.max(1_000, Math.min(SESSION_SEND_MAX_TIMEOUT_MS, requested))
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((block): block is { type: 'text'; text: string } => (
      block !== null && typeof block === 'object'
      && (block as { type?: unknown }).type === 'text'
      && typeof (block as { text?: unknown }).text === 'string'
    ))
    .map((block) => block.text)
    .join('\n')
}

function validSessionId(value: string): boolean {
  return value !== '' && basename(value) === value && !value.includes('/') && !value.includes('\\')
}

function sessionInProgress(events: readonly SessionEvent[]): boolean {
  let startSeq = -1
  let endSeq = -1
  for (const event of events) {
    if (event.type === SESSION_EVENT.turnStart) startSeq = event.seq
    else if (event.type === SESSION_EVENT.turnEnd) endSeq = event.seq
  }
  return startSeq > endSeq
}

function resolveRoute(events: readonly SessionEvent[], meta: Record<string, unknown>): RunRoute {
  let provider = ''
  let model = ''
  let reasoning: string | undefined
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event || event.type !== SESSION_EVENT.turnStart) continue
    const data = event.data as { provider?: unknown; model?: unknown; reasoning?: unknown } | undefined
    if (typeof data?.provider === 'string' && data.provider) provider = data.provider
    if (typeof data?.model === 'string' && data.model) model = data.model
    if (typeof data?.reasoning === 'string' && data.reasoning) reasoning = data.reasoning
    break
  }
  if (!provider && typeof meta.provider === 'string') provider = meta.provider
  if (!model && typeof meta.model === 'string') model = meta.model
  if (!provider || !model) {
    throw new Error('无法确定目标会话的模型路由（缺少 provider/model），已停止发送以免误用其他模型')
  }
  return { provider, model, ...(reasoning ? { reasoning } : {}) }
}

function sessionTitle(meta: Record<string, unknown>, events: readonly SessionEvent[]): string | undefined {
  if (typeof meta.title === 'string' && meta.title.trim()) return clip(meta.title, 80)
  for (const event of events) {
    if (event.type !== SESSION_EVENT.message) continue
    const message = (event.data as { message?: { role?: unknown; content?: unknown } } | undefined)?.message
    if (message?.role !== 'user') continue
    const text = contentText(message.content).trim()
    if (text) return clip(text, 80)
  }
  return undefined
}

function questionSnapshots(request: UserQuestionRequest): PendingSessionQuestion[] {
  return request.questions.map((question) => ({
    id: question.id,
    question: clip(question.question, 1000),
    ...(question.header ? { header: clip(question.header, 200) } : {}),
    ...(question.detail ? { detail: clip(question.detail, 2000) } : {}),
    ...(question.options?.length
      ? {
        options: question.options.map((option) => ({
          label: option.label,
          ...(option.description ? { description: clip(option.description, 500) } : {}),
        })),
      }
      : {}),
    ...(question.multiSelect === undefined ? {} : { multiSelect: question.multiSelect }),
    ...(question.required === undefined ? {} : { required: question.required }),
    ...(question.intent === undefined ? {} : { intent: question.intent }),
  }))
}

function approvalSnapshot(request: ApprovalRequest): { title?: string; detail?: string; reason?: string } {
  return {
    ...(request.title ? { title: clip(request.title, 500) } : {}),
    ...(request.detail ? { detail: clip(request.detail, 2000) } : {}),
    ...(request.reason ? { reason: clip(request.reason, 1000) } : {}),
  }
}

function normalizeAnswers(raw: unknown): UserQuestionAnswerItem[] {
  if (!Array.isArray(raw)) throw new Error('answers 必须是数组，每项包含 id 与 selected/custom')
  return raw.map((item, index) => {
    if (!item || typeof item !== 'object') throw new Error(`answers[${index}] 格式不合法`)
    const row = item as { id?: unknown; selected?: unknown; custom?: unknown }
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (!id) throw new Error(`answers[${index}] 缺少问题 id`)
    const selected = Array.isArray(row.selected)
      ? row.selected.filter((value): value is string => typeof value === 'string')
      : []
    const custom = typeof row.custom === 'string' && row.custom.trim() ? row.custom.trim() : undefined
    return { id, selected, ...(custom ? { custom } : {}) }
  })
}

function pendingStatus(entry: PendingSessionConfirmation): 'awaiting-question' | 'awaiting-approval' {
  return entry.kind === 'question' ? 'awaiting-question' : 'awaiting-approval'
}

export function registerSupervisorSessionTools(ctx: Context, tools: ToolRegistry, host: SessionToolHost): void {
  const sessions = ctx.require<SessionStore>('session')
  const tracked = new Map<string, TrackedRun>()

  function rpcService(): PluginRpcRegistry {
    const service = ctx.get<PluginRpcRegistry>('rpc')
    if (!service) throw new Error('RPC 服务未就绪，无法调用会话运行状态/停止接口')
    return service
  }

  function normalizeActiveRuns(raw: unknown): ActiveRunInfoLike[] {
    if (!Array.isArray(raw)) return []
    const runs: ActiveRunInfoLike[] = []
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      if (typeof row.runId !== 'string' || !row.runId) continue
      runs.push({
        runId: row.runId,
        ...(typeof row.sessionId === 'string' && row.sessionId ? { sessionId: row.sessionId } : {}),
        ...(typeof row.origin === 'string' ? { origin: row.origin } : {}),
        ...(typeof row.startedAt === 'string' ? { startedAt: row.startedAt } : {}),
        ...(typeof row.streamingText === 'string' ? { streamingText: row.streamingText } : {}),
        ...(typeof row.streamingReasoning === 'string' ? { streamingReasoning: row.streamingReasoning } : {}),
      })
    }
    return runs
  }

  async function activeRunsSnapshot(): Promise<ActiveRunsSnapshot> {
    try {
      const result = await rpcService().invoke('remote-access', 'agent.active', {}, ctx)
      return { available: true, runs: normalizeActiveRuns(result) }
    } catch (error) {
      return { available: false, runs: [], error: errorMessage(error) }
    }
  }

  function lastTurnDetails(events: readonly SessionEvent[]): {
    lastTurn?: { reason?: string; at?: string }
    lastActivityAt?: string
  } {
    let lastTurn: { reason?: string; at?: string } | undefined
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (!event || event.type !== SESSION_EVENT.turnEnd) continue
      const data = event.data as { reason?: unknown } | undefined
      lastTurn = {
        ...(typeof data?.reason === 'string' ? { reason: data.reason } : {}),
        at: event.ts,
      }
      break
    }
    const lastEvent = events[events.length - 1]
    return {
      ...(lastTurn ? { lastTurn } : {}),
      ...(lastEvent?.ts ? { lastActivityAt: lastEvent.ts } : {}),
    }
  }

  function livePendingForSession(sessionId: string): {
    pendingQuestions: Array<{ requestId: string; questions: PendingSessionQuestion[] }>
    pendingApprovals: Array<{ requestId: string; approval: { title?: string; detail?: string; reason?: string } }>
  } {
    const questions = ctx.get<UserQuestionBroker>('questions')
    const approval = ctx.get<ApprovalBroker>('approval')
    return {
      pendingQuestions: (questions?.pending() ?? [])
        .filter((request) => request.sessionId === sessionId)
        .map((request) => ({ requestId: request.id, questions: questionSnapshots(request) })),
      pendingApprovals: (approval?.pending() ?? [])
        .filter((request) => request.sessionId === sessionId)
        .map((request) => ({ requestId: request.id, approval: approvalSnapshot(request) })),
    }
  }

  function sessionStatusSnapshot(info: TargetSessionInfo, allRuns: readonly ActiveRunInfoLike[]): Record<string, unknown> {
    const { lastTurn, lastActivityAt } = lastTurnDetails(info.events)
    const pending = livePendingForSession(info.sessionId)
    const trackedRun = tracked.get(info.sessionId)
    const trackedRunning = Boolean(trackedRun && !trackedRun.settled)
    const runs = allRuns
      .filter((run) => run.sessionId === info.sessionId)
      .map((run) => ({
        runId: run.runId,
        ...(run.origin ? { origin: run.origin } : {}),
        ...(run.startedAt ? { startedAt: run.startedAt } : {}),
        ...(run.streamingText ? { streamingPreview: clip(run.streamingText, 300) } : {}),
      }))
    const inProgress = sessionInProgress(info.events)
    const status = pending.pendingQuestions.length > 0
      ? 'awaiting-question'
      : pending.pendingApprovals.length > 0
        ? 'awaiting-approval'
        : runs.length > 0 || inProgress || trackedRunning
          ? 'running'
          : 'idle'
    const model = typeof info.meta.model === 'string' && info.meta.model ? info.meta.model : undefined
    const provider = typeof info.meta.provider === 'string' && info.meta.provider ? info.meta.provider : undefined
    return {
      status,
      sessionId: info.sessionId,
      workspace: info.workspace,
      ...(info.title ? { sessionTitle: info.title } : {}),
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      inProgress,
      supervisorTrackedRunning: trackedRunning,
      ...(lastActivityAt ? { lastActivityAt } : {}),
      ...(lastTurn ? { lastTurn } : {}),
      activeRuns: runs,
      awaitingQuestion: pending.pendingQuestions.length > 0,
      awaitingApproval: pending.pendingApprovals.length > 0,
      pendingQuestions: pending.pendingQuestions,
      pendingApprovals: pending.pendingApprovals,
    }
  }

  function describeStatusLine(item: Record<string, unknown>): string {
    const title = typeof item.sessionTitle === 'string' && item.sessionTitle ? `${item.sessionTitle}（${String(item.sessionId)}）` : String(item.sessionId)
    const parts: string[] = []
    if (Array.isArray(item.activeRuns) && item.activeRuns.length > 0) {
      parts.push(`运行中 runId=${(item.activeRuns as Array<{ runId?: string }>).map((run) => run.runId).join(',')}`)
    } else if (item.inProgress === true || item.supervisorTrackedRunning === true) {
      parts.push('运行中（日志显示回合未结束）')
    }
    if (item.awaitingQuestion === true) parts.push(`等待提问 ${(item.pendingQuestions as unknown[] | undefined)?.length ?? 0} 项`)
    if (item.awaitingApproval === true) parts.push(`等待审批 ${(item.pendingApprovals as unknown[] | undefined)?.length ?? 0} 项`)
    if (parts.length === 0) parts.push('空闲')
    const last = typeof item.lastActivityAt === 'string' ? `，最近活动 ${item.lastActivityAt}` : ''
    return `- [${String(item.status)}] ${title} @ ${String(item.workspace)}：${parts.join('；')}${last}`
  }

  function managedSessionError(sessionId: string): string | undefined {
    const apps = ctx.get<ManagedAppsService>('apps')
    if (!apps) return undefined
    try {
      if (apps.appIdForSession?.(sessionId)) return 'App Operator 会话请使用 supervisor_operator_send / supervisor_operator_confirm 等 Operator 工具'
      if (apps.builderSessionId?.(sessionId)) return 'CLI Manager / App 开发会话不能由管家直接控制'
    } catch {
      // 服务未就绪时忽略，按普通会话校验处理。
    }
    return undefined
  }

  async function resolveTargetSession(sessionIdInput: unknown): Promise<TargetSessionInfo> {
    const sessionId = typeof sessionIdInput === 'string' ? sessionIdInput.trim() : ''
    if (!sessionId) throw new Error('缺少 sessionId')
    if (!validSessionId(sessionId)) throw new Error('sessionId 不合法')
    if (host.isReservedSession(sessionId)) throw new Error('不能操作管家自身的隐藏会话')
    const managedError = managedSessionError(sessionId)
    if (managedError) throw new Error(managedError)
    const events = await sessions.read(sessionId)
    if (events.length === 0) throw new Error(`会话不存在或为空：${sessionId}`)
    const meta = (events.find((event) => event.type === SESSION_EVENT.meta)?.data ?? {}) as Record<string, unknown>
    if (typeof meta.parentSessionId === 'string' && meta.parentSessionId !== '') {
      throw new Error('不能操作隐藏会话或子代理会话')
    }
    const workspace = typeof meta.cwd === 'string' ? meta.cwd.trim() : ''
    if (!workspace) throw new Error('目标会话缺少工作目录，不能操作')
    if (host.isSelfWorkspace(workspace)) {
      throw new Error(`目标会话位于 Sigma Plus 本体目录（受保护），管家不能对本体目录进行任何控制：${workspace}`)
    }
    // 目标是一条真实存在的普通顶层会话时，其工作目录即用户正在使用的工作区；纳入已知工作区后再校验，
    // 避免启动后新建的工作区会话因缓存未刷新而无法操作。
    if (!host.isAllowedWorkspace(workspace)) host.rememberWorkspace(workspace)
    if (!host.isAllowedWorkspace(workspace)) {
      throw new Error(`目标会话的工作区不在管家可见范围内：${workspace}`)
    }
    const title = sessionTitle(meta, events)
    return { sessionId, workspace, ...(title ? { title } : {}), meta, events }
  }

  function confirmationIdOf(kind: 'question' | 'approval', sessionId: string, requestId: string): string {
    return `${kind}:${sessionId}:${requestId}`
  }

  async function rememberConfirmation(
    kind: 'question' | 'approval',
    info: TargetSessionInfo,
    request: UserQuestionRequest | ApprovalRequest,
  ): Promise<PendingSessionConfirmation> {
    const entry: PendingSessionConfirmation = kind === 'question'
      ? {
        confirmationId: confirmationIdOf(kind, info.sessionId, request.id),
        kind,
        sessionId: info.sessionId,
        requestId: request.id,
        workspace: info.workspace,
        ...(info.title ? { sessionTitle: info.title } : {}),
        questions: questionSnapshots(request as UserQuestionRequest),
        createdAt: new Date().toISOString(),
      }
      : {
        confirmationId: confirmationIdOf(kind, info.sessionId, request.id),
        kind,
        sessionId: info.sessionId,
        requestId: request.id,
        workspace: info.workspace,
        ...(info.title ? { sessionTitle: info.title } : {}),
        approval: approvalSnapshot(request as ApprovalRequest),
        createdAt: new Date().toISOString(),
      }
    await host.addSessionConfirmation(entry)
    return entry
  }

  async function pendingEntriesFor(info: TargetSessionInfo): Promise<PendingSessionConfirmation[]> {
    const questions = ctx.get<UserQuestionBroker>('questions')
    const approval = ctx.get<ApprovalBroker>('approval')
    const entries: PendingSessionConfirmation[] = []
    for (const request of questions?.pending() ?? []) {
      if (request.sessionId !== info.sessionId) continue
      entries.push(await rememberConfirmation('question', info, request))
    }
    for (const request of approval?.pending() ?? []) {
      if (request.sessionId !== info.sessionId) continue
      entries.push(await rememberConfirmation('approval', info, request))
    }
    return entries
  }

  function buildOutcomePayload(
    info: TargetSessionInfo,
    outcome: WaitResult,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> {
    const base = {
      sessionId: info.sessionId,
      workspace: info.workspace,
      ...(info.title ? { sessionTitle: info.title } : {}),
      ...extra,
    }
    switch (outcome.status) {
      case 'completed': {
        const truncated = outcome.reply.length > MAX_REPLY_CHARS
        return {
          ok: true,
          status: 'completed',
          ...base,
          reply: truncated ? clip(outcome.reply, MAX_REPLY_CHARS) : outcome.reply,
          ...(truncated ? { replyTruncated: true } : {}),
          stopReason: outcome.stopReason,
        }
      }
      case 'error':
        return {
          ok: false,
          status: 'error',
          ...base,
          error: outcome.error,
          ...(outcome.code ? { code: outcome.code } : {}),
        }
      case 'busy':
        return {
          ok: false,
          status: 'busy',
          ...base,
          error: outcome.error,
          note: '目标会话正在运行中，不能并发发送；不要重复发送，稍后用 supervisor_inspect 查看，或用 supervisor_wakeup 安排稍后复核。',
        }
      case 'awaiting-question':
        return {
          ok: false,
          status: 'awaiting-question',
          ...base,
          pending: outcome.entries,
          note: '目标会话正在等待用户回答提问。必须先通过微信向用户完整转述问题（含选项/详情），等待用户明确回答后再调用 supervisor_session_answer_question；回答含糊或未正面回答时必须继续追问，禁止猜测或自行作答。',
        }
      case 'awaiting-approval':
        return {
          ok: false,
          status: 'awaiting-approval',
          ...base,
          pending: outcome.entries,
          note: '目标会话正在等待用户审批。必须先通过微信向用户转述审批标题、详情与原因，等待用户明确允许或拒绝后再调用 supervisor_session_approval；回答含糊或未正面回答时必须继续追问，禁止猜测或自行确认。',
        }
      case 'timeout':
        return {
          ok: false,
          status: 'timeout',
          ...base,
          running: true,
          note: '等待超时，目标会话可能仍在运行。不要重复发送；稍后用 supervisor_inspect 查看进展，或用 supervisor_wakeup 安排稍后复核。',
        }
    }
  }

  function outcomeFromTracked(outcome: RunOutcome): WaitResult {
    if (outcome.kind === 'error') {
      if (outcome.name === 'SessionBusyError') return { status: 'busy', error: outcome.message }
      return { status: 'error', error: outcome.message }
    }
    const result = outcome.result
    if (result.failure || result.stopReason === 'error') {
      return {
        status: 'error',
        error: result.failure?.message ?? '模型未返回具体错误信息',
        ...(result.failure?.code ? { code: result.failure.code } : {}),
      }
    }
    if (result.stopReason === 'aborted') {
      return { status: 'error', error: '目标会话本轮已被停止（可能由用户手动停止），未完成', code: 'ABORTED' }
    }
    if (result.stopReason === 'max-iterations') {
      return { status: 'error', error: '目标会话达到最大循环轮数，本轮未正常完成', code: 'MAX_ITERATIONS' }
    }
    return { status: 'completed', reply: result.text.trim(), stopReason: result.stopReason }
  }

  async function waitForRun(
    trackedRun: TrackedRun,
    deadline: number,
    info: TargetSessionInfo,
  ): Promise<WaitResult> {
    while (true) {
      if (trackedRun.settled && trackedRun.outcome) return outcomeFromTracked(trackedRun.outcome)
      const entries = await pendingEntriesFor(info)
      if (entries.length > 0) {
        const first = entries[0]
        if (!first) continue
        return first.kind === 'question'
          ? { status: 'awaiting-question', entries }
          : { status: 'awaiting-approval', entries }
      }
      const remaining = deadline - Date.now()
      if (remaining <= 0) return { status: 'timeout' }
      await sleep(Math.min(200, remaining))
    }
  }

  function startTrackedRun(agent: Agent, info: TargetSessionInfo, route: RunRoute, message: string): TrackedRun {
    const controller = new AbortController()
    const run: TrackedRun = {
      sessionId: info.sessionId,
      startedAt: new Date().toISOString(),
      controller,
      promise: Promise.resolve().then(() => agent.run({
        prompt: `${SUPERVISOR_MESSAGE_PREFIX} ${message}`,
        sessionId: info.sessionId,
        provider: route.provider,
        model: route.model,
        ...(route.reasoning ? { reasoning: route.reasoning } : {}),
        signal: controller.signal,
      })).then(
        (result): RunOutcome => ({ kind: 'result', result }),
        (error): RunOutcome => ({
          kind: 'error',
          name: error instanceof Error ? error.name : '',
          message: errorMessage(error),
        }),
      ),
      settled: false,
    }
    void run.promise.then((outcome) => {
      run.settled = true
      run.outcome = outcome
    })
    tracked.set(info.sessionId, run)
    return run
  }

  ctx.effect(() => () => {
    tracked.clear()
  })

  ctx.effect(() => tools.register<{ sessionId: string; message: string; timeoutMs?: number }>({
    name: SUPERVISOR_SESSION_SEND_TOOL,
    description: '代替用户向已有普通顶层会话发送一条消息并续跑（等价于用户自己发了一条消息），等待该会话本轮回复；在微信对话中仅用于用户明确要求，在自主唤醒复核时用于推进原会话任务。只能操作已知工作区内的普通会话，不能操作隐藏/子代理/管家自身/App Operator/CLI Manager 会话；本工具不会新建或停止会话（停止请用 supervisor_session_stop）。若目标会话在等待提问/审批，会返回 awaiting-question/awaiting-approval，必须先向微信用户转述并等待用户确认；若正在运行返回 busy，可先用 supervisor_session_status 确认；超时返回 timeout，请用 supervisor_inspect 或 supervisor_wakeup 后续复核。',
    parameters: {
      sessionId: { type: 'string', required: true, description: '目标普通会话 id（可先用 supervisor_inspect 按工作区查看会话事实获取）' },
      message: { type: 'string', required: true, description: '要以用户身份发给该会话的消息；写清用户的目标与要求，不要捏造用户未说过的指令' },
      timeoutMs: { type: 'integer', description: '等待本轮回复的最长毫秒数，默认 100000，最大 110000' },
    },
    async execute(args) {
      try {
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
        const message = typeof args?.message === 'string' ? args.message.trim() : ''
        if (!sessionId) throw new Error('缺少 sessionId')
        if (!message) throw new Error('缺少 message')
        const info = await resolveTargetSession(sessionId)

        const existing = tracked.get(info.sessionId)
        if (existing && !existing.settled) {
          const payload = buildOutcomePayload(info, { status: 'busy', error: '管家此前发送的消息仍在运行中' })
          return success(JSON.stringify(payload, null, 2), payload)
        }

        const pendingBefore = await pendingEntriesFor(info)
        if (pendingBefore.length > 0) {
          const first = pendingBefore[0]
          if (!first) throw new Error('无法读取待处理项')
          const payload = buildOutcomePayload(info, first.kind === 'question'
            ? { status: 'awaiting-question', entries: pendingBefore }
            : { status: 'awaiting-approval', entries: pendingBefore })
          return success(JSON.stringify(payload, null, 2), payload)
        }

        if (sessionInProgress(info.events)) {
          const payload = buildOutcomePayload(info, { status: 'busy', error: '目标会话正在运行中' })
          return success(JSON.stringify(payload, null, 2), payload)
        }

        const route = globalRoute(ctx) ?? resolveRoute(info.events, info.meta)
        const agent = ctx.get<Agent>('agent')
        if (!agent) throw new Error('agent 服务未就绪')
        const timeoutMs = clampTimeout(args?.timeoutMs)
        const run = startTrackedRun(agent, info, route, message)
        ctx.logger.info(`管家向会话 ${info.sessionId} 发送消息（工作区 ${info.workspace}，路由 ${route.provider}/${route.model}）`)
        const outcome = await waitForRun(run, Date.now() + timeoutMs, info)
        const payload = buildOutcomePayload(info, outcome, {
          route: { provider: route.provider, model: route.model, ...(route.reasoning ? { reasoning: route.reasoning } : {}) },
        })
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{ sessionId?: string }>({
    name: SUPERVISOR_SESSION_PENDING_TOOL,
    description: '查看普通顶层会话当前等待用户处理的提问（ask_user_question）与审批请求详情（只读查看，但会把结果登记为管家待确认项，供用户微信回复后执行）。用于向用户转述问题/审批、或用户问“有哪些会话在等我处理”时；自主唤醒中用它登记待处理项并在汇报中请用户回复，不能自行代答/代审批。',
    parameters: {
      sessionId: { type: 'string', description: '可选：只查看该会话的待处理项；省略时列出所有可见普通会话的待处理项' },
    },
    async execute(args) {
      try {
        const requestedId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
        const entries: PendingSessionConfirmation[] = []
        if (requestedId) {
          const info = await resolveTargetSession(requestedId)
          entries.push(...await pendingEntriesFor(info))
        } else {
          const infoById = new Map<string, TargetSessionInfo | null>()
          const collect = async (sessionId: string): Promise<TargetSessionInfo | null> => {
            if (infoById.has(sessionId)) return infoById.get(sessionId) ?? null
            try {
              const info = await resolveTargetSession(sessionId)
              infoById.set(sessionId, info)
              return info
            } catch {
              infoById.set(sessionId, null)
              return null
            }
          }
          const questions = ctx.get<UserQuestionBroker>('questions')
          const approval = ctx.get<ApprovalBroker>('approval')
          for (const request of questions?.pending() ?? []) {
            const info = await collect(request.sessionId)
            if (!info) continue
            entries.push(await rememberConfirmation('question', info, request))
          }
          for (const request of approval?.pending() ?? []) {
            if (!request.sessionId) continue
            const info = await collect(request.sessionId)
            if (!info) continue
            entries.push(await rememberConfirmation('approval', info, request))
          }
        }
        const payload = {
          ok: true,
          count: entries.length,
          ...(requestedId ? { sessionId: requestedId } : {}),
          pending: entries,
        }
        const lines: string[] = []
        if (entries.length === 0) {
          lines.push('当前没有等待用户处理的提问或审批。')
        } else {
          lines.push(`等待用户处理的项 ${entries.length} 个：`)
          for (const entry of entries) {
            const target = entry.sessionTitle ? `${entry.sessionTitle}（${entry.sessionId}）` : entry.sessionId
            if (entry.kind === 'question') {
              const questions = (entry.questions ?? []).map((question) => `${question.id}: ${question.question}`).join('；')
              lines.push(`- [提问] ${target} @ ${entry.workspace ?? '未知工作区'}：${clip(questions, 600)}`)
            } else {
              const approval = entry.approval
              lines.push(`- [审批] ${target} @ ${entry.workspace ?? '未知工作区'}：${clip(approval?.title ?? '需要审批', 200)}${approval?.reason ? `（${clip(approval.reason, 200)}）` : ''}`)
            }
          }
        }
        return success(lines.join('\n'), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{
    sessionId: string
    requestId: string
    answers: unknown
    timeoutMs?: number
  }>({
    name: SUPERVISOR_SESSION_ANSWER_TOOL,
    description: '在用户通过微信明确回答后，回答普通会话等待中的 ask_user_question 提问（调用提问服务结算，使目标会话继续执行），并可选等待该会话后续进展。必须先通过 supervisor_session_pending 或工具返回的待确认项把问题完整转述给用户，并得到用户明确回答后才能调用；回答含糊、答非所问或用户未回答时必须继续追问，禁止猜测、禁止用关键词模板机械匹配；按题目 id 传 selected（选项 label 数组）与/或 custom（用户自由回答原文）。',
    parameters: {
      sessionId: { type: 'string', required: true, description: '目标会话 id' },
      requestId: { type: 'string', required: true, description: '等待回答的问题请求 id（来自待确认项 pending[].requestId）' },
      answers: {
        type: 'array',
        required: true,
        description: '逐题回答数组，每项 { id: 题目 id, selected?: string[], custom?: string }；selected 填用户明确选择的选项 label，自由回答填 custom',
        items: { type: 'object' },
      },
      timeoutMs: { type: 'integer', description: '回答后等待目标会话后续进展的最长毫秒数，默认 100000，最大 110000' },
    },
    async execute(args) {
      try {
        const info = await resolveTargetSession(args?.sessionId)
        const requestId = typeof args?.requestId === 'string' ? args.requestId.trim() : ''
        if (!requestId) throw new Error('缺少 requestId')
        const questions = ctx.get<UserQuestionBroker>('questions')
        if (!questions) throw new Error('提问服务未就绪')
        const pending = questions.pending().find((request) => request.id === requestId && request.sessionId === info.sessionId)
        if (!pending) {
          await host.removeSessionConfirmation(confirmationIdOf('question', info.sessionId, requestId))
          const payload = {
            ok: false,
            status: 'not-pending',
            error: '该问题已不存在、已回答或已取消，无法再次回答。',
            sessionId: info.sessionId,
            requestId,
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        const record = host.getSessionConfirmation('question', info.sessionId, requestId)
        if (!record) {
          const payload = {
            ok: false,
            status: 'confirmation-failed',
            error: '没有已上报待确认的提问记录：请先用 supervisor_session_pending 查看并把问题完整告知微信用户，等用户明确回答后再调用本工具。',
            sessionId: info.sessionId,
            requestId,
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        let answers: UserQuestionAnswerItem[]
        try {
          answers = normalizeAnswers(args?.answers)
          const accepted = questions.answer(requestId, { answers })
          if (!accepted) {
            await host.removeSessionConfirmation(record.confirmationId)
            const payload = {
              ok: false,
              status: 'not-pending',
              error: '该问题已不存在、已回答或已取消，无法再次回答。',
              sessionId: info.sessionId,
              requestId,
            }
            return success(JSON.stringify(payload, null, 2), payload)
          }
        } catch (error) {
          const payload = {
            ok: false,
            status: 'answer-failed',
            error: `回答格式或内容不被接受：${errorMessage(error)}`,
            sessionId: info.sessionId,
            requestId,
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        await host.removeSessionConfirmation(record.confirmationId)
        ctx.logger.info(`管家回答会话 ${info.sessionId} 的提问 ${requestId}`)
        const run = tracked.get(info.sessionId)
        if (!run || run.settled) {
          if (run && run.settled && run.outcome) {
            const payload = { ...buildOutcomePayload(info, outcomeFromTracked(run.outcome)), answered: true, requestId }
            return success(JSON.stringify(payload, null, 2), payload)
          }
          const payload = {
            ok: true,
            status: 'answered',
            sessionId: info.sessionId,
            workspace: info.workspace,
            ...(info.title ? { sessionTitle: info.title } : {}),
            requestId,
            note: '回答已提交给目标会话；该会话不是由本次管家发送启动的，请稍后用 supervisor_inspect 查看后续进展和结果。',
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        const timeoutMs = clampTimeout(args?.timeoutMs)
        const outcome = await waitForRun(run, Date.now() + timeoutMs, info)
        const payload = { ...buildOutcomePayload(info, outcome, { answered: true, requestId }) }
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{
    sessionId: string
    requestId: string
    allow: boolean
    timeoutMs?: number
  }>({
    name: SUPERVISOR_SESSION_APPROVAL_TOOL,
    description: '在用户通过微信明确表示允许或拒绝后，确认/拒绝普通会话等待中的审批请求（调用审批通道结算），并可选等待该会话后续进展。必须先通过 supervisor_session_pending 或工具返回的待确认项把审批标题、详情与原因完整转述给用户，并得到用户明确回答后才能调用；用户回答含糊或未正面回答必须继续追问，禁止猜测。allow=true 表示用户明确允许本次执行，allow=false 表示用户明确拒绝；同一审批只能结算一次。',
    parameters: {
      sessionId: { type: 'string', required: true, description: '目标会话 id' },
      requestId: { type: 'string', required: true, description: '等待审批的请求 id（来自待确认项 pending[].requestId）' },
      allow: { type: 'boolean', required: true, description: 'true=用户明确允许本次执行；false=用户明确拒绝' },
      timeoutMs: { type: 'integer', description: '结算后等待目标会话后续进展的最长毫秒数，默认 100000，最大 110000' },
    },
    async execute(args) {
      try {
        const info = await resolveTargetSession(args?.sessionId)
        const requestId = typeof args?.requestId === 'string' ? args.requestId.trim() : ''
        const allow = args?.allow
        if (!requestId) throw new Error('缺少 requestId')
        if (typeof allow !== 'boolean') throw new Error('缺少 allow（true 或 false）')
        const approval = ctx.get<ApprovalBroker>('approval')
        if (!approval) throw new Error('审批服务未就绪')
        const pending = approval.pending().find((request) => request.id === requestId && request.sessionId === info.sessionId)
        if (!pending) {
          await host.removeSessionConfirmation(confirmationIdOf('approval', info.sessionId, requestId))
          const payload = {
            ok: false,
            status: 'not-pending',
            error: '该审批已不存在、已处理或已超时，无法再次确认。',
            sessionId: info.sessionId,
            requestId,
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        const record = host.getSessionConfirmation('approval', info.sessionId, requestId)
        if (!record) {
          const payload = {
            ok: false,
            status: 'confirmation-failed',
            error: '没有已上报待确认的审批记录：请先用 supervisor_session_pending 查看并把审批内容完整告知微信用户，等用户明确允许或拒绝后再调用本工具。',
            sessionId: info.sessionId,
            requestId,
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        approval.settle(requestId, allow ? 'allowed-once' : 'rejected')
        await host.removeSessionConfirmation(record.confirmationId)
        ctx.logger.info(`管家${allow ? '允许' : '拒绝'}了会话 ${info.sessionId} 的审批 ${requestId}`)
        const run = tracked.get(info.sessionId)
        if (!run || run.settled) {
          if (run && run.settled && run.outcome) {
            const payload = { ...buildOutcomePayload(info, outcomeFromTracked(run.outcome)), allowed: allow, requestId }
            return success(JSON.stringify(payload, null, 2), payload)
          }
          const payload = {
            ok: true,
            status: 'settled',
            allowed: allow,
            sessionId: info.sessionId,
            workspace: info.workspace,
            ...(info.title ? { sessionTitle: info.title } : {}),
            requestId,
            note: '审批结果已提交给目标会话；该会话不是由本次管家发送启动的，请稍后用 supervisor_inspect 查看后续进展和结果。',
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        const timeoutMs = clampTimeout(args?.timeoutMs)
        const outcome = await waitForRun(run, Date.now() + timeoutMs, info)
        const payload = buildOutcomePayload(info, outcome, { allowed: allow, requestId })
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{ sessionId?: string; workspace?: string; limit?: number }>({
    name: SUPERVISOR_SESSION_STATUS_TOOL,
    description: '只读查询普通顶层会话当前状态：running / awaiting-question / awaiting-approval / idle，包含活跃 runId、最后回合信息、等待中的提问/审批摘要与最近活动时间。传 sessionId 查单条；传 workspace 列出该工作区下的会话；都不传则概览当前正在运行或等待处理的普通会话。发送消息前或怀疑会话卡死时可先用它确认状态，不会修改会话。',
    parameters: {
      sessionId: { type: 'string', description: '可选：查询指定普通顶层会话的状态' },
      workspace: { type: 'string', description: '可选：列出该工作区完整路径下的普通会话状态' },
      limit: { type: 'integer', description: '按工作区列出时最多返回条数，默认 40，最大 100' },
    },
    async execute(args) {
      try {
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
        const workspace = typeof args?.workspace === 'string' ? args.workspace.trim() : ''
        const active = await activeRunsSnapshot()

        if (sessionId) {
          const info = await resolveTargetSession(sessionId)
          const snapshot = sessionStatusSnapshot(info, active.runs)
          const payload = {
            ok: true,
            activeRunTrackingAvailable: active.available,
            ...(active.available ? {} : { activeRunTrackingError: active.error }),
            ...snapshot,
          }
          return success(
            [describeStatusLine(snapshot), active.available ? '' : `（无法读取实时运行列表：${active.error ?? '未知原因'}，状态仅依据会话日志）`]
              .filter(Boolean)
              .join('\n'),
            payload,
          )
        }

        if (workspace) {
          if (host.isSelfWorkspace(workspace)) {
            throw new Error('Sigma Plus 本体目录受保护，管家不能查询或控制本体目录下的会话')
          }
          if (!host.isAllowedWorkspace(workspace)) {
            throw new Error(`工作区不在管家可见范围内：${workspace}`)
          }
          const limit = Math.max(1, Math.min(100, Math.trunc(Number(args?.limit ?? 40)) || 40))
          const wanted = workspace.trim().replace(/[\\/]+$/u, '').replace(/\\/gu, '/').toLowerCase()
          const items: Array<Record<string, unknown>> = []
          let ids: string[] = []
          try {
            ids = await sessions.list()
          } catch {
            ids = []
          }
          for (const id of ids) {
            if (host.isReservedSession(id)) continue
            if (managedSessionError(id)) continue
            let events: SessionEvent[] = []
            try {
              events = await sessions.read(id)
            } catch {
              continue
            }
            if (events.length === 0) continue
            const meta = (events.find((event) => event.type === SESSION_EVENT.meta)?.data ?? {}) as Record<string, unknown>
            if (typeof meta.parentSessionId === 'string' && meta.parentSessionId !== '') continue
            const cwd = typeof meta.cwd === 'string' ? meta.cwd.trim() : ''
            if (!cwd) continue
            const normalized = cwd.replace(/[\\/]+$/u, '').replace(/\\/gu, '/').toLowerCase()
            if (normalized !== wanted) continue
            if (host.isSelfWorkspace(cwd)) continue
            const title = sessionTitle(meta, events)
            items.push(sessionStatusSnapshot({ sessionId: id, workspace: cwd, ...(title ? { title } : {}), meta, events }, active.runs))
          }
          const priority = (item: Record<string, unknown>): number => {
            if (item.status === 'awaiting-question') return 0
            if (item.status === 'awaiting-approval') return 1
            if (item.status === 'running') return 2
            return 3
          }
          items.sort((left, right) => (
            priority(left) - priority(right)
            || String(right.lastActivityAt ?? '').localeCompare(String(left.lastActivityAt ?? ''))
          ))
          const selected = items.slice(0, limit)
          const payload = {
            ok: true,
            workspace,
            total: items.length,
            count: selected.length,
            activeRunTrackingAvailable: active.available,
            items: selected,
          }
          const lines = selected.length === 0
            ? [`工作区 ${workspace} 下没有可查询的普通会话。`]
            : [`工作区 ${workspace} 下普通会话 ${items.length} 条（显示 ${selected.length} 条）：`, ...selected.map(describeStatusLine)]
          return success(lines.join('\n'), payload)
        }

        // 不指定目标：概览当前活跃运行与会话等待项。
        const activeSessionIds = new Map<string, ActiveRunInfoLike[]>()
        for (const run of active.runs) {
          if (!run.sessionId) continue
          const list = activeSessionIds.get(run.sessionId) ?? []
          list.push(run)
          activeSessionIds.set(run.sessionId, list)
        }
        const pendingSessionIds = new Set<string>()
        const questions = ctx.get<UserQuestionBroker>('questions')
        for (const request of questions?.pending() ?? []) pendingSessionIds.add(request.sessionId)
        const approval = ctx.get<ApprovalBroker>('approval')
        for (const request of approval?.pending() ?? []) {
          if (typeof request.sessionId === 'string' && request.sessionId) pendingSessionIds.add(request.sessionId)
        }
        const overviewIds = [...new Set([...activeSessionIds.keys(), ...pendingSessionIds])]
        const overview: Array<Record<string, unknown>> = []
        for (const id of overviewIds.slice(0, 100)) {
          try {
            const info = await resolveTargetSession(id)
            overview.push(sessionStatusSnapshot(info, active.runs))
          } catch {
            // 不可见/已删除/受保护的会话不列入概览。
          }
        }
        const payload = {
          ok: true,
          activeRunTrackingAvailable: active.available,
          ...(active.available ? {} : { activeRunTrackingError: active.error }),
          count: overview.length,
          sessions: overview,
        }
        const lines = overview.length === 0
          ? ['当前没有正在运行或等待用户处理的可见普通会话。']
          : [`当前正在运行或等待处理的普通会话 ${overview.length} 条：`, ...overview.map(describeStatusLine)]
        return success(lines.join('\n'), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{ sessionId: string; reason?: string }>({
    name: SUPERVISOR_SESSION_STOP_TOOL,
    description: '停止/中止一个正在运行的普通顶层会话（调用 remote-access agent.cancel，发送取消信号；不会删除会话或历史）。用于用户明确要求停止某会话，或管家确认某会话卡死/跑偏/陷入无意义循环且需要止损时；正常执行中的任务不要仅因 running/busy 就随意停止。调用前可先用 supervisor_session_status 确认运行状态；会同时清理该会话的待确认提问/审批记录。只能操作已知工作区内的普通顶层会话，不能操作隐藏/子代理/管家自身/App Operator/CLI Manager 会话；本体目录受保护。',
    parameters: {
      sessionId: { type: 'string', required: true, description: '要停止的普通顶层会话 id' },
      reason: { type: 'string', description: '可选：停止原因（会写入日志便于审计）' },
    },
    async execute(args) {
      try {
        const info = await resolveTargetSession(args?.sessionId)
        const reason = typeof args?.reason === 'string' ? clip(args.reason, 300) : ''
        const active = await activeRunsSnapshot()
        const cancelledRunIds: string[] = []
        const warnings: string[] = []

        const local = tracked.get(info.sessionId)
        let localCancelled = false
        if (local && !local.settled) {
          local.controller.abort()
          localCancelled = true
        }

        if (active.available) {
          const targets = active.runs.filter((run) => run.sessionId === info.sessionId)
          for (const run of targets) {
            try {
              const result = await rpcService().invoke('remote-access', 'agent.cancel', { runId: run.runId }, ctx) as { cancelled?: boolean }
              if (result?.cancelled) cancelledRunIds.push(run.runId)
              else warnings.push(`运行 ${run.runId} 取消失败或已结束`)
            } catch (error) {
              warnings.push(`运行 ${run.runId}: ${errorMessage(error)}`)
            }
          }
        } else if (!localCancelled) {
          return failure(`无法调用会话停止服务（remote-access 未启用或不可用）：${active.error ?? '未知错误'}`)
        }

        if (cancelledRunIds.length === 0 && !localCancelled) {
          const payload = {
            ok: false,
            status: 'not-running',
            sessionId: info.sessionId,
            workspace: info.workspace,
            ...(info.title ? { sessionTitle: info.title } : {}),
            error: warnings.length > 0 ? warnings.join('；') : '目标会话当前没有正在运行的回合，无需停止',
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }

        for (const entry of host.listSessionConfirmations().filter((item) => item.sessionId === info.sessionId)) {
          await host.removeSessionConfirmation(entry.confirmationId)
        }
        ctx.logger.info(
          `管家停止了会话 ${info.sessionId}（工作区 ${info.workspace}，runIds=${cancelledRunIds.join(',') || 'none'}${localCancelled ? '，含管家发起运行' : ''}${reason ? `，原因：${reason}` : ''}）`,
        )
        const payload = {
          ok: true,
          status: 'cancelled',
          sessionId: info.sessionId,
          workspace: info.workspace,
          ...(info.title ? { sessionTitle: info.title } : {}),
          cancelledRunIds,
          cancelledTracked: localCancelled,
          ...(warnings.length > 0 ? { warnings } : {}),
          note: '已发送停止信号；目标会话会以 aborted 结束。请稍后用 supervisor_session_status 或 supervisor_inspect 确认实际状态，不要假定没有残留运行。',
        }
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))
}
