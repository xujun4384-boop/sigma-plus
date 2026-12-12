import type { JsonSchema } from '@sigma-plus/core'

export interface AppCommandSpec {
  description?: string
  inputSchema?: JsonSchema
  /** 真实副作用/不可逆命令：Operator 调用前必须由用户在界面确认。 */
  requiresConfirmation?: boolean
  /** 异步任务：提交后应结束本轮，由 App 在完成时通过 app.wake 唤醒 Operator。 */
  async?: boolean
}

export interface AppManifest {
  id: string
  name: string
  version: string
  description?: string
  runtime?: 'node'
  entry: string
  autostart?: boolean
  restart?: 'always' | 'on-failure' | 'never'
  permissions?: { tools?: string[] }
  commands?: Record<string, AppCommandSpec>
  state?: { snapshotCommand?: string }
  events?: { types?: string[] }
  session?: {
    systemFile?: string
    system?: string
    tools?: string[]
    provider?: string
    model?: string
    reasoning?: string
    maxIterations?: number
  }
  ui?: { entry?: string }
}

export interface AppEventRecord {
  id: string
  seq: number
  ts: string
  type: string
  payload: unknown
  dedupeKey?: string
  sessionId?: string
  error?: string
}

export interface AppReportRecord {
  id: string
  ts: string
  appId: string
  eventId?: string
  sessionId: string
  text: string
  ok: boolean
  error?: string
}

export type AppStatus = 'stopped' | 'starting' | 'running' | 'failed' | 'invalid'

export interface AppSummary {
  id: string
  name: string
  version: string
  description?: string
  autostart: boolean
  status: AppStatus
  pid?: number
  port?: number
  startedAt?: number
  lastError?: string
  sessionId: string
  uiUrl?: string
  /** 待处理的 App 事件数。 */
  pendingEvents: number
  /** 待处理的用户消息数。 */
  pendingMessages: number
  /** 该 App 的 CLI Manager 会话 id；默认 builder-<id>，从草稿会话创建时沿用草稿会话。 */
  builderSessionId: string
  /** App Operator 是否正在生成回复。 */
  operatorRunning: boolean
  /** Operator 最近一次产生内容的时刻。 */
  operatorUpdatedAt?: string
  lastReport?: AppReportRecord
}

export interface AppDetail extends AppSummary {
  manifest: AppManifest
  events: AppEventRecord[]
  logs: string[]
  reports: AppReportRecord[]
  /** App 当前状态快照；进程未运行或还没有快照时缺省。 */
  state?: unknown
}

/** Operator 的模型路由：App 声明优先，其次跟随主对话当前选择。 */
export interface OperatorRoute {
  provider?: string
  model?: string
  reasoning?: string
}

/** Operator 流式片段：只用于实时展示，会话日志仍是唯一事实来源。 */
export type OperatorChunkPayload =
  | { kind: 'user'; runId: string; text: string }
  | { kind: 'run-start'; runId: string; trigger: 'message' | 'event'; label?: string; eventType?: string }
  | { kind: 'delta'; runId: string; channel: 'text' | 'reasoning'; text: string }
  | {
      kind: 'tool'
      runId: string
      phase: 'start' | 'result'
      name: string
      callId?: string
      ok?: boolean
      content?: string
      arguments?: unknown
    }
  | {
      kind: 'confirm'
      runId: string
      confirmationId: string
      command: string
      detail?: string
      arguments?: unknown
    }
  | { kind: 'confirm-settled'; runId: string; confirmationId: string; allowed: boolean; reason?: string }
  | { kind: 'error'; runId: string; message: string }
  | { kind: 'run-end'; runId: string; ok: boolean; stopReason: string; text: string; error?: string }

export type OperatorChunk = OperatorChunkPayload & { seq: number; ts: string }

export interface AppRuntimeConfig {
  maxConcurrentSessions?: number
  maxPendingEvents?: number
  defaultMaxIterations?: number
  /** Operator 危险命令等待用户确认的超时（毫秒）。 */
  confirmationTimeoutMs?: number
}
