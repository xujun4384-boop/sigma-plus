import { createHash, randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import type {
  Agent,
  ApprovalBroker,
  Context,
  Disposable,
  JsonSchema,
  KernelPaths,
  LoopHooks,
  PluginRpcRegistry,
  SessionEvent,
  SessionStore,
  ToolRegistry,
  UserQuestionBroker,
} from '@sigma-plus/core'
import { SESSION_EVENT, errorMessage, failure, success } from '@sigma-plus/core'
import {
  SupervisorStateStore,
  memoryFile,
  supervisorDir,
  type Severity,
  type SupervisorConfig,
  type PendingOperatorConfirmation,
  type PendingSessionConfirmation,
  type SupervisorRunRecord,
  type SupervisorRuntimeControls,
  type WakeUpEntry,
} from './domain.ts'
import { buildDialogPrompt, SUPERVISOR_DIALOG_SYSTEM_PROMPT, type DialogMemoryItem } from './dialog.ts'
import { buildJudgePrompt, parseJudgeOutput, renderReport, SUPERVISOR_SYSTEM_PROMPT, type JudgeOutput } from './judge.ts'
import {
  applyMemoryProposals,
  loadMemory,
  pruneMemory,
  saveMemory,
  selectMemoryForPrompt,
  type MemoryOptions,
} from './memory.ts'
import { registerSupervisorMemoryTool, SUPERVISOR_MEMORY_TOOL } from './memory-tools.ts'
import {
  registerSupervisorOperatorTools,
  SUPERVISOR_OPERATOR_CANCEL_TOOL,
  SUPERVISOR_OPERATOR_CONFIRM_TOOL,
  SUPERVISOR_OPERATOR_TOOL,
  type OperatorToolHost,
} from './operator-tools.ts'
import { listWorkspacePaths, scanSessions } from './scan.ts'
import { isSelfWorkspacePath, SELF_WORKSPACE_PROTECTED_REASON } from './self-guard.ts'
import {
  registerSupervisorSessionTools,
  SUPERVISOR_SESSION_STATUS_TOOL,
  SUPERVISOR_SESSION_TOOLS,
  SUPERVISOR_WAKEUP_SESSION_TOOLS,
  type SessionToolHost,
} from './session-tools.ts'
import { registerSupervisorUsageTool, SUPERVISOR_USAGE_TOOL } from './usage-tools.ts'
import { registerSupervisorWorkspaceTools, SUPERVISOR_WORKSPACE_TOOLS } from './workspace-tools.ts'

/**
 * 管家插件（V1：只读巡检 + 上报）。
 *
 * - 不注册任何工具，普通会话的 LLM 完全看不到它；
 * - 管家会话固定 id、隐藏、无工具，由 agent 服务驱动；
 * - 动态白名单：按最近使用情况取 Top N 工作区；
 * - 每天 fixed time（默认 22:00）巡检一次；管家也可以通过 wakeUps 安排未来唤醒自己；
 * - 总结只通过已注册通道推送（例如微信出口），不落本地报告文件。
 */

export interface SupervisorChannelMessage {
  kind?: 'alert' | 'daily'
  severity?: Severity
  title?: string
  markdown?: string
  at?: string
}

export interface SupervisorInboundMessage {
  text?: string
  fromUserId?: string
  contextToken?: string
  messageId?: string
  receivedAt?: string
}

export type SupervisorInboundHandler = (message: SupervisorInboundMessage) => Promise<string | void>

export interface SupervisorChannel {
  id: string
  send(message: SupervisorChannelMessage): Promise<void>
  /** 可选：入站消息接入。通道收到用户消息时调用处理器，返回要回复给用户的文本。 */
  onInbound?(handler: SupervisorInboundHandler): Disposable
}

export interface SupervisorChannelRegistry {
  register(channel: SupervisorChannel): Disposable
  list(): SupervisorChannel[]
}

/** 管家会话的固定 id；不出现在任何会话列表里。 */
export const SUPERVISOR_SESSION_ID = 'supervisor'
/** 微信对话使用的隐藏会话 id；与巡检会话分开，避免巡检 JSON 与对话互相污染。 */
export const SUPERVISOR_DIALOG_SESSION_ID = 'supervisor-chat'
/** 对话专用只读工具：按用户点名的工作区/会话按需读取事实，不做每次全量扫描。 */
export const SUPERVISOR_INSPECT_TOOL = 'supervisor_inspect'
/** 管家给自己安排未来再巡检/复核（只用于内部跟进，不是面向用户的提醒服务）。 */
export const SUPERVISOR_WAKEUP_TOOL = 'supervisor_wakeup'
/** 取消管家自己已安排的后续唤醒。 */
export const SUPERVISOR_WAKEUP_CANCEL_TOOL = 'supervisor_wakeup_cancel'
/** 管家自身控制：暂停/恢复自动巡检、调整每日巡检时间、静默/恢复推送。 */
export const SUPERVISOR_SELF_CONTROL_TOOL = 'supervisor_self_control'
/** 隐藏用的占位父会话；非空 parentSessionId 的会话不会进入会话列表。 */
const SUPERVISOR_PARENT = 'supervisor-hidden'

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean', default: true, title: '启用管家' },
    dailyAt: { type: 'string', default: '22:00', title: '每日巡检时刻（HH:mm）' },
    topWorkspaces: { type: 'integer', minimum: 1, default: 5, title: '动态白名单工作区数量' },
    usageWindowDays: {
      type: 'integer',
      minimum: 1,
      default: 1,
      title: '工作区使用统计窗口（天）',
      description: '按该窗口内的用户对话轮数排出 Top 工作区；默认 1 天，与每日巡检总结当天任务对齐',
    },
    historyWindowDays: {
      type: 'integer',
      minimum: 1,
      default: 7,
      title: 'Top 工作区补足窗口（天）',
      description: '当天活跃工作区不足 Top N 时，按该窗口内的历史对话轮数补足，保证每次看满 Top N',
    },
    lookbackHours: { type: 'number', minimum: 1, default: 24, title: '回看窗口（小时）' },
    sessionIds: {
      type: 'array',
      items: { type: 'string' },
      default: [],
      title: '额外守护的会话',
      description: '不在 Top 工作区内的指定会话 id',
    },
    maxSessionsPerRun: { type: 'integer', minimum: 1, default: 60, title: '单次最多巡检会话数' },
    maxIterations: {
      type: 'integer',
      minimum: 1,
      default: 6,
      title: '单次巡检最多模型调用轮数',
      description: '管家可使用定时任务工具，需要多轮工具调用后再输出 JSON',
    },
    model: {
      type: 'object',
      additionalProperties: false,
      title: '管家巡检模型',
      description: '用于每日巡检、自主唤醒复核等日常巡检任务；必须显式配置，模型不可用时直接推送错误，不降级到默认模型',
      properties: {
        provider: { type: 'string', default: '', title: '服务商' },
        model: { type: 'string', default: '', title: '模型' },
        reasoning: { type: 'string', default: '', title: '思考档位' },
      },
    },
    dialogModel: {
      type: 'object',
      additionalProperties: false,
      title: '管家对话/复杂任务模型（可选）',
      description: '用于微信对话、App Operator 任务确认与跟进等复杂任务；留空时沿用巡检模型',
      properties: {
        provider: { type: 'string', default: '', title: '服务商' },
        model: { type: 'string', default: '', title: '模型' },
        reasoning: { type: 'string', default: '', title: '思考档位' },
      },
    },
    memory: {
      type: 'object',
      additionalProperties: false,
      title: '长期记忆',
      properties: {
        sessionFactRetentionDays: { type: 'integer', minimum: 1, default: 90 },
        patternRetentionDays: { type: 'integer', minimum: 1, default: 365 },
        maxInjectedEntries: { type: 'integer', minimum: 0, default: 20 },
      },
    },
    report: {
      type: 'object',
      additionalProperties: false,
      title: '推送',
      properties: {
        notifyChannels: { type: 'boolean', default: true },
        notifyMinSeverity: { type: 'string', enum: ['info', 'warn', 'error'], default: 'warn' },
      },
    },
  },
}

export const inject = ['paths', 'session', 'agent', 'rpc', 'tools', 'loop-hooks']

const SEVERITY_RANK: Record<Severity, number> = { info: 0, warn: 1, error: 2 }
const MAX_WAKE_UPS = 10
const WAKE_UP_HORIZON_MS = 7 * 24 * 3600 * 1000

