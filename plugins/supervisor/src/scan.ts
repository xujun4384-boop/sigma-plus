import { open } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { SESSION_EVENT, type SessionEvent, type SessionStore } from '@sigma-plus/core'
import { SUPERVISOR_MESSAGE_PREFIX } from './domain.ts'

/**
 * 会话事实采集（只读）。
 *
 * 1. 先按最近使用情况（用户对话轮数）选出 Top N 工作区，作为动态白名单：
 *    当天窗口（usageWindowDays）内有对话的工作区优先，不足 N 个时再用历史窗口
 *    （historyWindowDays）内的对话轮数补足，保证 Top N 始终看满；
 * 2. 再在 Top 工作区的回看窗口内抽取会话事实，交给管家 LLM 判定：
 *    当天有活动的工作区只看回看窗口；当天无活动的工作区取历史窗口内最近会话，
 *    便于了解最近任务进展。
 *
 * 只读会话事件流，不修改任何会话、不调用任何工具。
 */

const MAX_TITLE = 80
const MAX_TEXT = 400
/** 定向复核（focus）时放宽最后一条助手消息的截断，便于管家直接转述结论本身。 */
const MAX_TEXT_FOCUSED = 4000
const MAX_RECENT_USER_MESSAGES = 8
const MAX_RECENT_USER_MESSAGE_CHARS = 240

export interface ToolCallFact {
  /** 对应 tool/result（缺失时为 tool/start）事件的 seq，便于证据回查。 */
  seq: number
  name: string
  ok?: boolean
  /** 参数摘要（敏感字段已脱敏，截断）。 */
  args?: string
  /** 结果摘要（截断）；失败时通常是错误信息。 */
  result?: string
}

export interface SessionToolActivity {
  /** 回看窗口内的工具调用总数。 */
  total: number
  /** 回看窗口内失败的调用数。 */
  failed: number
  /** 最近几次工具调用（按时间顺序，最新在后）。 */
  recent?: ToolCallFact[]
  /** 最近几次失败调用（便于不被大量成功调用淹没）。 */
  failures?: ToolCallFact[]
}

export interface SessionFact {
  sessionId: string
  workspace: string
  title?: string
  model?: string
  provider?: string
  agentPreset?: string
  lastActivityAt: string
  turnCount: number
  lastTurn?: { reason?: string; at?: string }
  inProgress: boolean
  lastError?: { at: string; code?: string; message?: string }
  lastUserMessage?: string
  lastAssistantMessage?: string
  /** 回看窗口内用户发过的消息（按时间顺序，最新在后），用于总结任务内容。 */
  recentUserMessages?: string[]
  /** 最近 lookbackHours 小时内是否有活动（true=当天活跃，false=当天无活动、来自历史窗口）。 */
  activeInLookback: boolean
  pendingApproval?: boolean
  pendingQuestion?: boolean
  /** 回看窗口内工具调用轨迹摘要（读取参数、结果成败与最近失败）。 */
  toolActivity?: SessionToolActivity
  childSessions?: Array<{ sessionId: string; lastTurnReason?: string; inProgress?: boolean }>
  lastSeq: number
}

export interface WorkspaceUsage {
  workspace: string
  /** 当天统计窗口（usageWindowDays）内的用户对话轮数。 */
  turns: number
  /** 补足统计窗口（historyWindowDays）内的用户对话轮数。 */
  historyTurns: number
  /** 当天统计窗口内有用户对话的会话数。 */
  sessions: number
  lastActivityAt?: string
}

export interface ScanOptions {
  /** 动态白名单：取前 N 个工作区。 */
  topWorkspaces: number
  /** 当天使用情况统计窗口（天）。 */
  usageWindowDays: number
  /** 补足 Top N 时使用的历史统计窗口（天）。 */
  historyWindowDays: number
  /** 显式守护的会话 id。 */
  sessionIds: string[]
  /** 定向复核：只检查指定工作区或指定会话，不参与 Top N 排名。 */
  focus?: { workspace?: string; sessionId?: string }
  excludeSessionId: string
  /** 管家自身工作目录，不参与排名与巡检。 */
  excludeCwd?: string
  lookbackHours: number
  maxSessions: number
  pendingApprovals?: ReadonlySet<string>
  pendingQuestions?: ReadonlySet<string>
  now?: Date
}

export interface ScanResult {
  facts: SessionFact[]
  topWorkspaces: WorkspaceUsage[]
  scanned: number
  skipped: number
}

