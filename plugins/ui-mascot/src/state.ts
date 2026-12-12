/**
 * 吉祥物状态机 —— 从宿主事件流推导表情。
 *
 * 为什么不让 LLM 自报状态
 * ────────────────────────
 *  1. 不可靠：模型可能忘记输出、格式不对；在纯工具调用轮里根本没有说话机会。
 *  2. 信息量更少：宿主事件流已经精确知道「正在思考」还是「正在输出文本」，
 *     区别来自 delta.kind，而不是模型的一句话。
 *  3. 零延迟：事件是本地产生的，不占用 token，也不会因为模型超时就卡住表情。
 *
 * 状态来源（Sigma Plus 已有，不需要新增后端）
 * ─────────────────────────────────────────
 *  onAgentDelta  : { kind: 'text' | 'reasoning' }  → 正在输出 / 正在思考
 *  onAgentEvent  : turn/start, tool/start, tool/result, turn/end, error
 *
 * 映射规则
 * ────────
 *   空闲                 → idle
 *   等用户审批/等回答    → waiting
 *   正在思考(reasoning)  → thinking
 *   正在调工具           → typing
 *   正在输出文本         → typing
 *   本轮正常结束         → success（短暂庆祝后回 idle）
 *   本轮出错             → alert
 */

export const MASCOT_STATE = {
  idle: 'idle',
  waiting: 'waiting',
  thinking: 'thinking',
  typing: 'typing',
  success: 'success',
  alert: 'alert',
}

/** 事件类型，与 packages/core/src/session-types.ts 的 SESSION_EVENT 对齐。 */
export const EVENT = {
  turnStart: 'turn/start',
  turnEnd: 'turn/end',
  toolStart: 'tool/start',
  toolProgress: 'tool/progress',
  toolResult: 'tool/result',
  error: 'error',
}

/**
 * 创建状态机。
 *
 * @param {{ onChange?: (state: string, prev: string) => void, successHoldMs?: number }} options
 */
export interface MascotStateMachineOptions {
  /** 状态变化回调：next 是新表情，prev 是旧表情。 */
  onChange?: (next: string, prev: string) => void
  /** 完成表情保持多久（毫秒），到时回到真实状态。 */
  successHoldMs?: number
  /** 告警表情保持多久（毫秒）。 */
  alertHoldMs?: number
}

export interface MascotStateMachine {
  readonly state: string
  readonly isTurnActive: boolean
  onTurnStart(): void
  onDelta(kind: 'text' | 'reasoning'): void
  onToolStart(): void
  onToolResult(): void
  onWaiting(value?: boolean): void
  onError(): void
  onTurnEnd(): void
  /** 清掉本轮的工具/流式/失败标志（切会话时用）；等待状态由外部计数决定，不在这里清。 */
  reset(): void
  set(stateName: string): void
  destroy(): void
}

