import {
  SESSION_EVENT,
  errorMessage,
  type Agent,
  type Context,
  type JsonSchema,
  type SessionEvent,
  type SessionStore,
} from '@sigma-plus/core'

/**
 * 后台进程唤醒。
 *
 * 订阅 shell 服务的生命周期事件：当 agent 启动的后台进程结束、被用户终止或取消时，
 * 若所属会话已空闲，就通过 agent.run 在该会话里开启新一轮，让 LLM 看到进程状态变化并继续处理。
 *
 * 与 tool-shell 的 shell-completion 钩子配合：
 * - 自然结束且尚未投递的进程，会由 beforeStep 钩子把完整输出作为系统回执注入；
 * - 被用户终止/取消的进程已标记 delivered，不会再有完成回执，因此唤醒提示直接带上终止原因与输出尾部。
 */

export interface ShellWakeConfig {
  enabled?: boolean
  debounceMs?: number
  maxTailChars?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean', default: true, title: '启用后台进程唤醒' },
    debounceMs: { type: 'integer', minimum: 0, maximum: 5000, default: 200, title: '事件合并等待（毫秒）' },
    maxTailChars: { type: 'integer', minimum: 0, maximum: 20000, default: 2000, title: '终止时附带的输出尾部字符数' },
  },
}

export const inject = ['shell', 'session', 'agent']

/** 与 tool-shell 的 ShellEvent 保持结构兼容，避免插件间强耦合。 */
type ShellEventLike =
  | { type: 'start'; id: string; sessionId: string; origin: 'agent' | 'user'; command: string; cwd: string }
  | { type: 'output'; id: string; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'detach'; id: string }
  | {
    type: 'end'
    id: string
    exitCode: number | null
    signal: string | null
    aborted: boolean
    killed: boolean
  }

interface ShellServiceLike {
  subscribe(listener: (event: ShellEventLike) => void): { dispose(): void }
}

interface TerminalServiceLike {
  snapshot(id: string): { output?: string } | undefined
}

interface TrackedShell {
  id: string
  sessionId: string
  command: string
  cwd: string
}

interface LlmSelectionServiceLike {
  get(): { provider: string; model: string; reasoning?: string } | null
}

interface ShellEndNotice {
  shellId: string
  sessionId: string
  command: string
  cwd: string
  exitCode: number | null
  signal: string | null
  aborted: boolean
  killed: boolean
}

interface SessionSnapshot {
  inProgress: boolean
  lastEndReason?: string
  meta: Record<string, unknown>
  route: { provider?: string; model?: string; reasoning?: string }
}

function inspectSession(events: readonly SessionEvent[]): SessionSnapshot {
  let meta: Record<string, unknown> = {}
  let lastStart = -1
  let lastEnd = -1
  let lastEndReason: string | undefined
  let route: SessionSnapshot['route'] = {}
  for (const event of events) {
    if (event.type === SESSION_EVENT.meta) {
      const data = event.data as Record<string, unknown> | undefined
      if (data && typeof data === 'object') meta = data
      continue
    }
    if (event.type === SESSION_EVENT.turnStart) {
      lastStart = event.seq
      const data = event.data as { provider?: unknown; model?: unknown; reasoning?: unknown } | undefined
      if (data && typeof data === 'object') {
        route = {
          ...(route.provider ? { provider: route.provider } : {}),
          ...(route.model ? { model: route.model } : {}),
          ...(route.reasoning ? { reasoning: route.reasoning } : {}),
          ...(typeof data.provider === 'string' && data.provider ? { provider: data.provider } : {}),
          ...(typeof data.model === 'string' && data.model ? { model: data.model } : {}),
          ...(typeof data.reasoning === 'string' && data.reasoning ? { reasoning: data.reasoning } : {}),
        }
      }
      continue
    }
    if (event.type === SESSION_EVENT.turnEnd) {
      lastEnd = event.seq
      const data = event.data as { reason?: unknown } | undefined
      lastEndReason = typeof data?.reason === 'string' ? data.reason : undefined
    }
  }
  const provider = route.provider ?? (typeof meta.provider === 'string' && meta.provider ? meta.provider : undefined)
  const model = route.model ?? (typeof meta.model === 'string' && meta.model ? meta.model : undefined)
  const reasoning = route.reasoning
    ?? (typeof meta.reasoning === 'string' && meta.reasoning ? meta.reasoning : undefined)
  return {
    inProgress: lastStart > lastEnd,
    ...(lastEndReason ? { lastEndReason } : {}),
    meta,
    route: {
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(reasoning ? { reasoning } : {}),
    },
  }
}