function normalizePath(value: string): string {
  const resolved = resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** cwd 是否在某个目录之下（含目录本身）。 */
export function isUnder(cwd: string, dir: string): boolean {
  const target = normalizePath(dir)
  const current = normalizePath(cwd)
  if (current === target) return true
  const rel = relative(target, current)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * 轻量列出已知工作区路径：只读每个会话日志的首行 session/meta，不解析会话事件。
 * 供对话按用户点名的目录选择完整路径，避免为了找路径先做全量事实扫描。
 */
export async function listWorkspacePaths(sessions: SessionStore, options: { excludeCwd?: string } = {}): Promise<string[]> {
  const output = new Map<string, string>()
  let ids: string[]
  try {
    ids = await sessions.list()
  } catch {
    return []
  }
  for (const id of ids) {
    let handle: Awaited<ReturnType<typeof open>> | undefined
    try {
      handle = await open(join(sessions.dir, `${id}.jsonl`), 'r')
      const buffer = Buffer.alloc(8192)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      const firstLine = buffer.subarray(0, bytesRead).toString('utf8').split(/\r?\n/u, 1)[0] ?? ''
      const event = JSON.parse(firstLine) as { type?: string; data?: Record<string, unknown> }
      if (event.type !== SESSION_EVENT.meta) continue
      const meta = event.data ?? {}
      if (typeof meta.parentSessionId === 'string' && meta.parentSessionId !== '') continue
      const cwd = typeof meta.cwd === 'string' ? meta.cwd : ''
      if (!cwd) continue
      if (options.excludeCwd && isUnder(cwd, options.excludeCwd)) continue
      output.set(normalizePath(cwd), cwd)
    } catch {
      // 损坏或不可读的会话文件跳过，不影响其它工作区。
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }
  return [...output.values()].sort((left, right) => left.localeCompare(right))
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function pad(value: number): string {
  return String(Math.trunc(Math.abs(value))).padStart(2, '0')
}

/** 本地时间短格式，便于模型区分不同日期的消息。 */
function formatLocalShort(ts: number): string {
  const date = new Date(ts)
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function contentToText(content: unknown): string {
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

/** 宿主注入的提示不算用户输入：带 source 或已知前缀的跳过。 */
function isInjectedUserMessage(message: { content?: unknown; source?: { kind?: string } }): boolean {
  if (message.source?.kind !== undefined) return true
  const text = contentToText(message.content).trim()
  return text.startsWith('<system-reminder>')
    || text.startsWith('[回合预算]')
    || text.startsWith('[定时任务]')
    || text.startsWith('[对话摘要]')
    || text.startsWith(SUPERVISOR_MESSAGE_PREFIX)
}

interface SessionRecord {
  id: string
  meta: Record<string, unknown>
  events: SessionEvent[]
  lastSeq: number
  lastActivityAt: string
  parentSessionId?: string
}

function summarizeTurns(events: readonly SessionEvent[]): {
  turnCount: number
  lastTurn?: { reason?: string; at?: string }
  inProgress: boolean
  lastError?: { at: string; code?: string; message?: string }
} {
  let turnCount = 0
  let lastTurnStartSeq = -1
  let lastTurnEndSeq = -1
  let lastTurn: { reason?: string; at?: string } | undefined
  let lastError: { at: string; code?: string; message?: string } | undefined
  for (const event of events) {
    if (event.type === SESSION_EVENT.turnStart) {
      turnCount += 1
      lastTurnStartSeq = event.seq
      continue
    }
    if (event.type === SESSION_EVENT.turnEnd) {
      lastTurnEndSeq = event.seq
      const data = event.data as { reason?: unknown } | undefined
      lastTurn = {
        ...(typeof data?.reason === 'string' ? { reason: data.reason } : {}),
        at: event.ts,
      }
      continue
    }
    if (event.type === SESSION_EVENT.error) {
      const data = event.data as { code?: unknown; message?: unknown } | undefined
      lastError = {
        at: event.ts,
        ...(typeof data?.code === 'string' ? { code: data.code } : {}),
        ...(typeof data?.message === 'string' ? { message: clip(data.message, 200) } : {}),
      }
    }
  }
  return {
    turnCount,
    ...(lastTurn ? { lastTurn } : {}),
    inProgress: lastTurnStartSeq > lastTurnEndSeq,
    ...(lastError ? { lastError } : {}),
  }
}

const MAX_RECENT_TOOL_CALLS = 6
const MAX_TOOL_FAILURES = 4
const MAX_TOOL_ARGS_CHARS = 220
const MAX_TOOL_RESULT_CHARS = 140

/** 摘要工具参数：脱敏常见凭据字段并截断，避免把敏感值写进巡检 prompt。 */
function summarizeToolArguments(input: unknown): string | undefined {
  if (input === undefined || input === null) return undefined
  if (typeof input === 'string') return clip(input, MAX_TOOL_ARGS_CHARS)
  if (typeof input !== 'object' || Array.isArray(input)) return clip(String(input), MAX_TOOL_ARGS_CHARS)
  try {
    const safe: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (/(?:secret|token|password|passwd|credential|api[-_]?key|authorization|cookie)/iu.test(key)) {
        safe[key] = '[redacted]'
        continue
      }
      if (typeof value === 'string') safe[key] = clip(value, 120)
      else if (typeof value === 'number' || typeof value === 'boolean' || value === null) safe[key] = value
      else safe[key] = '[omitted]'
    }
    return clip(JSON.stringify(safe), MAX_TOOL_ARGS_CHARS)
  } catch {
    return undefined
  }
}

interface WorkingToolCall {
  startSeq: number
  resultSeq?: number
  tsMs: number
  name: string
  args?: string
  ok?: boolean
  result?: string
  callId?: string
}

function summarizeToolActivity(events: readonly SessionEvent[], sinceMs: number): SessionToolActivity | undefined {
  const calls: WorkingToolCall[] = []
  const pendingByCallId = new Map<string, WorkingToolCall>()
  const pendingByName = new Map<string, WorkingToolCall[]>()

  for (const event of events) {
    if (event.type === SESSION_EVENT.toolStart) {
      const data = event.data as { callId?: unknown; name?: unknown; arguments?: unknown } | undefined
      const name = typeof data?.name === 'string' && data.name ? data.name : 'unknown'
      const callId = typeof data?.callId === 'string' && data.callId ? data.callId : undefined
      const args = summarizeToolArguments(data?.arguments)
      const ts = Date.parse(event.ts)
      const call: WorkingToolCall = {
        startSeq: event.seq,
        tsMs: Number.isFinite(ts) ? ts : 0,
        name,
        ...(args ? { args } : {}),
        ...(callId ? { callId } : {}),
      }
      calls.push(call)
      if (callId) pendingByCallId.set(callId, call)
      const queue = pendingByName.get(name) ?? []
      queue.push(call)
      pendingByName.set(name, queue)
      continue
    }
    if (event.type !== SESSION_EVENT.toolResult) continue
    const data = event.data as { callId?: unknown; name?: unknown; ok?: unknown; content?: unknown } | undefined
    const callId = typeof data?.callId === 'string' && data.callId ? data.callId : undefined
    const name = typeof data?.name === 'string' && data.name ? data.name : 'unknown'
    const ok = data?.ok === true
    const content = typeof data?.content === 'string' ? data.content : ''
    const result = content ? clip(content, MAX_TOOL_RESULT_CHARS) : undefined
    let call = callId ? pendingByCallId.get(callId) : undefined
    if (callId && call) pendingByCallId.delete(callId)
    if (!call) {
      const queue = pendingByName.get(name)
      call = queue?.shift()
    }
    if (call) {
      call.ok = ok
      call.resultSeq = event.seq
      if (result) call.result = result
    } else {
      const ts = Date.parse(event.ts)
      calls.push({
        startSeq: event.seq,
        tsMs: Number.isFinite(ts) ? ts : 0,
        name,
        ok,
        ...(callId ? { callId } : {}),
        ...(result ? { result } : {}),
      })
    }
  }

  const scoped = calls.filter((call) => call.tsMs === 0 || call.tsMs >= sinceMs)
  if (scoped.length === 0) return undefined
  const toFact = (call: WorkingToolCall): ToolCallFact => ({
    seq: call.resultSeq ?? call.startSeq,
    name: call.name,
    ...(call.ok === undefined ? {} : { ok: call.ok }),
    ...(call.args ? { args: call.args } : {}),
    ...(call.result ? { result: call.result } : {}),
  })
  const failures = scoped.filter((call) => call.ok === false)
  const recent = scoped.slice(-MAX_RECENT_TOOL_CALLS).map(toFact)
  const failureFacts = failures.slice(-MAX_TOOL_FAILURES).map(toFact)
  return {
    total: scoped.length,
    failed: failures.length,
    ...(recent.length > 0 ? { recent } : {}),
    ...(failureFacts.length > 0 ? { failures: failureFacts } : {}),
  }
}

/** 统计窗口内某会话的用户对话轮数。 */
function countUserTurnsSince(events: readonly SessionEvent[], sinceMs: number): number {
  let turns = 0
  for (const event of events) {
    if (event.type !== SESSION_EVENT.message) continue
    const ts = Date.parse(event.ts)
    if (!Number.isFinite(ts) || ts < sinceMs) continue
    const message = (event.data as { message?: Record<string, unknown> } | undefined)?.message
    if (!message || message.role !== 'user') continue
    if (isInjectedUserMessage(message as { content?: unknown; source?: { kind?: string } })) continue
    if (!contentToText(message.content).trim()) continue
    turns += 1
  }
  return turns
}

/** 遍历全部会话（跨工作区），计算动态 Top 工作区并抽取候选会话事实。 */
export async function scanSessions(
  sessions: SessionStore,
  options: ScanOptions,
): Promise<ScanResult> {
  const nowMs = (options.now ?? new Date()).getTime()
  const lookbackMs = Math.max(1, options.lookbackHours) * 3600 * 1000
  const usageWindowDays = Math.max(1, options.usageWindowDays)
  const historyWindowDays = Math.max(usageWindowDays, options.historyWindowDays)
  const usageSinceMs = nowMs - usageWindowDays * 24 * 3600 * 1000
  const historyMs = historyWindowDays * 24 * 3600 * 1000
  const historySinceMs = nowMs - historyMs
  const ids = await sessions.list()

  const records = new Map<string, SessionRecord>()
  const childrenByParent = new Map<string, string[]>()

  for (const id of ids) {
    let events: SessionEvent[]
    try {
      events = await sessions.read(id)
    } catch {
      continue
    }
    if (events.length === 0) continue
    const metaEvent = events.find((event) => event.type === SESSION_EVENT.meta)
    const meta = (metaEvent?.data ?? {}) as Record<string, unknown>
    if (typeof meta.cwd !== 'string') continue
    const last = events[events.length - 1]
    if (!last) continue
    const parentSessionId = typeof meta.parentSessionId === 'string' && meta.parentSessionId !== ''
      ? meta.parentSessionId
      : undefined
    if (parentSessionId) {
      const list = childrenByParent.get(parentSessionId) ?? []
      list.push(id)
      childrenByParent.set(parentSessionId, list)
    }
    records.set(id, {
      id,
      meta,
      events,
      lastSeq: last.seq,
      lastActivityAt: last.ts,
      ...(parentSessionId ? { parentSessionId } : {}),
    })
  }

  // ---- 第一步：按最近使用情况选出 Top 工作区（当天优先，历史窗口补足） ----
  interface WorkspaceAccumulator {
    workspace: string
    key: string
    recentTurns: number
    historyTurns: number
    recentSessions: number
    lastActivityAt?: string
    lastActivityMs: number
  }
  const usageMap = new Map<string, WorkspaceAccumulator>()
  for (const record of records.values()) {
    if (record.id === options.excludeSessionId) continue
    if (record.parentSessionId) continue
    const cwd = typeof record.meta.cwd === 'string' ? record.meta.cwd : ''
    if (!cwd) continue
    if (options.excludeCwd && isUnder(cwd, options.excludeCwd)) continue
    const lastMs = Date.parse(record.lastActivityAt)
    if (!Number.isFinite(lastMs)) continue
    const recentTurns = countUserTurnsSince(record.events, usageSinceMs)
    const historyTurns = countUserTurnsSince(record.events, historySinceMs)
    if (lastMs < historySinceMs && historyTurns <= 0) continue
    const key = normalizePath(cwd)
    const current = usageMap.get(key)
    if (current) {
      current.recentTurns += recentTurns
      current.historyTurns += historyTurns
      if (recentTurns > 0) current.recentSessions += 1
      if (lastMs > current.lastActivityMs) {
        current.lastActivityMs = lastMs
        current.lastActivityAt = record.lastActivityAt
      }
    } else {
      usageMap.set(key, {
        workspace: cwd,
        key,
        recentTurns,
        historyTurns,
        recentSessions: recentTurns > 0 ? 1 : 0,
        ...(record.lastActivityAt ? { lastActivityAt: record.lastActivityAt } : {}),
        lastActivityMs: lastMs,
      })
    }
  }
  const focus = options.focus
  const focusSessionId = focus?.sessionId?.trim() || undefined
  const focusWorkspaceInput = focus?.workspace?.trim() || ''
  const focusMode = Boolean(focusSessionId || focusWorkspaceInput)
  const focusedRecord = focusSessionId ? records.get(focusSessionId) : undefined
  const focusedRecordCwd = typeof focusedRecord?.meta.cwd === 'string' ? focusedRecord.meta.cwd : ''
  const focusedWorkspace = focusedRecordCwd || focusWorkspaceInput

  let topAccumulators = new Map<string, WorkspaceAccumulator>()
  let topWorkspaces: WorkspaceUsage[]
  if (focusMode) {
    // 定向复核：范围只有目标工作区/会话，不做 Top N 排名。
    const focusedAcc = focusedWorkspace ? usageMap.get(normalizePath(focusedWorkspace)) : undefined
    topWorkspaces = focusedWorkspace
      ? [{
        workspace: focusedAcc?.workspace ?? focusedWorkspace,
        turns: focusedAcc?.recentTurns ?? 0,
        historyTurns: focusedAcc?.historyTurns ?? 0,
        sessions: focusedAcc?.recentSessions ?? 0,
        ...(focusedAcc?.lastActivityAt ? { lastActivityAt: focusedAcc.lastActivityAt } : {}),
      }]
      : []
  } else {
    const ranked = [...usageMap.values()]
      .sort((left, right) => {
        const leftRecent = left.recentTurns > 0
        const rightRecent = right.recentTurns > 0
        if (leftRecent !== rightRecent) return leftRecent ? -1 : 1
        if (right.recentTurns !== left.recentTurns) return right.recentTurns - left.recentTurns
        if (right.historyTurns !== left.historyTurns) return right.historyTurns - left.historyTurns
        return right.lastActivityMs - left.lastActivityMs
      })
      .slice(0, Math.max(1, options.topWorkspaces))
    topAccumulators = new Map(ranked.map((item) => [item.key, item]))
    topWorkspaces = ranked.map((item) => ({
      workspace: item.workspace,
      turns: item.recentTurns,
      historyTurns: item.historyTurns,
      sessions: item.recentSessions,
      ...(item.lastActivityAt ? { lastActivityAt: item.lastActivityAt } : {}),
    }))
  }
  const explicitIds = new Set(options.sessionIds)
  const focusResolvedKey = focusedWorkspace ? normalizePath(focusedWorkspace) : undefined

  // ---- 第二步：筛选候选会话 ----
  // 定向复核只取目标会话/目标工作区；普通巡检则在 Top 工作区里筛选：
  // 当天有活动的工作区只看 lookbackHours；当天无活动的工作区取历史窗口内的最近会话。
  interface CandidateRecord {
    record: SessionRecord
    windowMs: number
    activeInLookback: boolean
  }
  const candidates: CandidateRecord[] = []
  const focusWorkspaceFallback: SessionRecord[] = []
  for (const record of records.values()) {
    if (record.id === options.excludeSessionId) continue
    const isFocusedSession = focusSessionId !== undefined && record.id === focusSessionId
    if (record.parentSessionId && !isFocusedSession) continue
    const cwd = typeof record.meta.cwd === 'string' ? record.meta.cwd : ''
    if (!cwd) continue
    if (options.excludeCwd && isUnder(cwd, options.excludeCwd)) continue
    const ts = Date.parse(record.lastActivityAt)
    if (!Number.isFinite(ts)) continue
    const activeInLookback = nowMs - ts <= lookbackMs
    if (focusMode) {
      if (focusSessionId) {
        if (record.id !== focusSessionId) continue
        candidates.push({ record, windowMs: activeInLookback ? lookbackMs : historyMs, activeInLookback })
      } else if (focusResolvedKey && normalizePath(cwd) === focusResolvedKey) {
        if (activeInLookback) candidates.push({ record, windowMs: lookbackMs, activeInLookback })
        else focusWorkspaceFallback.push(record)
      }
      continue
    }
    let windowMs: number | undefined
    if (explicitIds.has(record.id)) {
      if (activeInLookback) windowMs = lookbackMs
    } else {
      const topItem = topAccumulators.get(normalizePath(cwd))
      if (topItem) {
        const workspaceActive = nowMs - topItem.lastActivityMs <= lookbackMs
        if (workspaceActive) {
          if (activeInLookback) windowMs = lookbackMs
        } else if (ts >= historySinceMs) {
          windowMs = historyMs
        }
      }
    }
    if (windowMs === undefined) continue
    candidates.push({ record, windowMs, activeInLookback })
  }
  if (focusMode && !focusSessionId && candidates.length === 0 && focusWorkspaceFallback.length > 0) {
    focusWorkspaceFallback.sort((left, right) => right.lastActivityAt.localeCompare(left.lastActivityAt))
    const latest = focusWorkspaceFallback[0]
    if (latest) candidates.push({ record: latest, windowMs: historyMs, activeInLookback: false })
  }
  candidates.sort((left, right) => right.record.lastActivityAt.localeCompare(left.record.lastActivityAt))
  const selected = candidates.slice(0, Math.max(1, options.maxSessions))

  const facts: SessionFact[] = []
  for (const { record, windowMs, activeInLookback } of selected) {
    const { meta, events } = record
    const turns = summarizeTurns(events)
    const messageSinceMs = nowMs - windowMs

    let title: string | undefined
    let lastUserMessage: string | undefined
    let lastAssistantMessage: string | undefined
    const recentUserMessages: string[] = []
    for (const event of events) {
      if (event.type !== SESSION_EVENT.message) continue
      const message = (event.data as { message?: Record<string, unknown> } | undefined)?.message
      if (!message) continue
      if (message.role === 'user') {
        if (isInjectedUserMessage(message as { content?: unknown; source?: { kind?: string } })) continue
        const text = contentToText(message.content)
        if (!text.trim()) continue
        if (!title) title = clip(text, MAX_TITLE)
        lastUserMessage = clip(text, MAX_TEXT)
        const ts = Date.parse(event.ts)
        if (Number.isFinite(ts) && ts >= messageSinceMs) {
          recentUserMessages.push(`[${formatLocalShort(ts)}] ${clip(text, MAX_RECENT_USER_MESSAGE_CHARS)}`)
        }
      } else if (message.role === 'assistant') {
        const text = contentToText(message.content)
        if (text.trim()) lastAssistantMessage = clip(text, focusMode ? MAX_TEXT_FOCUSED : MAX_TEXT)
      }
    }
    const recentMessages = recentUserMessages.slice(-MAX_RECENT_USER_MESSAGES)

    const children = (childrenByParent.get(record.id) ?? [])
      .map((childId) => records.get(childId))
      .filter((child): child is SessionRecord => child !== undefined)
      .map((child) => {
        const childTurns = summarizeTurns(child.events)
        return {
          sessionId: child.id,
          ...(childTurns.lastTurn?.reason ? { lastTurnReason: childTurns.lastTurn.reason } : {}),
          inProgress: childTurns.inProgress,
        }
      })

    const toolActivity = summarizeToolActivity(events, messageSinceMs)
    facts.push({
      sessionId: record.id,
      workspace: typeof meta.cwd === 'string' ? meta.cwd : '',
      ...(title ? { title } : {}),
      ...(typeof meta.model === 'string' && meta.model ? { model: meta.model } : {}),
      ...(typeof meta.provider === 'string' && meta.provider ? { provider: meta.provider } : {}),
      ...(typeof meta.agentPreset === 'string' && meta.agentPreset ? { agentPreset: meta.agentPreset } : {}),
      lastActivityAt: record.lastActivityAt,
      turnCount: turns.turnCount,
      ...(turns.lastTurn ? { lastTurn: turns.lastTurn } : {}),
      inProgress: turns.inProgress,
      ...(turns.lastError ? { lastError: turns.lastError } : {}),
      ...(lastUserMessage ? { lastUserMessage } : {}),
      ...(lastAssistantMessage ? { lastAssistantMessage } : {}),
      ...(recentMessages.length > 0 ? { recentUserMessages: recentMessages } : {}),
      activeInLookback,
      ...(options.pendingApprovals?.has(record.id) ? { pendingApproval: true } : {}),
      ...(options.pendingQuestions?.has(record.id) ? { pendingQuestion: true } : {}),
      ...(toolActivity ? { toolActivity } : {}),
      ...(children.length > 0 ? { childSessions: children } : {}),
      lastSeq: record.lastSeq,
    })
  }

  return {
    facts,
    topWorkspaces,
    scanned: records.size,
    skipped: records.size - selected.length,
  }
}
