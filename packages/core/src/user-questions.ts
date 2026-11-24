import { randomUUID } from 'node:crypto'
import type { Disposable } from './disposable.ts'
import type { EventBus } from './event-bus.ts'

/** 可选项：label 是回答值，description 只做展示。 */
export interface UserQuestionOption {
  label: string
  description?: string
}

/**
 * 展示意图：只改变界面呈现，不改变答案协议。
 * - plan-review：把 detail 当作待审计划，approve 是批准选项的 label。
 * - approval：固定「批准 / 拒绝（/ 总是允许）」的权限确认。
 */
export type UserQuestionIntent =
  | { kind: 'plan-review'; approve: string }
  | { kind: 'approval'; approve: string; reject: string; always?: string }

/**
 * 一道题。options 为空表示开放问答；
 * multiSelect 只在有 options 时有意义。
 */
export interface UserQuestionItem {
  id: string
  question: string
  header?: string
  detail?: string
  options?: UserQuestionOption[]
  multiSelect?: boolean
  /** 默认必答；false 时允许空答案（跳过）。 */
  required?: boolean
  intent?: UserQuestionIntent
}

export interface UserQuestionAnswerItem {
  id: string
  /** 选中的选项 label；单选用 custom 覆盖时为 []。 */
  selected: string[]
  /** 自由输入（单选覆盖选项，多选补充）。 */
  custom?: string
}

export interface UserQuestionAnswer {
  answers: UserQuestionAnswerItem[]
}

/** 一次提问请求：界面据此渲染表单，回答按 id 回传。 */
export interface UserQuestionRequest {
  id: string
  sessionId: string
  questions: UserQuestionItem[]
  createdAt: string
  /** 工具调用 id：界面据此把问题重新挂回工具卡片。 */
  callId?: string
  /** 限时提问的截止时间（ISO）；过期后仍可回答，回答会作为迟到的用户消息进入新回合。 */
  expiresAt?: string
}

export type UserQuestionReply = UserQuestionAnswer | { cancelled: true }

export type UserQuestionOutcome = 'answered' | 'pending' | 'cancelled'

export interface UserQuestionResult {
  requestId: string
  outcome: UserQuestionOutcome
  answers: UserQuestionAnswerItem[]
  sessionId: string
  questions: UserQuestionItem[]
  callId?: string
  /** 超时之后才收到的回答：宿主需要把它作为新回合送进会话。 */
  late?: boolean
}

export interface UserQuestionAskOptions {
  signal?: AbortSignal
  /** 大于 0 时限时等待；超时返回 pending，问题仍可回答。 */
  timeoutMs?: number
  /** 工具调用 id，供界面重开问题卡。 */
  callId?: string
}

export class UserQuestionError extends Error {
  readonly code: string

  constructor(message: string, code: string) {
    super(message)
    this.name = 'UserQuestionError'
    this.code = code
  }
}

interface PendingQuestion {
  request: UserQuestionRequest
  resolve?: (result: UserQuestionResult) => void
  timer?: ReturnType<typeof setTimeout>
  cleanup: () => void
  timedOut: boolean
}

/**
 * 提问服务：工具调用在这里挂起，界面回答后按同一个请求 id 结算。
 * 限时提问超时后工具先返回 pending，问题继续留在 pending() 里；
 * 之后收到的回答按 late 结算，由宿主播成新的用户消息。
 */
export class UserQuestionBroker {
  readonly #events: EventBus
  readonly #pending = new Map<string, PendingQuestion>()

  constructor(events: EventBus) {
    this.#events = events
  }