function clipTail(text: string, maxChars: number): string {
  const trimmed = text.trimEnd()
  if (maxChars <= 0 || trimmed.length <= maxChars) return trimmed
  return `…${trimmed.slice(-maxChars)}`
}

function describeNotice(notice: ShellEndNotice): string {
  if (notice.killed) return '被用户终止'
  if (notice.aborted) return '被取消'
  const code = notice.exitCode ?? 'unknown'
  return `已结束（exit code: ${code}${notice.signal ? `, signal: ${notice.signal}` : ''}）`
}

function buildWakePrompt(
  notices: readonly ShellEndNotice[],
  terminal: TerminalServiceLike | undefined,
  maxTailChars: number,
): string {
  // 以既有宿主回执前缀开头，聊天界面会将它识别为宿主注入消息，而不是用户气泡。
  const lines: string[] = [
    notices.length > 1
      ? `[后台命令已结束] ${notices.length} 个后台进程状态发生变化，宿主已自动唤醒本会话继续处理：`
      : '[后台命令已结束] 宿主检测到后台进程状态变化，已自动唤醒本会话继续处理：',
  ]
  let hasNatural = false
  for (const notice of notices) {
    lines.push(`- 命令：${notice.command}`)
    lines.push(`  状态：${describeNotice(notice)}`)
    if (notice.cwd) lines.push(`  工作目录：${notice.cwd}`)
    if (notice.killed || notice.aborted) {
      const output = terminal?.snapshot(notice.shellId)?.output ?? ''
      const tail = clipTail(output, maxTailChars)
      if (tail) lines.push(`  输出尾部：\n${tail}`)
    } else {
      hasNatural = true
    }
  }
  lines.push('')
  if (hasNatural) lines.push('自然结束的命令输出会由宿主在下一步作为系统回执补充。')
  else lines.push('被终止或取消的命令不会再有新的完整输出。')
  lines.push('请根据当前任务上下文判断是否需要继续处理、调整或停止后续操作；如果无需进一步操作，请简短说明并结束本轮。')
  return lines.join('\n')
}

