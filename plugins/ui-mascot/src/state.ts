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
      waiting = false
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
      waiting = false
      if (failed) {
        hold(MASCOT_STATE.alert, alertHoldMs)
        failed = false
        return
      }
      hold(MASCOT_STATE.success, successHoldMs)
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
 * 把宿主桥接事件接到状态机上。
 *
 * @param {object} bridge  preload 暴露的 window.sigma（可能缺某些方法）
 * @param {ReturnType<typeof createMascotStateMachine>} machine
 * @returns {() => void} 取消订阅
 */
/** 宿主桥接的最小形状：只用到事件订阅，测试时可传空对象。 */
export interface MascotBridgeLike {
  onAgentDelta?(listener: (payload: { delta?: { kind?: string } }) => void): (() => void) | undefined
  onAgentEvent?(listener: (payload: { event?: { type?: string } }) => void): (() => void) | undefined
}

export function bindMascotToBridge(
  bridge: MascotBridgeLike | undefined,
  machine: MascotStateMachine,
): () => void {
  const offs: Array<() => void> = []

  const offDelta = bridge?.onAgentDelta?.((payload: { delta?: { kind?: string } }) => {
    const kind = payload?.delta?.kind
    if (kind === 'text' || kind === 'reasoning') machine.onDelta(kind)
  })
  if (offDelta) offs.push(offDelta)

  const offEvent = bridge?.onAgentEvent?.((payload: { event?: { type?: string } }) => {
    const type = payload?.event?.type
    switch (type) {
      case EVENT.turnStart: machine.onTurnStart(); break
      case EVENT.toolStart: machine.onToolStart(); break
      case EVENT.toolResult: machine.onToolResult(); break
      case EVENT.error: machine.onError(); break
      case EVENT.turnEnd: machine.onTurnEnd(); break
      default: break
    }
  })
  if (offEvent) offs.push(offEvent)

  return () => {
    for (const off of offs) {
      try { off() } catch { /* 忽略：宿主可能已经断开 */ }
    }
  }
}

export default createMascotStateMachine