  ask(
    sessionId: string,
    questions: readonly UserQuestionItem[],
    options: UserQuestionAskOptions = {},
  ): Promise<UserQuestionResult> {
    assertQuestions(questions, options.timeoutMs)
    const { signal, timeoutMs, callId } = options
    if (signal?.aborted) {
      return Promise.resolve(resultOf('cancelled', '', sessionId, questions, callId))
    }

    const createdAt = new Date()
    const request: UserQuestionRequest = {
      id: randomUUID(),
      sessionId,
      questions: questions.map(copyQuestion),
      createdAt: createdAt.toISOString(),
      ...(callId ? { callId } : {}),
      ...(timeoutMs && timeoutMs > 0
        ? { expiresAt: new Date(createdAt.getTime() + timeoutMs).toISOString() }
        : {}),
    }

    return new Promise<UserQuestionResult>((resolve) => {
      const onAbort = (): void => {
        this.#settle(request.id, resultOf('cancelled', request.id, sessionId, request.questions, callId))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      const entry: PendingQuestion = {
        request,
        resolve,
        cleanup: () => signal?.removeEventListener('abort', onAbort),
        timedOut: false,
      }
      if (timeoutMs && timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          if (!this.#pending.has(request.id) || entry.timedOut) return
          entry.timedOut = true
          entry.resolve = undefined
          entry.timer = undefined
          entry.cleanup()
          resolve(resultOf('pending', request.id, sessionId, request.questions, callId))
          this.#events.emit('question/pending', request)
        }, timeoutMs)
      }

      this.#pending.set(request.id, entry)
      this.#events.emit('question/request', request)
    })
  }

  /**
   * 回答或取消一个挂起请求。
   * @returns 请求仍然挂起并已被本次调用结算时为 true。
   */
  answer(requestId: string, reply: UserQuestionReply): boolean {
    const pending = this.#pending.get(requestId)
    if (!pending) return false
    if ('cancelled' in reply) {
      this.#settle(requestId, resultOf(
        'cancelled',
        requestId,
        pending.request.sessionId,
        pending.request.questions,
        pending.request.callId,
      ))
      return true
    }
    assertAnswers(pending.request.questions, reply.answers)
    this.#settle(requestId, {
      ...resultOf(
        'answered',
        requestId,
        pending.request.sessionId,
        pending.request.questions,
        pending.request.callId,
      ),
      answers: reply.answers.map(copyAnswer),
      ...(pending.timedOut ? { late: true } : {}),
    })
    return true
  }

  /** 取消挂起请求；界面关闭面板时调用。 */
  cancel(requestId: string): boolean {
    const pending = this.#pending.get(requestId)
    if (!pending) return false
    this.#settle(requestId, resultOf(
      'cancelled',
      requestId,
      pending.request.sessionId,
      pending.request.questions,
      pending.request.callId,
    ))
    return true
  }

  /** 从会话日志恢复一个超时后仍未回答的问题；恢复后界面可以立即重开表单。 */
  restore(request: UserQuestionRequest): boolean {
    if (this.#pending.has(request.id)) return false
    assertQuestions(request.questions, undefined)
    this.#pending.set(request.id, {
      request: { ...request, questions: request.questions.map(copyQuestion) },
      cleanup: () => undefined,
      timedOut: true,
    })
    this.#events.emit('question/request', request)
    return true
  }

  pending(): readonly UserQuestionRequest[] {
    return [...this.#pending.values()].map((item) => item.request)
  }

  /** 订阅新请求；界面断开/重连时用它补画未回答的面板。 */
  onRequest(listener: (request: UserQuestionRequest) => void): Disposable {
    return this.#events.on('question/request', listener)
  }

  onPending(listener: (request: UserQuestionRequest) => void): Disposable {
    return this.#events.on('question/pending', listener)
  }

  onSettled(listener: (result: UserQuestionResult) => void): Disposable {
    return this.#events.on('question/settled', listener)
  }

  /** 内核卸载时把等待中的提问全部按取消结算，避免工具调用永久悬挂。 */
  dispose(): void {
    for (const requestId of [...this.#pending.keys()]) {
      this.#settle(requestId, resultOf(
        'cancelled',
        requestId,
        this.#pending.get(requestId)?.request.sessionId ?? '',
        this.#pending.get(requestId)?.request.questions ?? [],
        this.#pending.get(requestId)?.request.callId,
      ))
    }
  }

  #settle(requestId: string, result: UserQuestionResult): void {
    const pending = this.#pending.get(requestId)
    if (!pending) return
    this.#pending.delete(requestId)
    if (pending.timer !== undefined) clearTimeout(pending.timer)
    pending.cleanup()
    pending.resolve?.(result)
    this.#events.emit('question/settled', result)
  }
}

function resultOf(
  outcome: UserQuestionOutcome,
  requestId: string,
  sessionId: string,
  questions: readonly UserQuestionItem[],
  callId: string | undefined,
): UserQuestionResult {
  return {
    requestId,
    outcome,
    answers: [],
    sessionId,
    questions: questions.map(copyQuestion),
    ...(callId ? { callId } : {}),
  }
}

function assertQuestions(questions: readonly UserQuestionItem[], timeoutMs: number | undefined): void {
  if (questions.length === 0) {
    throw new UserQuestionError('ask_user_question 至少需要一个问题', 'EMPTY_QUESTIONS')
  }
  const seen = new Set<string>()
  for (const question of questions) {
    if (!question.id || !question.id.trim()) {
      throw new UserQuestionError('问题 id 不能为空', 'BAD_QUESTION')
    }
    if (seen.has(question.id)) {
      throw new UserQuestionError(`问题 id 重复: ${question.id}`, 'BAD_QUESTION')
    }
    seen.add(question.id)
    if (!question.question.trim()) {
      throw new UserQuestionError(`问题 ${question.id} 缺少题干`, 'BAD_QUESTION')
    }
    for (const option of question.options ?? []) {
      if (!option.label.trim()) {
        throw new UserQuestionError(`问题 ${question.id} 的选项 label 不能为空`, 'BAD_QUESTION')
      }
    }
    if (question.intent) assertIntent(question, questions.length, timeoutMs)
  }
}