export function createMascotStateMachine(options: MascotStateMachineOptions = {}): MascotStateMachine {
  const successHoldMs = options.successHoldMs ?? 1400
  const alertHoldMs = options.alertHoldMs ?? 2600

  let state = MASCOT_STATE.idle
  /** 本轮是否已经开始（收到过 turn/start 或首个 delta）。 */
  let turnActive = false
  /** 当前是否有工具在执行。 */
  let toolsRunning = 0
  /** 正在流式输出 reasoning（思考）。 */
  let reasoningStreaming = false
  /** 正在流式输出正文。 */
  let textStreaming = false
  /** 等待用户审批或回答。 */
  let waiting = false
  /** 本轮是否出现过错误。 */
  let failed = false
  /** 庆祝/告警的保持计时器。 */
  let holdTimer: ReturnType<typeof setTimeout> | null = null

  const emit = (next: string): void => {
    if (next === state) return
    const prev = state
    state = next
    options.onChange?.(next, prev)
  }

  const clearHold = () => {
    if (holdTimer !== null) {
      clearTimeout(holdTimer)
      holdTimer = null
    }
  }

  const hold = (next: string, ms: number): void => {
    clearHold()
    emit(next)
    holdTimer = setTimeout(() => {
      holdTimer = null
      // 告警标记只在这一段时间内有效：过了就清掉，
      // 否则 derive() 会永远停在 alert，机器人再也回不到待机。
      if (next === MASCOT_STATE.alert) failed = false
      // 庆祝/告警结束后回到真实状态，而不是硬编码 idle。
      emit(derive())
    }, ms)
  }

  /** 根据当前内部标志推导「常态」状态。 */
  const derive = (): string => {
    if (failed) return MASCOT_STATE.alert
    if (waiting) return MASCOT_STATE.waiting
    if (toolsRunning > 0) return MASCOT_STATE.typing
    if (reasoningStreaming) return MASCOT_STATE.thinking
    if (textStreaming) return MASCOT_STATE.typing
    if (turnActive) return MASCOT_STATE.thinking
    return MASCOT_STATE.idle
  }

  const refresh = (): void => {
    // 有保持计时器在跑时不打断（庆祝/告警优先显示）。
    if (holdTimer !== null) return
    emit(derive())
  }

  const api: MascotStateMachine = {
    get state() { return state },
    get isTurnActive() { return turnActive },

    /** turn/start：一轮开始。 */
    onTurnStart() {
      clearHold()
      turnActive = true
      toolsRunning = 0
      reasoningStreaming = false
      textStreaming = false
      failed = false
      refresh()
    },

    /** delta：流式增量。kind='reasoning' 表示模型在思考，'text' 表示在输出正文。 */
    onDelta(kind: 'text' | 'reasoning') {
      if (kind === 'reasoning') {
        reasoningStreaming = true
        textStreaming = false
      } else if (kind === 'text') {
        textStreaming = true
        reasoningStreaming = false
      }
      if (!turnActive) turnActive = true
      refresh()
    },

    /** tool/start：有工具开始执行。 */
    onToolStart() {
      clearHold()
      toolsRunning += 1
      reasoningStreaming = false
      textStreaming = false
      if (!turnActive) turnActive = true
      refresh()
    },

    /** tool/result：工具结束。本轮还没结束，回到思考等下一步。 */
    onToolResult() {
      toolsRunning = Math.max(0, toolsRunning - 1)
      refresh()
    },

    /** 等待用户审批或回答。 */
    onWaiting(value = true) {
      waiting = value
      refresh()
    },

    /** error：本轮出错。 */
    onError() {
      clearHold()
      failed = true
      hold(MASCOT_STATE.alert, alertHoldMs)
    },

    /** turn/end：一轮结束。成功则短暂庆祝。 */
    onTurnEnd() {
      clearHold()
      turnActive = false
      toolsRunning = 0
      reasoningStreaming = false
      textStreaming = false
      if (failed) {
        hold(MASCOT_STATE.alert, alertHoldMs)
        failed = false
        return
      }
      hold(MASCOT_STATE.success, successHoldMs)
    },

    /** 清掉本轮标志；等待状态由 bindMascotToBridge 的待处理计数决定。 */
    reset() {
      clearHold()
      turnActive = false
      toolsRunning = 0
      reasoningStreaming = false
      textStreaming = false
      failed = false
      refresh()
    },

    /** 手动置位（调试用）。 */
    set(stateName: string) {
      clearHold()
      emit(stateName)
    },

    destroy() {
      clearHold()
    },
  }

  return api
}

/**
 * 事件 → 气泡文案的出口。
 *
 * 表情由状态机决定，气泡只需要「人话」：把事件里已经有的结构化数据
 * （工具名、参数、progress、错误信息、结束原因）交给调用方去组织语言。
 */
export interface MascotActivitySink {
  turnStart?(): void
  reasoning?(): void
  text?(): void
  toolStart?(name: string, args: Record<string, unknown>): void
  toolProgress?(name: string, message: string): void
  toolResult?(name: string, ok: boolean): void
  error?(message: string): void
  turnEnd?(reason: string): void
  /** 等待审批 / 等待用户回答。 */
  waiting?(title: string): void
  /** 等待结束，继续处理。 */
  resumed?(): void
}

/** 审批桥的最小形状：只关心「有人要确认」和「确认完了」。 */
export interface MascotApprovalLike {
  onRequest?(listener: (request: {
    id?: string
    title?: string
    detail?: string
    sessionId?: string
    sessionTitle?: string
  }) => void): (() => void) | undefined
  onSettled?(listener: (payload: { id?: string; answer?: string }) => void): (() => void) | undefined
}

/** 提问桥的最小形状。 */
export interface MascotQuestionLike {
  onRequest?(listener: (request: {
    id?: string
    questions?: Array<{ question?: string; header?: string }>
    sessionId?: string
    sessionTitle?: string
  }) => void): (() => void) | undefined
  onSettled?(listener: (result: unknown) => void): (() => void) | undefined
}

/** 运行范围：吉祥物只跟随当前画面绑定的 run，后台 run 不驱动表情与气泡。 */
export interface MascotBindingScope {
  /** 当前绑定的 runId；null 表示这一屏没有在跑的任务。 */
  runId(): string | null
}