function highestSeverity(findings: ReadonlyArray<{ severity: Severity }>): Severity | undefined {
  let highest: Severity | undefined
  for (const finding of findings) {
    if (!highest || SEVERITY_RANK[finding.severity] > SEVERITY_RANK[highest]) highest = finding.severity
  }
  return highest
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function pad(value: number): string {
  return String(Math.trunc(Math.abs(value))).padStart(2, '0')
}

/** 本地时间的 ISO 8601（带时区偏移），便于模型给出准确唤醒时刻。 */
function formatLocalIso(date: Date): string {
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(offset / 60)}:${pad(offset % 60)}`
}

/** 本地可读时间（YYYY-MM-DD HH:mm），用于微信回复末尾的下次唤醒提示。 */
function formatLocalDateTime(iso: string | undefined): string {
  if (!iso) return '未知时间'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return iso
  const date = new Date(ts)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 距离目标时间的粗略倒计时，用于唤醒提示。 */
function formatWaitDuration(iso: string): string {
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diff = ts - Date.now()
  if (diff <= 0) return '即将执行'
  const minutes = Math.ceil(diff / 60_000)
  if (minutes < 60) return `约 ${minutes} 分钟后`
  const hours = Math.floor(minutes / 60)
  const restMinutes = minutes % 60
  if (hours < 24) return restMinutes > 0 ? `约 ${hours} 小时 ${restMinutes} 分钟后` : `约 ${hours} 小时后`
  const days = Math.floor(hours / 24)
  const restHours = hours % 24
  return restHours > 0 ? `约 ${days} 天 ${restHours} 小时后` : `约 ${days} 天后`
}

function parseDailyAt(value: string | undefined): { hour: number; minute: number; label: string } {
  const text = (value ?? '').trim()
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(text)
  if (!match) return { hour: 22, minute: 0, label: '22:00' }
  const hour = Number(match[1])
  const minute = Number(match[2])
  return { hour, minute, label: `${pad(hour)}:${pad(minute)}` }
}

function nextDailyOccurrence(now: Date, hour: number, minute: number): Date {
  const next = new Date(now.getTime())
  next.setHours(hour, minute, 0, 0)
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1)
  return next
}

export async function apply(ctx: Context, config: SupervisorConfig): Promise<void> {
  const paths = ctx.require<KernelPaths>('paths')
  const sessions = ctx.require<SessionStore>('session')
  const agent = ctx.require<Agent>('agent')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const tools = ctx.require<ToolRegistry>('tools')
  const hooks = ctx.require<LoopHooks>('loop-hooks')
  const logger = ctx.logger

  const store = new SupervisorStateStore(paths.homeDir)
  await store.load()

  const enabled = config.enabled !== false
  // 运行时控制项（经管家自身控制工具修改）优先于插件配置里的默认巡检时刻。
  let daily = parseDailyAt(store.state.controls?.dailyAt ?? config.dailyAt)
  const topN = Math.max(1, Math.trunc(Number(config.topWorkspaces ?? 5)) || 5)
  const usageWindowDays = Math.max(1, Math.trunc(Number(config.usageWindowDays ?? 1)) || 1)
  const historyWindowDays = Math.max(1, Math.trunc(Number(config.historyWindowDays ?? 7)) || 7)
  const lookbackHours = Math.max(1, Number(config.lookbackHours ?? 24))
  const sessionIds = Array.isArray(config.sessionIds)
    ? config.sessionIds.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : []
  const maxSessions = Math.max(1, Math.trunc(Number(config.maxSessionsPerRun ?? 60)) || 60)
  const maxIterations = Math.max(1, Math.trunc(Number(config.maxIterations ?? 6)) || 6)
  // 管家目前只开放定时任务管理工具。
  // 管家观察的对象是“会话 LLM 的工作内容”而不是 shell 进程，shell_wait 依赖本会话启动的进程 id，不适用；
  // 未来介入会话时的“等待会话进展”应由专用会话观察能力或 wakeUps 巡检承担，不开放 shell_wait。
  const APP_READ_TOOLS = [
    'app_list',
    'app_get',
    'app_state',
    'app_events',
    'app_logs',
    'app_reports',
    'app_operator_history',
    'app_start',
  ]
  const SUPERVISOR_TOOLS = [
    'schedule_create',
    'schedule_list',
    'schedule_view',
    'schedule_edit',
    ...SUPERVISOR_WORKSPACE_TOOLS,
    SUPERVISOR_SESSION_STATUS_TOOL,
    SUPERVISOR_USAGE_TOOL,
    SUPERVISOR_WAKEUP_CANCEL_TOOL,
    SUPERVISOR_OPERATOR_TOOL,
    SUPERVISOR_OPERATOR_CONFIRM_TOOL,
    SUPERVISOR_OPERATOR_CANCEL_TOOL,
    ...APP_READ_TOOLS,
  ]
  // 每日巡检只读（仅含只读状态查询）；自主唤醒额外开放会话续跑、待处理登记与停止，以及长期记忆管理（代答/审批仍需用户微信确认）。
  const SUPERVISOR_WAKEUP_TOOLS = [...SUPERVISOR_TOOLS, ...SUPERVISOR_WAKEUP_SESSION_TOOLS, SUPERVISOR_MEMORY_TOOL]
  const modelConfig = {
    provider: config.model?.provider?.trim() || '',
    model: config.model?.model?.trim() || '',
    reasoning: config.model?.reasoning?.trim() || '',
  }
  const rawDialogProvider = config.dialogModel?.provider?.trim() || ''
  const rawDialogModel = config.dialogModel?.model?.trim() || ''
  const dialogModelConfig = rawDialogProvider && rawDialogModel
    ? {
      provider: rawDialogProvider,
      model: rawDialogModel,
      reasoning: config.dialogModel?.reasoning?.trim() || '',
    }
    : { ...modelConfig }
  const memoryOptions: MemoryOptions = {
    sessionFactRetentionDays: Math.max(1, Math.trunc(Number(config.memory?.sessionFactRetentionDays ?? 90)) || 90),
    patternRetentionDays: Math.max(1, Math.trunc(Number(config.memory?.patternRetentionDays ?? 365)) || 365),
    maxInjectedEntries: Math.max(0, Math.trunc(Number(config.memory?.maxInjectedEntries ?? 20)) || 0),
  }
  const notifyChannels = config.report?.notifyChannels !== false
  function isPaused(): boolean {
    return store.state.controls?.paused === true
  }
  function notificationsMuted(): boolean {
    return store.state.controls?.notificationsMuted === true
  }
  function reportsEnabled(): boolean {
    return notifyChannels && !notificationsMuted()
  }
  async function updateRuntimeControls(patch: Partial<SupervisorRuntimeControls>): Promise<SupervisorRuntimeControls> {
    const next: Record<string, unknown> = { ...(store.state.controls ?? {}) }
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) delete next[key]
      else next[key] = value
    }
    if (Object.keys(next).length === 0) delete store.state.controls
    else store.state.controls = next as SupervisorRuntimeControls
    await store.save().catch(() => undefined)
    return store.state.controls ?? {}
  }
  const notifyMinSeverity: Severity = config.report?.notifyMinSeverity === 'info' || config.report?.notifyMinSeverity === 'error'
    ? config.report.notifyMinSeverity
    : 'warn'

  const memFile = memoryFile(paths.homeDir)
  const cwd = supervisorDir(paths.homeDir)
  // 本体目录按运行时 projectRoot 与自身目录标签识别，不写死本机绝对路径。
  const isSelfWorkspace = (dir: string): boolean => isSelfWorkspacePath(dir, paths.projectRoot)

  // 已知工作区路径：启动时轻量读取会话 meta（不解析事件、不做巡检），供对话点名目录使用。
  const knownWorkspaceMap = new Map<string, string>()
  function workspaceKey(path: string): string {
    return path.trim().replace(/[\\/]+$/u, '').replace(/\\/gu, '/').toLowerCase()
  }
  function rememberWorkspaces(paths: readonly string[]): void {
    for (const raw of paths) {
      const path = raw.trim()
      if (!path) continue
      knownWorkspaceMap.set(workspaceKey(path), path)
    }
  }
  function knownWorkspaces(): string[] {
    const result: string[] = []
    const seen = new Set<string>()
    const candidates = [
      ...(store.state.lastTopWorkspaces ?? []),
      ...[...knownWorkspaceMap.values()].sort((left, right) => left.localeCompare(right)),
    ]
    for (const path of candidates) {
      const key = workspaceKey(path)
      if (seen.has(key)) continue
      seen.add(key)
      result.push(path)
    }
    return result
  }
  try {
    rememberWorkspaces(await listWorkspacePaths(sessions, { excludeCwd: cwd }))
  } catch {
    // 会话目录不可读时不影响管家启动，已有的 Top 工作区仍会出现在列表里。
  }

  const OPERATOR_CONFIRM_TTL_MS = 30 * 60_000
  function prunePendingConfirmations(): PendingOperatorConfirmation[] {
    const list = store.state.pendingOperatorConfirmations ?? []
    const now = Date.now()
    const kept = list.filter((item) => {
      const ts = Date.parse(item.createdAt)
      return !Number.isFinite(ts) || now - ts <= OPERATOR_CONFIRM_TTL_MS
    })
    if (kept.length !== list.length) {
      store.state.pendingOperatorConfirmations = kept
      void store.save().catch(() => undefined)
    }
    return kept
  }
  const operatorHost: OperatorToolHost = {
    listPendingConfirmations: () => prunePendingConfirmations(),
    getPendingConfirmation: (confirmationId) => prunePendingConfirmations().find((item) => item.confirmationId === confirmationId),
    async addPendingConfirmation(entry) {
      const list = prunePendingConfirmations()
      if (!list.some((item) => item.confirmationId === entry.confirmationId)) list.push(entry)
      store.state.pendingOperatorConfirmations = list
      await store.save().catch(() => undefined)
    },
    async removePendingConfirmation(confirmationId) {
      store.state.pendingOperatorConfirmations = (store.state.pendingOperatorConfirmations ?? [])
        .filter((item) => item.confirmationId !== confirmationId)
      await store.save().catch(() => undefined)
    },
    isSelfWorkspace,
  }

  const SESSION_CONFIRM_TTL_MS = 30 * 60_000
  function pruneSessionConfirmations(): PendingSessionConfirmation[] {
    const list = store.state.pendingSessionConfirmations ?? []
    const now = Date.now()
    const questions = ctx.get<UserQuestionBroker>('questions')
    const approval = ctx.get<ApprovalBroker>('approval')
    const liveQuestions = questions
      ? new Set(questions.pending().map((item) => `${item.sessionId}|${item.id}`))
      : undefined
    const liveApprovals = approval
      ? new Set(approval.pending()
        .filter((item) => typeof item.sessionId === 'string' && item.sessionId !== '')
        .map((item) => `${item.sessionId}|${item.id}`))
      : undefined
    const kept = list.filter((item) => {
      const ts = Date.parse(item.createdAt)
      if (Number.isFinite(ts) && now - ts > SESSION_CONFIRM_TTL_MS) return false
      // 用户可能已经在界面里回答了提问/处理了审批：实时列表里没有的待确认项直接清掉。
      if (item.kind === 'question' && liveQuestions) return liveQuestions.has(`${item.sessionId}|${item.requestId}`)
      if (item.kind === 'approval' && liveApprovals) return liveApprovals.has(`${item.sessionId}|${item.requestId}`)
      return true
    })
    if (kept.length !== list.length) {
      store.state.pendingSessionConfirmations = kept
      void store.save().catch(() => undefined)
    }
    return kept
  }
  const sessionHost: SessionToolHost = {
    isAllowedWorkspace: (workspace) => knownWorkspaceMap.has(workspaceKey(workspace)),
    rememberWorkspace: (workspace) => rememberWorkspaces([workspace]),
    isSelfWorkspace,
    isReservedSession: (sessionId) => sessionId === SUPERVISOR_SESSION_ID || sessionId === SUPERVISOR_DIALOG_SESSION_ID,
    listSessionConfirmations: () => pruneSessionConfirmations(),
    getSessionConfirmation: (kind, sessionId, requestId) => pruneSessionConfirmations().find((item) => (
      item.kind === kind && item.sessionId === sessionId && item.requestId === requestId
    )),
    async addSessionConfirmation(entry) {
      const list = pruneSessionConfirmations()
      const index = list.findIndex((item) => item.confirmationId === entry.confirmationId)
      if (index >= 0) {
        // 保留首次创建时间，避免反复查看把待确认项无限续期。
        list[index] = { ...entry, createdAt: list[index]?.createdAt ?? entry.createdAt }
      } else {
        list.push(entry)
      }
      store.state.pendingSessionConfirmations = list
      await store.save().catch(() => undefined)
    },
    async removeSessionConfirmation(confirmationId) {
      store.state.pendingSessionConfirmations = (store.state.pendingSessionConfirmations ?? [])
        .filter((item) => item.confirmationId !== confirmationId)
      await store.save().catch(() => undefined)
    },
  }

  // 只读工作区探查工具：供巡检与对话按需核实文件/代码，不能修改或执行。
  registerSupervisorWorkspaceTools(ctx, tools, {
    isAllowedWorkspace: (workspace) => knownWorkspaceMap.has(workspaceKey(workspace)),
  })
  // 与 App Operator 对话的工具：代替用户输入消息；危险命令确认交给用户决定后再由管家点确认。
  registerSupervisorOperatorTools(ctx, tools, operatorHost)
  // 跨工作区会话控制与状态查询工具：微信对话开放全部；自主唤醒开放 send / pending / stop（状态查询全天可用）；每日巡检仅只读状态查询。
  registerSupervisorSessionTools(ctx, tools, sessionHost)
  // 长期记忆管理工具：查看/新增/修正/删除管家自己的记忆条目。
  registerSupervisorMemoryTool(ctx, tools, { file: memFile, options: memoryOptions })
  // token 用量/余额查询工具：转发系统「厂商用量」插件的查询结果，只读。
  registerSupervisorUsageTool(ctx, tools, rpc)

  // 通道注册表：其它插件（例如微信出口）通过它注册，管家按 id 广播，并接管入站消息。
  const channels = new Map<string, SupervisorChannel>()
  ctx.provide<SupervisorChannelRegistry>('supervisor-channels', {
    register(channel: SupervisorChannel): Disposable {
      if (!channel?.id) throw new Error('通道必须有 id')
      if (channels.has(channel.id)) throw new Error(`通道重复注册: ${channel.id}`)
      channels.set(channel.id, channel)
      const inbound = enabled ? channel.onInbound?.((message) => handleInboundMessage(message)) : undefined
      return {
        dispose() {
          inbound?.dispose()
          if (channels.get(channel.id) === channel) channels.delete(channel.id)
        },
      }
    },
    list: () => [...channels.values()],
  })

  // 对话专用只读工具：按用户点名的目标做定向扫描；普通会话与巡检会话都看不到它。
  ctx.effect(() => tools.register<{ workspace?: string; sessionId?: string; all?: boolean }>({
    name: SUPERVISOR_INSPECT_TOOL,
    description: '按需读取工作区或会话的当前事实（只读）。只在用户明确要求查看某个工作区/会话的现状或最新进展时调用；用户点名某个工作区时只传该 workspace，不要顺带扫描其它工作区；只有用户明确要求查看全部/整体工作区时才传 all=true。',
    parameters: {
      workspace: {
        type: 'string',
        description: '要查看的工作区完整路径（从对话上下文 knownWorkspaces 中匹配）；只查看这一个工作区',
      },
      sessionId: {
        type: 'string',
        description: '要查看的具体会话 id；只查看这一条会话',
      },
      all: {
        type: 'boolean',
        description: '仅在用户明确要求查看全部/整体工作区时传 true，执行 Top 工作区扫描；用户只看某个工作区时不要传',
      },
    },
    async execute(args) {
      const workspace = typeof args?.workspace === 'string' ? args.workspace.trim() : ''
      const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
      const all = args?.all === true
      if (!workspace && !sessionId && !all) {
        return failure('请指定要查看的工作区完整路径 workspace 或会话 sessionId；只有用户明确要求查看全部工作区时才传 all=true')
      }
      const pending = collectPendingSessionIds()
      const focus = workspace || sessionId
        ? {
          ...(workspace ? { workspace } : {}),
          ...(sessionId ? { sessionId } : {}),
        }
        : undefined
      const scan = await scanSessions(sessions, {
        topWorkspaces: topN,
        usageWindowDays,
        historyWindowDays,
        sessionIds,
        ...(focus ? { focus } : {}),
        excludeSessionId: SUPERVISOR_SESSION_ID,
        excludeCwd: cwd,
        lookbackHours,
        maxSessions,
        pendingApprovals: pending.approvals,
        pendingQuestions: pending.questions,
      })
      rememberWorkspaces([...scan.topWorkspaces.map((item) => item.workspace), ...scan.facts.map((fact) => fact.workspace)])
      const payload = {
        scope: focus ? 'focus' : 'all',
        ...(workspace ? { workspace } : {}),
        ...(sessionId ? { sessionId } : {}),
        topWorkspaces: scan.topWorkspaces,
        sessions: scan.facts,
      }
      logger.info(`管家按需查看：${sessionId ? `会话 ${sessionId}` : workspace || '全部 Top 工作区'}（候选 ${scan.facts.length}）`)
      return success(JSON.stringify(payload, null, 2), payload)
    },
  }))

  const SUPERVISOR_PRIVATE_TOOLS = new Set<string>([
    SUPERVISOR_INSPECT_TOOL,
    ...SUPERVISOR_WORKSPACE_TOOLS,
    SUPERVISOR_USAGE_TOOL,
    SUPERVISOR_MEMORY_TOOL,
    SUPERVISOR_SELF_CONTROL_TOOL,
    ...SUPERVISOR_SESSION_TOOLS,
    SUPERVISOR_OPERATOR_TOOL,
    SUPERVISOR_OPERATOR_CONFIRM_TOOL,
    SUPERVISOR_OPERATOR_CANCEL_TOOL,
    SUPERVISOR_WAKEUP_TOOL,
    SUPERVISOR_WAKEUP_CANCEL_TOOL,
  ])
  ctx.effect(() => hooks.projectRequest({
    name: 'supervisor',
    order: -100,
    project(input) {
      if (input.sessionId === SUPERVISOR_DIALOG_SESSION_ID || input.sessionId === SUPERVISOR_SESSION_ID) return
      if (!input.tools.some((tool) => SUPERVISOR_PRIVATE_TOOLS.has(tool.name))) return
      return { tools: input.tools.filter((tool) => !SUPERVISOR_PRIVATE_TOOLS.has(tool.name)) }
    },
  }))

  async function sessionWorkspacePath(sessionId: string): Promise<string | undefined> {
    const events = await sessions.read(sessionId).catch(() => [])
    const meta = events.find((event) => event.type === SESSION_EVENT.meta)?.data as { cwd?: unknown } | undefined
    return typeof meta?.cwd === 'string' && meta.cwd.trim() ? meta.cwd : undefined
  }

  async function scheduleTargetDenyReason(
    kind: string,
    sessionId: string | undefined,
    workspace: string | undefined,
    fallbackCwd: string,
  ): Promise<string | undefined> {
    if (kind === 'session') {
      if (!sessionId) return `定时任务缺少目标会话，${SELF_WORKSPACE_PROTECTED_REASON}（无法校验目标）`
      const ws = await sessionWorkspacePath(sessionId)
      if (ws && isSelfWorkspace(ws)) return `定时任务目标会话${SELF_WORKSPACE_PROTECTED_REASON}：${ws}`
      return undefined
    }
    if (kind === 'new_once' || kind === 'new') {
      const ws = workspace?.trim() || fallbackCwd
      if (ws && isSelfWorkspace(ws)) return `定时任务目标工作目录${SELF_WORKSPACE_PROTECTED_REASON}：${ws}`
      return undefined
    }
    return `未知的定时任务目标类型：${kind}`
  }

  // 本体目录保护：管家（巡检/对话）不能创建或修改任何投递到 Sigma Plus 本体目录的定时任务。
  ctx.effect(() => hooks.beforeTool({
    name: 'supervisor-self-workspace-guard',
    order: -100,
    async beforeTool(input) {
      if (input.sessionId !== SUPERVISOR_SESSION_ID && input.sessionId !== SUPERVISOR_DIALOG_SESSION_ID) return
      if (input.name !== 'schedule_create' && input.name !== 'schedule_edit') return
      const args = input.arguments
      const rawKind = typeof args.target_kind === 'string' && args.target_kind.trim() ? args.target_kind.trim() : undefined
      const argSessionId = typeof args.session_id === 'string' && args.session_id.trim() ? args.session_id.trim() : undefined
      const argCwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd.trim() : undefined
      if (input.name === 'schedule_create') {
        const kind = rawKind ?? 'session'
        const reason = await scheduleTargetDenyReason(kind, argSessionId ?? input.sessionId, argCwd, input.cwd)
        return reason ? { allow: false, reason } : undefined
      }
      const taskId = typeof args.id === 'string' ? args.id.trim() : ''
      let existing: { kind?: string; sessionId?: string; cwd?: string } | undefined
      if (taskId) {
        try {
          const page = await rpc.invoke('schedule', 'list', { limit: 500 }, ctx) as {
            items?: Array<{ id?: unknown; target?: { kind?: unknown; sessionId?: unknown; cwd?: unknown } }>
          }
          const target = (page.items ?? []).find((item) => item.id === taskId)?.target
          if (target && typeof target.kind === 'string') {
            existing = {
              kind: target.kind,
              ...(typeof target.sessionId === 'string' ? { sessionId: target.sessionId } : {}),
              ...(typeof target.cwd === 'string' ? { cwd: target.cwd } : {}),
            }
          }
        } catch {
          return { allow: false, reason: '无法读取定时任务原目标，不能确认是否涉及 Sigma Plus 本体目录，已拒绝修改' }
        }
      }
      let kind: string
      let sessionId: string | undefined
      let workspace: string | undefined
      if (rawKind !== undefined) {
        kind = rawKind
        const fallbackSession = existing?.kind === 'session' ? existing.sessionId : undefined
        const fallbackCwd = existing && existing.kind !== 'session' ? existing.cwd : undefined
        sessionId = argSessionId ?? fallbackSession ?? input.sessionId
        workspace = argCwd ?? fallbackCwd ?? input.cwd
      } else if (existing?.kind) {
        kind = existing.kind
        sessionId = existing.sessionId
        workspace = existing.cwd
      } else {
        // 无原任务信息且未改目标：交给 schedule 插件按“任务不存在”报错，不涉及本体目录控制。
        return undefined
      }
      const reason = await scheduleTargetDenyReason(kind, sessionId, workspace, input.cwd)
      return reason ? { allow: false, reason } : undefined
    },
  }))

  async function broadcast(message: SupervisorChannelMessage): Promise<{ sent: string[]; failed: Array<{ id: string; error: string }> }> {
    const sent: string[] = []
    const failed: Array<{ id: string; error: string }> = []
    for (const channel of channels.values()) {
      try {
        await channel.send(message)
        sent.push(channel.id)
      } catch (error) {
        const reason = errorMessage(error)
        failed.push({ id: channel.id, error: reason })
        logger.warn(`管家通道 ${channel.id} 推送失败: ${reason}`)
      }
    }
    if (channels.size === 0) logger.info('管家没有已注册的推送通道，本次总结未发出')
    if (failed.length > 0) {
      recordFailure('channel', `推送失败：${failed.map((item) => `${item.id}: ${item.error}`).join('；')}`)
    } else if (sent.length > 0) {
      // 本次所有通道都送达：之前的通道失败已成过去，清掉记录，
      // 否则前端会一直停在「管家遇到推送问题」（失败记录只由 recordFailure 写入，从无清理）。
      clearFailure('channel')
    }
    return { sent, failed }
  }

  async function sessionExists(id: string): Promise<boolean> {
    try {
      return (await sessions.read(id)).length > 0
    } catch {
      return false
    }
  }

  function collectPendingSessionIds(): { approvals: Set<string>; questions: Set<string> } {
    const approvals = new Set<string>()
    const questions = new Set<string>()
    const approval = ctx.get<ApprovalBroker>('approval')
    for (const request of approval?.pending() ?? []) {
      if (typeof request.sessionId === 'string' && request.sessionId) approvals.add(request.sessionId)
    }
    const question = ctx.get<UserQuestionBroker>('questions')
    for (const request of question?.pending() ?? []) {
      if (typeof request.sessionId === 'string' && request.sessionId) questions.add(request.sessionId)
    }
    return { approvals, questions }
  }

  let running = false
  let disposed = false
  let dialogChain: Promise<void> = Promise.resolve()

  type ActivityKind = 'inspection' | 'dialog'
  type ActivityPhase = 'thinking' | 'calling-tool'
  interface SupervisorActivity {
    kind: ActivityKind
    phase: ActivityPhase
    detail?: string
    toolName?: string
    startedAt: string
    updatedAt: string
  }
  const activities = new Map<ActivityKind, SupervisorActivity>()

  function setActivity(kind: ActivityKind, phase: ActivityPhase, info: { detail?: string; toolName?: string } = {}): void {
    const now = new Date().toISOString()
    const previous = activities.get(kind)
    activities.set(kind, {
      kind,
      phase,
      ...(info.detail ?? previous?.detail ? { detail: info.detail ?? previous?.detail } : {}),
      ...(info.toolName ? { toolName: info.toolName } : {}),
      startedAt: previous?.startedAt ?? now,
      updatedAt: now,
    })
  }

  function clearActivity(kind: ActivityKind): void {
    activities.delete(kind)
  }

  function currentActivity(): SupervisorActivity | undefined {
    let latest: SupervisorActivity | undefined
    for (const activity of activities.values()) {
      if (!latest || activity.updatedAt > latest.updatedAt) latest = activity
    }
    return latest ? { ...latest } : undefined
  }

  /** 监听 agent.run 事件，把“思考 / 调用工具”等瞬态实时暴露给顶栏状态。 */
  function observeActivity(kind: ActivityKind, event: SessionEvent): void {
    if (event.type === SESSION_EVENT.toolStart) {
      const data = event.data as { name?: unknown } | undefined
      const toolName = typeof data?.name === 'string' && data.name ? data.name : '工具'
      setActivity(kind, 'calling-tool', { toolName, detail: `调用工具 ${toolName}` })
      return
    }
    if (event.type === SESSION_EVENT.compactionStart) {
      setActivity(kind, 'thinking', { detail: '压缩上下文' })
      return
    }
    if (
      event.type === SESSION_EVENT.toolResult
      || event.type === SESSION_EVENT.turnStart
      || event.type === SESSION_EVENT.compactionEnd
      || event.type === SESSION_EVENT.message
    ) {
      setActivity(kind, 'thinking')
    }
  }

  function recordFailure(kind: 'inspection' | 'dialog' | 'channel', message: string): void {
    store.state.lastFailure = {
      at: new Date().toISOString(),
      kind,
      message: clip(message, 500),
    }
  }

  function clearFailure(kind: 'inspection' | 'dialog' | 'channel'): void {
    if (store.state.lastFailure?.kind === kind) delete store.state.lastFailure
  }

  /** 对话消息串行处理，保证同一用户的多条微信消息按到达顺序得到回复。 */
  function enqueueDialog<T>(task: () => Promise<T>): Promise<T> {
    const run = dialogChain.then(task, task)
    dialogChain = run.then(() => undefined, () => undefined)
    return run
  }

  function messageTextOf(content: unknown): string {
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

  /** 读取上一次巡检的判定结果，供管家在微信对话里回答“今天怎么样”之类的问题。 */
  async function loadLastInspectionContext(): Promise<Record<string, unknown> | undefined> {
    try {
      const events = await sessions.read(SUPERVISOR_SESSION_ID)
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index]
        if (!event || event.type !== 'message') continue
        const message = (event.data as { message?: { role?: unknown; content?: unknown } } | undefined)?.message
        if (message?.role !== 'assistant') continue
        const text = messageTextOf(message.content).trim()
        if (!text) continue
        try {
          const parsed = parseJudgeOutput(text)
          return {
            at: event.ts,
            summary: parsed.summary,
            workspaces: parsed.workspaces,
            findings: parsed.findings.map((finding) => ({
              sessionId: finding.sessionId,
              severity: finding.severity,
              category: finding.category,
              summary: finding.summary,
            })),
          }
        } catch {
          return { at: event.ts, text: clip(text, 1200) }
        }
      }
    } catch {
      // 会话不存在或不可读时忽略，不影响对话。
    }
    return undefined
  }

  function toDialogMemory(entry: import('./memory.ts').MemoryEntry): DialogMemoryItem {
    return {
      kind: entry.kind,
      ...(entry.scope.workspace ? { workspace: entry.scope.workspace } : {}),
      category: entry.category,
      severity: entry.severity,
      summary: entry.summary,
      seenCount: entry.seenCount,
      lastSeenAt: entry.lastSeenAt,
      confidence: entry.confidence,
    }
  }

  /** 管家对话：在独立的隐藏会话里用同一模型配置回复用户，不使用 JSON 契约。 */
  async function replyToUser(text: string): Promise<string> {
    if (!dialogModelConfig.provider || !dialogModelConfig.model) {
      throw new Error(
        `管家对话模型未配置完整（provider="${dialogModelConfig.provider}", model="${dialogModelConfig.model}"）；已停止本次对话，不会降级到默认模型`,
      )
    }
    await mkdir(cwd, { recursive: true })
    const nowDate = new Date()
    const allMemory = await loadMemory(memFile)
    const selectedMemory = selectMemoryForPrompt(allMemory, memoryOptions, store.state.lastTopWorkspaces ?? [], [])
    const lastInspection = await loadLastInspectionContext()
    const newSession = !(await sessionExists(SUPERVISOR_DIALOG_SESSION_ID))
    setActivity('dialog', 'thinking', { detail: '处理微信消息' })
    try {
      const result = await agent.run({
        prompt: buildDialogPrompt({
          now: formatLocalIso(nowDate),
          text,
          context: {
            lastRun: store.state.lastRun ?? null,
            lastTopWorkspaces: store.state.lastTopWorkspaces ?? [],
            pendingWakeUps: store.state.pendingWakeUps ?? [],
            ...(lastInspection ? { lastInspection } : {}),
            knownWorkspaces: knownWorkspaces(),
            pendingOperatorConfirmations: operatorHost.listPendingConfirmations(),
            pendingSessionConfirmations: sessionHost.listSessionConfirmations(),
            memory: selectedMemory.map(toDialogMemory),
          },
        }),
        ...(newSession
          ? { newSessionId: SUPERVISOR_DIALOG_SESSION_ID, system: SUPERVISOR_DIALOG_SYSTEM_PROMPT }
          : { sessionId: SUPERVISOR_DIALOG_SESSION_ID }),
        cwd,
        parentSessionId: SUPERVISOR_PARENT,
        depth: 0,
        // 对话会话开放按需只读查看、App Operator 对话与全部普通会话控制工具；日常巡检不开放会话控制，自主唤醒仅开放 send / pending。
        includeTools: [
          SUPERVISOR_INSPECT_TOOL,
          ...SUPERVISOR_WORKSPACE_TOOLS,
          SUPERVISOR_USAGE_TOOL,
          ...SUPERVISOR_SESSION_TOOLS,
          SUPERVISOR_MEMORY_TOOL,
          SUPERVISOR_SELF_CONTROL_TOOL,
          SUPERVISOR_OPERATOR_TOOL,
          SUPERVISOR_OPERATOR_CONFIRM_TOOL,
          SUPERVISOR_OPERATOR_CANCEL_TOOL,
          SUPERVISOR_WAKEUP_TOOL,
          SUPERVISOR_WAKEUP_CANCEL_TOOL,
          ...APP_READ_TOOLS,
        ],
        maxIterations,
        provider: dialogModelConfig.provider,
        model: dialogModelConfig.model,
        ...(dialogModelConfig.reasoning ? { reasoning: dialogModelConfig.reasoning } : {}),
        onEvent: (event) => observeActivity('dialog', event),
      })
      if (result.failure || result.stopReason === 'error') {
        const code = result.failure?.code ?? 'UNKNOWN'
        const detail = result.failure?.message ?? '模型未返回具体错误信息'
        const modelLabel = `${dialogModelConfig.provider}/${dialogModelConfig.model}${dialogModelConfig.reasoning ? `（思考档位 ${dialogModelConfig.reasoning}）` : ''}`
        throw new Error(`管家模型调用失败（${modelLabel}）：[${code}] ${detail}`)
      }
      clearFailure('dialog')
      await store.save().catch(() => undefined)
      return result.text.trim() || '（管家没有返回内容）'
    } finally {
      clearActivity('dialog')
    }
  }

  /** 微信等通道的入站消息处理器：返回要发回给用户的文本；异常也回给用户便于排查。 */
  /** 微信回复末尾固定追加下一次自主唤醒时间，由代码生成，避免模型编造或遗漏。 */
  function nextWakeUpFooter(): string {
    const pending = [...(store.state.pendingWakeUps ?? [])].sort((left, right) => left.at.localeCompare(right.at))
    const next = pending[0]
    if (!next) return '\n\n——\n下次唤醒：暂无安排'
    const when = formatLocalDateTime(next.at)
    const wait = formatWaitDuration(next.at)
    const reason = next.reason ? ` · ${clip(next.reason, 80)}` : ''
    const extra = pending.length > 1 ? `（队列共 ${pending.length} 个）` : ''
    const pausedNote = isPaused() ? '（自动调度已暂停）' : ''
    return `\n\n——\n下次唤醒：${when}${wait ? `（${wait}）` : ''}${reason}${extra}${pausedNote}`
  }

  async function handleInboundMessage(inbound: SupervisorInboundMessage): Promise<string | void> {
    const text = (inbound.text ?? '').trim()
    if (!text) return
    try {
      const reply = await enqueueDialog(() => replyToUser(text))
      return `${reply}${nextWakeUpFooter()}`
    } catch (error) {
      const message = errorMessage(error)
      if (disposed) {
        // 内核重载会卸载插件并中断在途调用，这不是模型故障，不污染状态与用户提示。
        logger.info('管家对话因内核重载被中断')
        return
      }
      logger.warn(`管家对话失败：${message}`)
      recordFailure('dialog', message)
      await store.save().catch(() => undefined)
      return `管家暂时无法回复（不会降级到其他模型）：${message}${nextWakeUpFooter()}`
    }
  }

  /** 清理被消费的唤醒，返回清理后的列表。 */
  function removeWakeUp(consumed: WakeUpEntry): WakeUpEntry[] {
    const remaining = (store.state.pendingWakeUps ?? []).filter((item) => !(
      item.at === consumed.at && item.reason === consumed.reason
    ))
    store.state.pendingWakeUps = remaining
    return remaining
  }

  function wakeTargetKey(item: { workspace?: string; sessionId?: string }): string {
    return `${item.sessionId ?? ''}|${(item.workspace ?? '').replace(/\\/gu, '/').toLowerCase()}`
  }

  function wakeWorkspaceKey(value: string | undefined): string {
    return (value ?? '').trim().replace(/[\\/]+$/u, '').replace(/\\/gu, '/').toLowerCase()
  }

  /** 校验并持久化管家自己的未来唤醒（巡检 wakeUps 输出与对话工具共用）。 */
  async function scheduleWakeUps(
    proposals: ReadonlyArray<{ at?: string; reason?: string; workspace?: string; sessionId?: string }>,
    workspaceBySession?: ReadonlyMap<string, string>,
  ): Promise<{ scheduled: WakeUpEntry[]; rejected: string[] }> {
    const nowMs = Date.now()
    const scheduled: WakeUpEntry[] = []
    const rejected: string[] = []
    const existingWakeUps = store.state.pendingWakeUps ?? []
    for (const proposal of proposals) {
      const ts = proposal.at ? Date.parse(proposal.at) : Number.NaN
      if (!Number.isFinite(ts)) {
        rejected.push('时间格式不合法：at 必须是带时区的 ISO 8601')
        continue
      }
      if (ts <= nowMs + 60_000) {
        rejected.push('唤醒时间必须晚于当前时间至少 60 秒')
        continue
      }
      if (ts > nowMs + WAKE_UP_HORIZON_MS) {
        rejected.push('唤醒时间不能超过未来 7 天')
        continue
      }
      const sessionId = proposal.sessionId?.trim() || undefined
      const workspace = proposal.workspace?.trim()
        || (sessionId ? workspaceBySession?.get(sessionId) : undefined)
      const key = wakeTargetKey({ ...(workspace ? { workspace } : {}), ...(sessionId ? { sessionId } : {}) })
      const sameTarget = (item: WakeUpEntry): boolean => wakeTargetKey(item) === key
      if (existingWakeUps.some((item) => Math.abs(Date.parse(item.at) - ts) < 60_000 && sameTarget(item))) {
        rejected.push('已有相同目标在相近时间的待执行唤醒')
        continue
      }
      if (scheduled.some((item) => Math.abs(Date.parse(item.at) - ts) < 60_000 && sameTarget(item))) {
        rejected.push('本次重复的相同目标唤醒')
        continue
      }
      scheduled.push({
        id: randomUUID(),
        at: new Date(ts).toISOString(),
        reason: proposal.reason ?? '管家自主唤醒',
        ...(workspace ? { workspace } : {}),
        ...(sessionId ? { sessionId } : {}),
        createdAt: new Date(nowMs).toISOString(),
      })
    }
    if (scheduled.length > 0) {
      const capacity = Math.max(0, MAX_WAKE_UPS - existingWakeUps.length)
      const accepted = scheduled.slice(0, capacity)
      for (const _dropped of scheduled.slice(capacity)) rejected.push(`自主唤醒队列已满（上限 ${MAX_WAKE_UPS}）`)
      if (accepted.length > 0) {
        store.state.pendingWakeUps = [...existingWakeUps, ...accepted]
          .sort((left, right) => left.at.localeCompare(right.at))
          .slice(0, MAX_WAKE_UPS)
        await store.save().catch(() => undefined)
        logger.info(`管家安排了 ${accepted.length} 次自主唤醒`)
        arm()
      }
      return { scheduled: accepted, rejected }
    }
    return { scheduled, rejected }
  }

  ctx.effect(() => tools.register<{ at?: string; afterSeconds?: number; reason: string; workspace?: string; sessionId?: string }>({
    name: SUPERVISOR_WAKEUP_TOOL,
    description: '安排管家自己在未来某个时间再巡检/复核一次（只用于管家自己后续跟进任务，不是给用户设置提醒/日程）。用于 Operator 任务已提交异步执行、仍在进行、等待结果、发送超时或需要过一会再看进展时；也可在用户要求“过一会再看”时使用。到点时管家会以 reason 为复核目标做定向复核并直接汇报复核结果；若不带 workspace/sessionId，会退化为 Top 工作区全量巡检并失去定向性，因此应尽量带上目标。可指定 workspace 和/或 sessionId 做定向复核（App Operator 会话用 sessionId=app-<appId>）。',
    parameters: {
      at: { type: 'string', description: '带时区的 ISO 8601 时间（如 2026-12-18T22:30:00+08:00）；与 afterSeconds 二选一' },
      afterSeconds: { type: 'integer', description: '多少秒后唤醒（60~604800）；与 at 二选一' },
      reason: { type: 'string', required: true, description: '为什么需要未来再查看：写清到点要确认的具体问题与期望结果（例如“确认会话 X 是否给出 OFC 董事名单结论”），不要只写“再看看进展”' },
      workspace: { type: 'string', description: '可选但建议：定向复核的工作区完整路径' },
      sessionId: { type: 'string', description: '可选但建议：定向复核的会话 id（App Operator 为 app-<appId>）' },
    },
    async execute(args) {
      try {
        const reason = typeof args?.reason === 'string' ? args.reason.trim() : ''
        if (!reason) return failure('缺少 reason（为什么需要未来再查看）')
        const at = typeof args?.at === 'string' ? args.at.trim() : ''
        const afterSeconds = typeof args?.afterSeconds === 'number' && Number.isFinite(args.afterSeconds)
          ? Math.trunc(args.afterSeconds)
          : undefined
        if (!at && afterSeconds === undefined) return failure('需要提供 at（带时区 ISO 时间）或 afterSeconds（秒）')
        const ts = at ? Date.parse(at) : Date.now() + (afterSeconds ?? 0) * 1000
        if (!Number.isFinite(ts)) return failure('时间格式不合法：at 必须是带时区的 ISO 8601')
        const outcome = await scheduleWakeUps([{
          at: new Date(ts).toISOString(),
          reason,
          ...(typeof args?.workspace === 'string' && args.workspace.trim() ? { workspace: args.workspace.trim() } : {}),
          ...(typeof args?.sessionId === 'string' && args.sessionId.trim() ? { sessionId: args.sessionId.trim() } : {}),
        }])
        if (outcome.scheduled.length === 0) {
          return failure(outcome.rejected[0] ?? '未能安排唤醒')
        }
        const payload = {
          ok: true,
          scheduled: outcome.scheduled[0],
          pendingWakeUps: store.state.pendingWakeUps ?? [],
        }
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{ id?: string; at?: string; sessionId?: string; workspace?: string; all?: boolean }>({
    name: SUPERVISOR_WAKEUP_CANCEL_TOOL,
    description: '取消管家自己已安排的待执行唤醒（不是取消面向用户的提醒，也不是控制普通会话）。可按 id、at（±60 秒内）、sessionId、workspace 匹配（多个条件同时满足才匹配），或用 all=true 取消全部待执行唤醒。用户表示不用再跟进、任务已完成/取消，或旧的复核唤醒已无意义时使用；先看 pendingWakeUps 上下文或先查询确认目标，取消后以返回的 remaining 为准，不得声称取消了不存在的唤醒。',
    parameters: {
      id: { type: 'string', description: '待执行唤醒的 id（来自 pendingWakeUps / 创建时返回的 scheduled.id）' },
      at: { type: 'string', description: '待执行唤醒的时间（带时区 ISO 8601，±60 秒内匹配）' },
      sessionId: { type: 'string', description: '只取消该会话目标的待执行唤醒' },
      workspace: { type: 'string', description: '只取消该工作区目标的待执行唤醒' },
      all: { type: 'boolean', description: 'true 表示取消全部待执行唤醒' },
    },
    async execute(args) {
      try {
        const all = args?.all === true
        const id = typeof args?.id === 'string' ? args.id.trim() : ''
        const atText = typeof args?.at === 'string' ? args.at.trim() : ''
        const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
        const workspace = typeof args?.workspace === 'string' ? args.workspace.trim() : ''
        if (!all && !id && !atText && !sessionId && !workspace) {
          return failure('需要提供 id、at、sessionId、workspace 之一，或 all=true 取消全部待执行唤醒')
        }
        const atMs = atText ? Date.parse(atText) : undefined
        if (atText && (atMs === undefined || !Number.isFinite(atMs))) {
          return failure('at 时间格式不合法：必须是带时区的 ISO 8601')
        }
        const wantedWorkspace = wakeWorkspaceKey(workspace)
        const matches = (item: WakeUpEntry): boolean => {
          if (all) return true
          if (id && item.id !== id) return false
          if (atMs !== undefined) {
            const ts = Date.parse(item.at)
            if (!Number.isFinite(ts) || Math.abs(ts - atMs) > 60_000) return false
          }
          if (sessionId && item.sessionId !== sessionId) return false
          if (workspace && wakeWorkspaceKey(item.workspace) !== wantedWorkspace) return false
          return true
        }
        const pending = store.state.pendingWakeUps ?? []
        const cancelled = pending.filter(matches)
        if (cancelled.length === 0) return failure('没有找到匹配的待执行唤醒')
        const remaining = pending.filter((item) => !matches(item))
        store.state.pendingWakeUps = remaining
        await store.save().catch(() => undefined)
        logger.info(`管家取消了 ${cancelled.length} 次自主唤醒`)
        arm()
        const payload = { ok: true, cancelled, remaining }
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{ action: string; dailyAt?: string }>({
    name: SUPERVISOR_SELF_CONTROL_TOOL,
    description: '控制管家自身的运行方式（不是控制普通会话，也不是给用户设提醒）：action=status 查看自身状态；pause 暂停每日自动巡检与自主唤醒（手动巡检与微信对话不受影响，正在进行的巡检不打断）；resume 恢复自动调度（暂停期间错过的唤醒会跳过，不补跑）；set_daily_at 调整每日自动巡检时刻（dailyAt 为 HH:mm，运行时覆盖设置中的默认值）；mute 静默模式（停止自动推送巡检总结与失败通知，调度仍运行）；unmute 恢复推送。仅在用户明确要求暂停/恢复/修改巡检时间/静默/恢复推送，或询问自身运行状态时使用；不要把调整巡检时间说成给用户设置提醒。',
    parameters: {
      action: { type: 'string', required: true, description: 'status | pause | resume | set_daily_at | mute | unmute' },
      dailyAt: { type: 'string', description: 'action=set_daily_at 时必填：本地时间 HH:mm（例如 22:30）' },
    },
    async execute(args) {
      try {
        const action = typeof args?.action === 'string' ? args.action.trim() : ''
        if (!action) return failure('缺少 action（status | pause | resume | set_daily_at | mute | unmute）')
        const snapshot = (): Record<string, unknown> => ({
          enabled,
          paused: isPaused(),
          dailyAt: daily.label,
          nextRun: store.state.nextRun ?? null,
          notificationsConfigured: notifyChannels,
          notificationsMuted: notificationsMuted(),
          notificationsEnabled: reportsEnabled(),
          running,
          pendingWakeUps: (store.state.pendingWakeUps ?? []).length,
        })

        if (action === 'status') {
          const payload = { ok: true, action, ...snapshot() }
          const text = [
            `管家自身状态：启用=${enabled ? '是' : '否'}，暂停=${isPaused() ? '是' : '否'}，每日巡检=${daily.label}，下次巡检=${store.state.nextRun ?? '未安排'}`,
            `推送配置=${notifyChannels ? '开启' : '关闭'}，静默模式=${notificationsMuted() ? '开启' : '关闭'}，待执行唤醒=${(store.state.pendingWakeUps ?? []).length} 个`,
          ].join('\n')
          return success(text, payload)
        }

        if (action === 'pause') {
          await updateRuntimeControls({ paused: true })
          if (timer) {
            clearTimeout(timer)
            timer = undefined
          }
          logger.info('管家已暂停自动巡检与自主唤醒')
          const payload = { ok: true, action, ...snapshot(), note: '已暂停自动巡检与自主唤醒；正在进行的巡检不会被打断；已排队的唤醒保留到恢复时再处理。' }
          return success(JSON.stringify(payload, null, 2), payload)
        }

        if (action === 'resume') {
          if (!enabled) return failure('管家插件当前已禁用（enabled=false），无法恢复自动调度')
          const wasPaused = isPaused()
          let skippedWakeUps = 0
          if (wasPaused) {
            const pending = store.state.pendingWakeUps ?? []
            const missed = pending.filter((item) => {
              const ts = Date.parse(item.at)
              return Number.isFinite(ts) && ts <= Date.now()
            })
            skippedWakeUps = missed.length
            if (missed.length > 0) {
              store.state.pendingWakeUps = pending.filter((item) => !missed.includes(item))
              logger.info(`管家恢复时跳过了 ${missed.length} 个暂停期间错过的自主唤醒`)
            }
          }
          await updateRuntimeControls({ paused: undefined })
          if (wasPaused) {
            store.state.nextRun = nextDailyOccurrence(new Date(), daily.hour, daily.minute).toISOString()
            await store.save().catch(() => undefined)
          }
          arm()
          logger.info('管家已恢复自动巡检与自主唤醒')
          const payload = { ok: true, action, skippedWakeUps, ...snapshot() }
          return success(JSON.stringify(payload, null, 2), payload)
        }

        if (action === 'set_daily_at') {
          const text = typeof args?.dailyAt === 'string' ? args.dailyAt.trim() : ''
          const match = /^([01]?\d|2[0-3]):([0-5]\d)$/u.exec(text)
          if (!match) return failure('action=set_daily_at 需要 dailyAt，格式为 HH:mm（例如 22:30）')
          const hour = Number(match[1])
          const minute = Number(match[2])
          daily = { hour, minute, label: `${pad(hour)}:${pad(minute)}` }
          store.state.nextRun = nextDailyOccurrence(new Date(), hour, minute).toISOString()
          await updateRuntimeControls({ dailyAt: daily.label })
          arm()
          logger.info(`管家每日自动巡检时刻已调整为 ${daily.label}`)
          const payload = { ok: true, action, ...snapshot(), note: '已调整每日自动巡检时刻（运行时覆盖设置中的默认值）；不是给用户设置提醒。' }
          return success(JSON.stringify(payload, null, 2), payload)
        }

        if (action === 'mute') {
          await updateRuntimeControls({ notificationsMuted: true })
          logger.info('管家已开启静默模式')
          const payload = { ok: true, action, ...snapshot(), note: '静默模式已开启：自动巡检与失败通知不再推送到通道，调度仍照常运行。' }
          return success(JSON.stringify(payload, null, 2), payload)
        }

        if (action === 'unmute') {
          await updateRuntimeControls({ notificationsMuted: undefined })
          logger.info('管家已关闭静默模式')
          const payload = { ok: true, action, ...snapshot(), note: '静默模式已关闭，推送恢复。' }
          return success(JSON.stringify(payload, null, 2), payload)
        }

        return failure(`未知 action：${action}（支持 status | pause | resume | set_daily_at | mute | unmute）`)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  function arm(): void {
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
    if (!enabled || isPaused()) return
    const times: number[] = []
    if (store.state.nextRun) {
      const ts = Date.parse(store.state.nextRun)
      if (Number.isFinite(ts)) times.push(ts)
    }
    for (const item of store.state.pendingWakeUps ?? []) {
      const ts = Date.parse(item.at)
      if (Number.isFinite(ts)) times.push(ts)
    }
    const next = times.length > 0 ? Math.min(...times) : Date.now() + 3600 * 1000
    const delay = Math.max(3_000, next - Date.now())
    timer = setTimeout(() => { void onTimer() }, delay)
  }

  async function onTimer(): Promise<void> {
    if (isPaused()) return
    if (running) { arm(); return }
    const nowMs = Date.now()
    const pending = store.state.pendingWakeUps ?? []
    const dueWake = pending.find((item) => {
      const ts = Date.parse(item.at)
      return Number.isFinite(ts) && ts <= nowMs + 2_000
    })
    try {
      if (dueWake) {
        logger.info(`管家自主唤醒触发：${dueWake.reason}`)
        await runInspection('self', dueWake)
      } else {
        await runInspection('schedule')
      }
    } catch (error) {
      logger.warn(`定时巡检异常：${errorMessage(error)}`)
    } finally {
      if (!store.state.nextRun || Date.parse(store.state.nextRun) <= Date.now()) {
        store.state.nextRun = nextDailyOccurrence(new Date(), daily.hour, daily.minute).toISOString()
      }
      await store.save().catch(() => undefined)
      arm()
    }
  }

  async function runInspection(trigger: string, wakeUp?: WakeUpEntry): Promise<SupervisorRunRecord> {
    if (running) throw new Error('管家巡检正在进行中')
    running = true
    setActivity('inspection', 'thinking', { detail: '巡检' })
    const startedAt = Date.now()
    const atDate = new Date(startedAt)
    const at = atDate.toISOString()

    try {
      await mkdir(cwd, { recursive: true })
      if (wakeUp) {
        removeWakeUp(wakeUp)
        await store.save()
      }
      // 定向唤醒：只复核指定工作区/会话，不跑 Top5 全量巡检。
      const wakeFocus = wakeUp && (wakeUp.sessionId || wakeUp.workspace)
        ? {
          ...(wakeUp.workspace ? { workspace: wakeUp.workspace } : {}),
          ...(wakeUp.sessionId ? { sessionId: wakeUp.sessionId } : {}),
        }
        : undefined
      const pending = collectPendingSessionIds()
      const scan = await scanSessions(sessions, {
        topWorkspaces: topN,
        usageWindowDays,
        historyWindowDays,
        sessionIds,
        ...(wakeFocus ? { focus: wakeFocus } : {}),
        excludeSessionId: SUPERVISOR_SESSION_ID,
        excludeCwd: cwd,
        lookbackHours,
        maxSessions,
        pendingApprovals: pending.approvals,
        pendingQuestions: pending.questions,
      })
      const topWorkspacePaths = scan.topWorkspaces.map((item) => item.workspace)
      rememberWorkspaces([...topWorkspacePaths, ...scan.facts.map((fact) => fact.workspace)])
      store.state.lastTopWorkspaces = topWorkspacePaths

      const allMemory = await loadMemory(memFile)
      const memorySessionIds = wakeFocus ? (wakeFocus.sessionId ? [wakeFocus.sessionId] : []) : sessionIds
      const injectedMemory = selectMemoryForPrompt(allMemory, memoryOptions, topWorkspacePaths, memorySessionIds)

      let judge: JudgeOutput = { findings: [], uncertain: [], workspaces: [], summary: '', wakeUps: [], memoryProposals: [] }
      let parseNote: string | undefined

      if (scan.facts.length > 0) {
        if (!modelConfig.provider || !modelConfig.model) {
          throw new Error(
            `管家模型未配置完整（provider="${modelConfig.provider}", model="${modelConfig.model}"）；已停止本次巡检，不会降级到默认模型`,
          )
        }
        const modelLabel = `${modelConfig.provider}/${modelConfig.model}${modelConfig.reasoning ? `（思考档位 ${modelConfig.reasoning}）` : ''}`
        const newSession = !(await sessionExists(SUPERVISOR_SESSION_ID))
        const result = await agent.run({
          prompt: buildJudgePrompt({
            now: formatLocalIso(atDate),
            topWorkspaces: scan.topWorkspaces.map((item) => ({
              workspace: item.workspace,
              turns: item.turns,
              historyTurns: item.historyTurns,
              sessions: item.sessions,
              ...(item.lastActivityAt ? { lastActivityAt: item.lastActivityAt } : {}),
            })),
            facts: scan.facts,
            memory: injectedMemory,
            pendingOperatorConfirmations: operatorHost.listPendingConfirmations(),
            pendingWakeUps: store.state.pendingWakeUps ?? [],
            ...(wakeUp ? { pendingSessionConfirmations: sessionHost.listSessionConfirmations() } : {}),
            ...(wakeUp ? { wakeReason: wakeUp.reason } : {}),
            ...(wakeFocus ? { wakeTarget: wakeFocus } : {}),
          }),
          ...(newSession
            ? { newSessionId: SUPERVISOR_SESSION_ID, system: SUPERVISOR_SYSTEM_PROMPT }
            : { sessionId: SUPERVISOR_SESSION_ID }),
          cwd,
          parentSessionId: SUPERVISOR_PARENT,
          depth: 0,
          includeTools: wakeUp ? SUPERVISOR_WAKEUP_TOOLS : SUPERVISOR_TOOLS,
          maxIterations,
          ...(modelConfig.provider ? { provider: modelConfig.provider } : {}),
          ...(modelConfig.model ? { model: modelConfig.model } : {}),
          ...(modelConfig.reasoning ? { reasoning: modelConfig.reasoning } : {}),
          onEvent: (event) => observeActivity('inspection', event),
        })
        if (result.failure || result.stopReason === 'error') {
          const code = result.failure?.code ?? 'UNKNOWN'
          const detail = result.failure?.message ?? '模型未返回具体错误信息'
          throw new Error(`管家模型调用失败（${modelLabel}）：[${code}] ${detail}`)
        }
        try {
          judge = parseJudgeOutput(result.text)
        } catch (error) {
          parseNote = `管家输出无法解析为 JSON：${errorMessage(error)}`
          logger.warn(parseNote)
          judge = {
            findings: [],
            uncertain: [],
            workspaces: [],
            summary: result.text.trim() || '（管家未返回可解析内容）',
            wakeUps: [],
            memoryProposals: [],
          }
        }
      } else {
        judge = {
          findings: [],
          uncertain: [],
          workspaces: [],
          summary: wakeFocus
            ? `本次定向复核（${wakeFocus.sessionId ?? wakeFocus.workspace ?? '未知目标'}）未找到可巡检的会话记录。`
            : topWorkspacePaths.length === 0
              ? '最近没有活跃工作区，本次无需巡检。'
              : `已查看 Top ${topWorkspacePaths.length} 工作区，近期没有可巡检的会话活动。`,
          wakeUps: [],
          memoryProposals: [],
        }
      }

      const allowedSessionIds = new Set(scan.facts.map((fact) => fact.sessionId))
      // 无证据的判定直接丢弃：宁可漏报，也不把猜测当成结论推送。
      const withoutEvidence = judge.findings.filter((finding) => finding.evidence.length === 0)
      if (withoutEvidence.length > 0) {
        logger.warn(`管家丢弃了 ${withoutEvidence.length} 条没有 evidence 的判定`)
      }
      const findings = judge.findings.filter((finding) => (
        finding.evidence.length > 0 && (finding.sessionId === '' || allowedSessionIds.has(finding.sessionId))
      ))

      const workspaceBySession = new Map(scan.facts.map((fact) => [fact.sessionId, fact.workspace]))
      // 长期记忆同样只接收带证据的提案，避免把无依据推测沉淀为长期事实。
      const groundedProposals = judge.memoryProposals.filter((proposal) => (
        Array.isArray(proposal.evidence) && proposal.evidence.length > 0
      ))
      if (groundedProposals.length !== judge.memoryProposals.length) {
        logger.warn(`管家丢弃了 ${judge.memoryProposals.length - groundedProposals.length} 条没有 evidence 的记忆提案`)
      }
      const memoryApplied = applyMemoryProposals(allMemory, groundedProposals, workspaceBySession)
      const pruned = pruneMemory(memoryApplied.entries, memoryOptions)
      if (memoryApplied.changed > 0 || pruned.length !== allMemory.length) {
        await saveMemory(memFile, pruned)
      }

      // 管家自主唤醒：校验时间范围与数量，写入 pendingWakeUps。
      // 带 workspace/sessionId 的为定向复核；空目标为 Top5 全量巡检。
      const { scheduled } = await scheduleWakeUps(judge.wakeUps, workspaceBySession)

      const baseSummary = judge.summary
        || (findings.length > 0
          ? `本次巡检发现 ${findings.length} 项需关注的问题。`
          : '本次巡检未发现需要关注的问题。')
      // 自主唤醒的汇报以复核目标为准：先确定性标注复核对象，定向复核不再追加全量工作区总结。
      const wakeHeader = wakeUp
        ? [`**复核目标**：${wakeUp.reason}${wakeFocus?.sessionId ? `（会话 ${wakeFocus.sessionId}）` : wakeFocus?.workspace ? `（${wakeFocus.workspace}）` : ''}`]
        : []
      const summary = wakeFocus ? baseSummary : renderReport(baseSummary, scan.topWorkspaces, judge.workspaces)
      const markdown = wakeHeader.length > 0 ? [...wakeHeader, summary].join('\n\n') : summary
      const highest = highestSeverity(findings)
      const notifyWorthy = highest !== undefined && SEVERITY_RANK[highest] >= SEVERITY_RANK[notifyMinSeverity]
      const kind: 'alert' | 'daily' = notifyWorthy ? 'alert' : 'daily'
      const title = wakeFocus
        ? (notifyWorthy ? `Sigma 管家复核：发现 ${findings.length} 项需关注` : 'Sigma 管家复核')
        : notifyWorthy
          ? `Sigma 管家：发现 ${findings.length} 项需关注`
          : 'Sigma 管家日报'
      if (reportsEnabled()) {
        await broadcast({
          kind,
          ...(highest ? { severity: highest } : {}),
          title,
          markdown,
          at,
        })
      }

      const record: SupervisorRunRecord = {
        at,
        ok: parseNote === undefined,
        trigger,
        candidates: scan.facts.length,
        findings: findings.length,
        ...(highest ? { highestSeverity: highest } : {}),
        ...(modelConfig.provider || modelConfig.model
          ? { model: { ...(modelConfig.provider ? { provider: modelConfig.provider } : {}), ...(modelConfig.model ? { model: modelConfig.model } : {}) } }
          : {}),
        summaryPreview: clip(summary, 160),
        topWorkspaces: topWorkspacePaths,
        ...(wakeFocus ? { focus: wakeFocus } : {}),
        ...(scheduled.length > 0 ? { wakeUpsScheduled: scheduled.length } : {}),
        ...(parseNote ? { error: parseNote } : {}),
      }
      store.state.lastRun = record
      clearFailure('inspection')
      store.state.nextRun = nextDailyOccurrence(new Date(), daily.hour, daily.minute).toISOString()
      await store.save()
      logger.info(`管家巡检完成：候选 ${scan.facts.length}，发现 ${findings.length}，${kind === 'alert' ? '已报警' : wakeFocus ? '已发复核总结' : '已发日常总结'}`)
      return record
    } catch (error) {
      const message = errorMessage(error)
      if (disposed) {
        // 用户保存配置触发内核重载时会卸载本插件并中断在途巡检；
        // 这不是模型不可用，不能记录成失败或推送错误通知。
        logger.info('管家巡检因内核重载被中断，不记录为失败')
        return {
          at,
          ok: false,
          trigger,
          candidates: 0,
          findings: 0,
          error: '内核重载已中断本次巡检',
        }
      }
      logger.warn(`管家巡检失败：${message}`)
      const record: SupervisorRunRecord = {
        at,
        ok: false,
        trigger,
        candidates: 0,
        findings: 0,
        error: message,
      }
      const modelLabel = `${modelConfig.provider || '未配置'}/${modelConfig.model || '未配置'}${modelConfig.reasoning ? `（思考档位 ${modelConfig.reasoning}）` : ''}`
      // 模型不可用/断连时不做任何降级，直接把错误通过通道发给用户去排查（静默模式下不推送）。
      if (reportsEnabled()) {
        await broadcast({
          kind: 'alert',
          severity: 'error',
          title: 'Sigma 管家巡检失败',
          markdown: [
            '本次巡检未完成，**不会降级到其他模型**。',
            '',
            `- 时间：${formatLocalIso(new Date())}`,
            `- 模型：${modelLabel}`,
            `- 错误：${message}`,
            '',
            '请检查模型服务连通性、配置或凭证后处理；等待下一次巡检或重启后再次尝试。',
          ].join('\n'),
          at,
        }).catch(() => undefined)
      }
      store.state.lastRun = record
      recordFailure('inspection', message)
      // 失败后 1 小时重试（不越过下一次每日巡检）。
      const nextDaily = nextDailyOccurrence(new Date(), daily.hour, daily.minute).getTime()
      store.state.nextRun = new Date(Math.min(nextDaily, Date.now() + 3600 * 1000)).toISOString()
      await store.save().catch(() => undefined)
      return record
    } finally {
      running = false
      clearActivity('inspection')
    }
  }

  let timer: ReturnType<typeof setTimeout> | undefined

  ctx.effect(() => () => {
    disposed = true
    if (timer) clearTimeout(timer)
    timer = undefined
  })

  ctx.effect(() => rpc.register(ctx, 'run', {
    description: '立即执行一次管家巡检并推送总结',
    async execute(): Promise<SupervisorRunRecord> {
      return runInspection('manual')
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'status', {
    description: '查看管家状态、上次巡检结果、动态 Top 工作区与自主唤醒队列',
    async execute(): Promise<Record<string, unknown>> {
      const lastRun = store.state.lastRun
      let memoryCount = 0
      try {
        memoryCount = (await loadMemory(memFile)).length
      } catch {
        memoryCount = 0
      }
      const activity = currentActivity()
      return {
        enabled,
        running,
        activity: activity ?? null,
        lastFailure: store.state.lastFailure ?? null,
        pendingOperatorConfirmations: operatorHost.listPendingConfirmations(),
        pendingSessionConfirmations: sessionHost.listSessionConfirmations(),
        paused: isPaused(),
        notificationsMuted: notificationsMuted(),
        notificationsEnabled: reportsEnabled(),
        runtimeControls: store.state.controls ?? {},
        dailyAt: daily.label,
        nextRun: store.state.nextRun,
        pendingWakeUps: store.state.pendingWakeUps ?? [],
        sessionId: SUPERVISOR_SESSION_ID,
        dialogSessionId: SUPERVISOR_DIALOG_SESSION_ID,
        channels: [...channels.keys()],
        model: modelConfig,
        dialogModel: dialogModelConfig,
        memoryCount,
        lastRun: lastRun ?? null,
        lastTopWorkspaces: store.state.lastTopWorkspaces ?? [],
        topWorkspaces: topN,
        usageWindowDays,
        historyWindowDays,
      }
    },
  }))

  if (enabled) {
    const now = new Date()
    // 进程关闭期间错过的巡检直接跳过，等下一次巡检，不在启动时补跑。
    const staleNext = store.state.nextRun ? Date.parse(store.state.nextRun) : Number.NaN
    if (Number.isFinite(staleNext) && staleNext <= now.getTime()) {
      logger.info('管家跳过了进程关闭期间错过的巡检，等待下一次巡检')
    }
    const pendingWakeUps = store.state.pendingWakeUps ?? []
    const missedWakeUps = pendingWakeUps.filter((item) => {
      const ts = Date.parse(item.at)
      return Number.isFinite(ts) && ts <= now.getTime()
    })
    if (missedWakeUps.length > 0) {
      store.state.pendingWakeUps = pendingWakeUps.filter((item) => !missedWakeUps.includes(item))
      logger.info(`管家跳过了 ${missedWakeUps.length} 个进程关闭期间错过的自主唤醒，等待下一次巡检`)
    }
    // 系统提示词只在新建会话时注入；提示词变化时重建隐藏会话，避免沿用旧提示词。
    const promptHash = createHash('sha256').update(SUPERVISOR_SYSTEM_PROMPT).digest('hex')
    if ((await sessionExists(SUPERVISOR_SESSION_ID)) && store.state.systemPromptHash !== promptHash) {
      await sessions.remove(SUPERVISOR_SESSION_ID)
      logger.info('管家系统提示词已更新，重建管家会话')
    }
    store.state.systemPromptHash = promptHash
    const dialogPromptHash = createHash('sha256').update(SUPERVISOR_DIALOG_SYSTEM_PROMPT).digest('hex')
    if ((await sessionExists(SUPERVISOR_DIALOG_SESSION_ID)) && store.state.dialogPromptHash !== dialogPromptHash) {
      await sessions.remove(SUPERVISOR_DIALOG_SESSION_ID)
      logger.info('管家对话提示词已更新，重建对话会话')
    }
    store.state.dialogPromptHash = dialogPromptHash
    // 每次启动都按每日时刻重算下一次巡检；未过期的自主唤醒队列保留。
    store.state.nextRun = nextDailyOccurrence(now, daily.hour, daily.minute).toISOString()
    await store.save()
    arm()
    logger.info(`管家就绪：每日 ${daily.label} 巡检，Top ${topN} 工作区（当日 ${usageWindowDays} 天优先，${Math.max(usageWindowDays, historyWindowDays)} 天补足），模型 ${modelConfig.provider || '默认'}/${modelConfig.model || '默认'}`)
  } else {
    logger.info('管家已在配置中关闭')
  }
}