export function apply(ctx: Context, config: ShellWakeConfig): void {
  const shell = ctx.require<ShellServiceLike>('shell')
  const sessions = ctx.require<SessionStore>('session')
  const agent = ctx.require<Agent>('agent')
  const logger = ctx.logger

  const enabled = config.enabled !== false
  const debounceMs = Math.max(0, Math.trunc(Number(config.debounceMs ?? 200)) || 0)
  const maxTailChars = Math.max(0, Math.trunc(Number(config.maxTailChars ?? 2000)) || 0)

  if (!enabled) {
    logger.info('后台进程唤醒已在配置中关闭')
    return
  }

  const tracked = new Map<string, TrackedShell>()
  const pending = new Map<string, ShellEndNotice[]>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const flushing = new Set<string>()
  let disposed = false

  const terminalService = (): TerminalServiceLike | undefined => ctx.get<TerminalServiceLike>('terminal')

  const scheduleFlush = (sessionId: string): void => {
    if (disposed || timers.has(sessionId)) return
    const timer = setTimeout(() => {
      timers.delete(sessionId)
      void flush(sessionId)
    }, debounceMs)
    timers.set(sessionId, timer)
  }

  const flush = async (sessionId: string): Promise<void> => {
    if (disposed || flushing.has(sessionId)) return
    const notices = pending.get(sessionId) ?? []
    if (notices.length === 0) return
    pending.delete(sessionId)
    flushing.add(sessionId)
    try {
      const events = await sessions.read(sessionId).catch(() => [] as SessionEvent[])
      if (events.length === 0) return
      const snapshot = inspectSession(events)
      if (typeof snapshot.meta.cwd !== 'string') return
      const parentSessionId = typeof snapshot.meta.parentSessionId === 'string' && snapshot.meta.parentSessionId !== ''
        ? snapshot.meta.parentSessionId
        : undefined
      if (parentSessionId) {
        logger.info(`子会话 ${sessionId} 的后台进程已结束，不自动唤醒（交给父会话流程）`)
        return
      }
      if (snapshot.inProgress) {
        logger.info(`会话 ${sessionId} 仍在运行，跳过后台进程唤醒`)
        return
      }
      // 用户主动停止任务时，运行中的 shell 会随中止被终止并触发 end 事件；
      // 此时会话最后一轮以 aborted 结束，不应再被后台进程唤醒拉起来。
      if (snapshot.lastEndReason === 'aborted') {
        logger.info(`会话 ${sessionId} 上一轮被用户中止，跳过后台进程唤醒`)
        return
      }

      const prompt = buildWakePrompt(notices, terminalService(), maxTailChars)
      const summary = notices.map(describeNotice).join('、')
      logger.info(`后台进程${summary}，唤醒会话 ${sessionId}（${notices.length} 条事件）`)
      // 普通会话跟随全局模型选择；App / builder 等显式配置的会话沿用上次路由。
      const selection = ctx.get<LlmSelectionServiceLike>('llm-selection')?.get()
      const configuredSession = sessionId.startsWith('app-') || sessionId.startsWith('builder-')
      const route = selection && !configuredSession
        ? {
          provider: selection.provider,
          model: selection.model,
          ...(selection.reasoning ? { reasoning: selection.reasoning } : {}),
        }
        : snapshot.route
      const result = await agent.run({
        prompt,
        sessionId,
        ...route,
      })
      if (result.failure || result.stopReason === 'error') {
        const detail = result.failure ? `${result.failure.code}: ${result.failure.message}` : result.stopReason
        logger.warn(`后台进程唤醒会话 ${sessionId} 失败：${detail}`)
      }
    } catch (error) {
      logger.warn(`后台进程唤醒会话 ${sessionId} 失败：${errorMessage(error)}`)
    } finally {
      flushing.delete(sessionId)
      if (!disposed && (pending.get(sessionId)?.length ?? 0) > 0) scheduleFlush(sessionId)
    }
  }

  const subscription = shell.subscribe((event) => {
    if (event.type === 'start') {
      if (event.origin !== 'agent') return
      if (!event.sessionId || event.sessionId === 'terminal-ui') return
      tracked.set(event.id, {
        id: event.id,
        sessionId: event.sessionId,
        command: event.command,
        cwd: event.cwd,
      })
      return
    }
    if (event.type !== 'end') return
    const info = tracked.get(event.id)
    if (!info) return
    tracked.delete(event.id)
    const notice: ShellEndNotice = {
      shellId: info.id,
      sessionId: info.sessionId,
      command: info.command,
      cwd: info.cwd,
      exitCode: event.exitCode,
      signal: event.signal,
      aborted: event.aborted,
      killed: event.killed,
    }
    const list = pending.get(info.sessionId) ?? []
    list.push(notice)
    pending.set(info.sessionId, list)
    scheduleFlush(info.sessionId)
  })

  ctx.effect(() => () => {
    disposed = true
    subscription.dispose()
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    pending.clear()
    tracked.clear()
  })

  logger.info('后台进程唤醒已就绪（监听后台 shell 结束/终止事件）')
}
