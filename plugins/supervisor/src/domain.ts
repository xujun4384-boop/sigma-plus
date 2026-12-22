import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** 管家自身的配置、状态与领域类型。 */

export interface SupervisorConfig {
  enabled?: boolean
  /** 每天固定巡检时刻，本地时间 HH:mm，例如 22:00。 */
  dailyAt?: string
  /** 动态白名单：按最近使用情况取前 N 个工作区。 */
  topWorkspaces?: number
  /** 当天使用情况统计窗口（天）。 */
  usageWindowDays?: number
  /** 当天活跃工作区不足 Top N 时，用于补足的历史统计窗口（天）。 */
  historyWindowDays?: number
  /** 只巡检最近这段时间内有活动的会话。 */
  lookbackHours?: number
  /** 额外显式守护的会话 id（不在 Top 工作区内时使用）。 */
  sessionIds?: string[]
  maxSessionsPerRun?: number
  /** 单次巡检最多允许的模型调用轮数（预留工具调用与最终 JSON 输出）。 */
  maxIterations?: number
  /** 日常巡检（每日巡检/自主唤醒复核）使用的模型。 */
  model?: {
    provider?: string
    model?: string
    reasoning?: string
  }
  /** 微信对话/App Operator 任务等复杂任务使用的模型；留空时沿用 model。 */
  dialogModel?: {
    provider?: string
    model?: string
    reasoning?: string
  }
  memory?: {
    sessionFactRetentionDays?: number
    patternRetentionDays?: number
    maxInjectedEntries?: number
  }
  report?: {
    notifyChannels?: boolean
    notifyMinSeverity?: 'info' | 'warn' | 'error'
  }
}

export type Severity = 'info' | 'warn' | 'error'
export type Confidence = 'high' | 'medium' | 'low'

export interface Finding {
  sessionId: string
  severity: Severity
  category: string
  summary: string
  evidence: string[]
  confidence: Confidence
}

export interface MemoryProposal {
  op?: 'add' | 'merge'
  kind?: string
  workspace?: string
  sessionId?: string
  category?: string
  severity?: Severity
  summary?: string
  evidence?: string[]
  confidence?: Confidence
}

/** 管家自己安排的未来唤醒（只读巡检的占位能力，后续接入指挥能力时复用）。 */
export interface WakeUpEntry {
  /** 稳定的唤醒项 id（旧数据可能没有，可用 at / sessionId / workspace 匹配取消）。 */
  id?: string
  at: string
  reason: string
  /** 定向复核目标：工作区；同时可带具体 sessionId 只复核该会话。 */
  workspace?: string
  sessionId?: string
  createdAt: string
}

export interface SupervisorRunRecord {
  at: string
  ok: boolean
  trigger: string
  candidates: number
  findings: number
  highestSeverity?: Severity
  model?: { provider?: string; model?: string }
  summaryPreview?: string
  topWorkspaces?: string[]
  /** 本次为定向复核时的目标；普通全量巡检为空。 */
  focus?: { workspace?: string; sessionId?: string }
  wakeUpsScheduled?: number
  error?: string
}

export interface SupervisorFailure {
  at: string
  kind: 'inspection' | 'dialog' | 'channel'
  message: string
}

/** 等待用户在微信确认的 Operator 危险命令（持久化，支持跨轮对话确认）。 */
export interface PendingOperatorConfirmation {
  confirmationId: string
  appId: string
  appName?: string
  runId?: string
  command?: string
  detail?: string
  arguments?: unknown
  /** 检测到确认请求时已轮询到的 seq，确认后从这里继续等待 Operator 本轮结束。 */
  afterSeq?: number
  createdAt: string
}

/** 管家通过对话向普通会话发消息时使用的前缀（显示为会话中的一条用户消息）。 */
export const SUPERVISOR_MESSAGE_PREFIX = '[管家]'

export interface PendingSessionQuestion {
  id: string
  question: string
  header?: string
  detail?: string
  options?: Array<{ label: string; description?: string }>
  multiSelect?: boolean
  required?: boolean
  intent?: unknown
}

/** 会话等待用户处理的提问/审批（由管家在对话中上报给用户后再执行）。 */
export interface PendingSessionConfirmation {
  confirmationId: string
  kind: 'question' | 'approval'
  sessionId: string
  requestId: string
  workspace?: string
  sessionTitle?: string
  /** kind=question 时的问题快照。 */
  questions?: PendingSessionQuestion[]
  /** kind=approval 时的审批内容快照。 */
  approval?: { title?: string; detail?: string; reason?: string }
  createdAt: string
}

/** 运行时覆盖的控制项（由管家自身控制工具修改并持久化，优先于插件配置默认值）。 */
export interface SupervisorRuntimeControls {
  /** 暂停每日自动巡检与自主唤醒（手动巡检与微信对话不受影响）。 */
  paused?: boolean
  /** 运行时覆盖的每日巡检时刻（HH:mm）。 */
  dailyAt?: string
  /** 静默模式：自动巡检/失败通知不再推送到通道。 */
  notificationsMuted?: boolean
}

export interface SupervisorState {
  /** 下一次固定巡检时间（HH:mm 对应的下一次发生时刻）。 */
  nextRun?: string
  lastRun?: SupervisorRunRecord
  /** 最近一次失败（巡检/对话/推送），供顶栏状态灯变红并展示原因。 */
  lastFailure?: SupervisorFailure
  /** 等待用户确认的 Operator 危险命令列表。 */
  pendingOperatorConfirmations?: PendingOperatorConfirmation[]
  /** 等待用户在微信中回答/确认的普通会话提问与审批。 */
  pendingSessionConfirmations?: PendingSessionConfirmation[]
  /** 管家自主安排的唤醒，按时间排序。 */
  pendingWakeUps?: WakeUpEntry[]
  /** 最近一次巡检选出的 Top 工作区，便于界面展示。 */
  lastTopWorkspaces?: string[]
  /** 管家运行时控制项（暂停/巡检时刻覆盖/静默）。 */
  controls?: SupervisorRuntimeControls
  /** 管家系统提示词指纹；变化时重建管家会话，确保新提示词生效。 */
  systemPromptHash?: string
  /** 管家对话系统提示词指纹；变化时重建隐藏对话会话。 */
  dialogPromptHash?: string
}

export function supervisorDir(homeDir: string): string {
  return join(homeDir, 'supervisor')
}

export function stateFile(homeDir: string): string {
  return join(supervisorDir(homeDir), 'state.json')
}

export function memoryFile(homeDir: string): string {
  return join(supervisorDir(homeDir), 'memory', 'entries.jsonl')
}

export class SupervisorStateStore {
  readonly #file: string
  #state: SupervisorState = {}

  constructor(homeDir: string) {
    this.#file = stateFile(homeDir)
  }

  get file(): string {
    return this.#file
  }

  get state(): SupervisorState {
    return this.#state
  }

  async load(): Promise<SupervisorState> {
    try {
      const raw = JSON.parse(await readFile(this.#file, 'utf8')) as SupervisorState
      this.#state = raw && typeof raw === 'object' ? raw : {}
    } catch {
      this.#state = {}
    }
    return this.#state
  }

  async save(): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    await writeFile(this.#file, JSON.stringify(this.#state, null, 2), 'utf8')
  }
}