/** 意图只影响呈现，但标签必须能在选项里被用户选中，否则答案无法表达。 */
function assertIntent(question: UserQuestionItem, total: number, timeoutMs: number | undefined): void {
  const intent = question.intent
  if (!intent) return
  const labels = intent.kind === 'approval'
    ? [intent.approve, intent.reject, ...(intent.always === undefined ? [] : [intent.always])]
    : [intent.approve]
  const options = question.options ?? []
  const unoffered = labels.find((label) => !options.some((option) => option.label === label))
  if (unoffered !== undefined) {
    throw new UserQuestionError(
      `问题 ${question.id} 的意图标签 ${JSON.stringify(unoffered)} 不在选项中`,
      'BAD_INTENT',
    )
  }
  if (!question.detail) {
    throw new UserQuestionError(`问题 ${question.id} 声明了意图但没有 detail`, 'BAD_INTENT')
  }
  if (intent.kind !== 'approval') return
  if (total !== 1) {
    throw new UserQuestionError('审批类提问只能包含一个问题', 'BAD_INTENT')
  }
  if (question.multiSelect === true) {
    throw new UserQuestionError(`审批问题 ${question.id} 不支持多选`, 'BAD_INTENT')
  }
  if (timeoutMs !== undefined && timeoutMs > 0) {
    throw new UserQuestionError(`审批问题 ${question.id} 不能限时`, 'BAD_INTENT')
  }
  if (new Set(labels).size !== labels.length) {
    throw new UserQuestionError(`审批问题 ${question.id} 的动作标签必须互不相同`, 'BAD_INTENT')
  }
  if (options.length !== labels.length) {
    throw new UserQuestionError(
      `审批问题 ${question.id} 需要 ${labels.length} 个选项与动作一一对应`,
      'BAD_INTENT',
    )
  }
}

/** 回答必须一题一条、id 与请求完全对应；跳过题允许空 selected。 */
function assertAnswers(questions: readonly UserQuestionItem[], answers: readonly UserQuestionAnswerItem[]): void {
  const expected = new Set(questions.map((question) => question.id))
  const answered = new Set<string>()
  for (const answer of answers) {
    if (!expected.has(answer.id)) {
      throw new UserQuestionError(`回答包含未知问题: ${answer.id}`, 'BAD_ANSWER')
    }
    if (answered.has(answer.id)) {
      throw new UserQuestionError(`问题被重复回答: ${answer.id}`, 'BAD_ANSWER')
    }
    answered.add(answer.id)
  }
  const missing = questions.filter((question) => !answered.has(question.id))
  if (missing.length > 0) {
    throw new UserQuestionError(
      `还有问题没有回答: ${missing.map((question) => question.id).join(', ')}`,
      'BAD_ANSWER',
    )
  }
}

function copyQuestion(question: UserQuestionItem): UserQuestionItem {
  return {
    id: question.id,
    question: question.question,
    ...(question.header ? { header: question.header } : {}),
    ...(question.detail ? { detail: question.detail } : {}),
    ...(question.options ? { options: question.options.map((option) => ({ ...option })) } : {}),
    ...(question.multiSelect === undefined ? {} : { multiSelect: question.multiSelect }),
    ...(question.required === undefined ? {} : { required: question.required }),
    ...(question.intent ? { intent: { ...question.intent } } : {}),
  }
}

function copyAnswer(answer: UserQuestionAnswerItem): UserQuestionAnswerItem {
  return {
    id: answer.id,
    selected: [...answer.selected],
    ...(answer.custom === undefined ? {} : { custom: answer.custom }),
  }
}

/** 从会话日志重建尚未回答的限时问题；回答事件会把它移除。 */
export function pendingQuestionsFromEvents(
  events: readonly { type: string; data?: unknown }[],
): UserQuestionRequest[] {
  const open = new Map<string, UserQuestionRequest>()
  for (const event of events) {
    if (event.type === 'question/pending') {
      const request = parseRequest(event.data)
      if (request) open.set(request.id, request)
    } else if (event.type === 'question/answer') {
      const requestId = (event.data as { requestId?: unknown } | undefined)?.requestId
      if (typeof requestId === 'string') open.delete(requestId)
    }
  }
  return [...open.values()]
}

function parseRequest(data: unknown): UserQuestionRequest | undefined {
  if (typeof data !== 'object' || data === null) return undefined
  const record = data as Record<string, unknown>
  if (typeof record.requestId !== 'string' || typeof record.sessionId !== 'string') return undefined
  if (!Array.isArray(record.questions)) return undefined
  const questions: UserQuestionItem[] = []
  for (const item of record.questions) {
    if (typeof item !== 'object' || item === null) return undefined
    const question = item as Record<string, unknown>
    if (typeof question.id !== 'string' || typeof question.question !== 'string') return undefined
    questions.push(question as unknown as UserQuestionItem)
  }
  return {
    id: record.requestId,
    sessionId: record.sessionId,
    questions,
    createdAt: typeof record.createdAt === 'string' ? record.createdAt : new Date().toISOString(),
    ...(typeof record.callId === 'string' ? { callId: record.callId } : {}),
    ...(typeof record.expiresAt === 'string' ? { expiresAt: record.expiresAt } : {}),
  }
}