/** 宿主桥接的最小形状：只用到事件订阅，测试时可传空对象。 */
export interface MascotBridgeLike {
  onAgentDelta?(listener: (payload: { runId?: string; delta?: { kind?: string } }) => void): (() => void) | undefined
  onAgentEvent?(listener: (payload: { runId?: string; event?: { type?: string; data?: unknown } }) => void): (() => void) | undefined
  approvals?: MascotApprovalLike
  questions?: MascotQuestionLike
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/**
 * 把宿主桥接事件接到状态机上（可选同时转发给气泡）。
 *
 * @param {object} bridge  preload 暴露的 window.sigma（可能缺某些方法）
 * @param {ReturnType<typeof createMascotStateMachine>} machine
 * @param {MascotActivitySink} activity  气泡文案的接收方
 * @param {MascotBindingScope} scope  只接受当前绑定 run 的事件；不传表示不做过滤
 * @returns {() => void} 取消订阅
 */
export function bindMascotToBridge(
  bridge: MascotBridgeLike | undefined,
  machine: MascotStateMachine,
  activity?: MascotActivitySink,
  scope?: MascotBindingScope,
): () => void {
  const offs: Array<() => void> = []
  /** 绑定发生变化后，用同一个判定函数决定事件要不要喂给状态机。 */
  const accepts = (runId: unknown): boolean => {
    if (!scope) return true
    return typeof runId === 'string' && runId !== '' && runId === scope.runId()
  }

  /** 审批与提问共用同一个等待集合：并行时只有一个被回答不能解除等待。 */
  const pendingInputs = new Set<string>()
  let pendingSeq = 0
  const inputKey = (id: string | undefined): string => id || `input-${++pendingSeq}`
  const withSession = (title: string, sessionTitle: string | undefined): string => (
    sessionTitle ? `「${sessionTitle}」${title}` : title
  )
  const settledInput = (id: string | undefined): void => {
    if (id) pendingInputs.delete(id)
    else pendingInputs.clear()
    machine.onWaiting(pendingInputs.size > 0)
    if (pendingInputs.size === 0) activity?.resumed?.()
  }

  const offDelta = bridge?.onAgentDelta?.((payload) => {
    if (!accepts(payload?.runId)) return
    const kind = payload?.delta?.kind
    if (kind === 'text' || kind === 'reasoning') machine.onDelta(kind)
    if (kind === 'reasoning') activity?.reasoning?.()
    if (kind === 'text') activity?.text?.()
  })
  if (offDelta) offs.push(offDelta)

  const offEvent = bridge?.onAgentEvent?.((payload) => {
    if (!accepts(payload?.runId)) return
    const type = payload?.event?.type
    const data = asRecord(payload?.event?.data)
    switch (type) {
      case EVENT.turnStart:
        machine.onTurnStart()
        activity?.turnStart?.()
        break
      case EVENT.toolStart: {
        machine.onToolStart()
        const name = asString(data.name)
        activity?.toolStart?.(name, asRecord(data.arguments))
        break
      }
      case EVENT.toolProgress: {
        const message = asString(data.message)
        if (message) activity?.toolProgress?.(asString(data.name), message)
        break
      }
      case EVENT.toolResult:
        machine.onToolResult()
        activity?.toolResult?.(asString(data.name), data.ok !== false)
        break
      case EVENT.error:
        machine.onError()
        activity?.error?.(asString(data.message) || '未知错误')
        break
      case EVENT.turnEnd:
        machine.onTurnEnd()
        activity?.turnEnd?.(asString(data.reason))
        break
      default:
        break
    }
  })
  if (offEvent) offs.push(offEvent)

  // 审批 / 提问：任何会话在等用户都要提示（这是唯一必须全局汇总的状态），
  // 气泡带上会话名；多件事同时等待时逐个计数。
  const offApproval = bridge?.approvals?.onRequest?.((request) => {
    pendingInputs.add(inputKey(request?.id))
    machine.onWaiting(true)
    const title = asString(request?.title) || '有一项操作需要你确认'
    activity?.waiting?.(withSession(title, asString(request?.sessionTitle) || undefined))
  })
  if (offApproval) offs.push(offApproval)

  const offApprovalSettled = bridge?.approvals?.onSettled?.((payload) => {
    settledInput(payload?.id)
  })
  if (offApprovalSettled) offs.push(offApprovalSettled)

  const offQuestion = bridge?.questions?.onRequest?.((request) => {
    pendingInputs.add(inputKey(request?.id))
    const first = request?.questions?.[0]
    machine.onWaiting(true)
    const title = asString(first?.header) || asString(first?.question) || '有个问题需要你回答'
    activity?.waiting?.(withSession(title, asString(request?.sessionTitle) || undefined))
  })
  if (offQuestion) offs.push(offQuestion)

  const offQuestionSettled = bridge?.questions?.onSettled?.((result) => {
    const id = (result as { requestId?: unknown } | undefined)?.requestId
    settledInput(typeof id === 'string' ? id : undefined)
  })
  if (offQuestionSettled) offs.push(offQuestionSettled)

  return () => {
    for (const off of offs) {
      try { off() } catch { /* 忽略：宿主可能已经断开 */ }
    }
  }
}

export default createMascotStateMachine
