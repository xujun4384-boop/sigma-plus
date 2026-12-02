import type { Context, Disposable, EventBus, JsonSchema, PluginRpcRegistry } from '@sigma-plus/core'

/** 与 shell 服务的最小结构契约：只依赖行为，不依赖具体插件包。 */
interface ShellService {
  run(request: {
    command: string
    cwd: string
    sessionId: string
    origin: 'agent' | 'user'
    waitMs?: number
    signal?: AbortSignal
  }): Promise<{ ok: boolean; content: string; id?: string }>
  kill(id: string): Promise<{ ok: boolean; content: string }>
  subscribe(listener: (event: ShellEvent) => void): Disposable
}

type ShellEvent =
  | { type: 'start'; id: string; sessionId: string; origin: 'agent' | 'user'; command: string; cwd: string }
  | { type: 'output'; id: string; stream: 'stdout' | 'stderr'; text: string }
  | { type: 'detach'; id: string }
  | { type: 'end'; id: string; exitCode: number | null; signal: string | null; aborted: boolean; killed: boolean }

export interface TerminalSession {
  id: string
  sessionId: string
  command: string
  cwd: string
  origin: 'agent' | 'user'
  status: 'running' | 'done' | 'failed'
  exitCode: number | null
  startedAt: number
  endedAt?: number
  truncated: boolean
  /** 等待窗口结束仍在运行：调用方已经交回控制权，它自己在后台跑。 */
  background: boolean
}

interface TerminalRecord extends TerminalSession {
  output: string
}

export interface TerminalService {
  list(): TerminalSession[]
  snapshot(id: string): { session: TerminalSession; output: string } | undefined
  clear(): void
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    maxOutputChars: {
      type: 'integer',
      minimum: 1024,
      default: 200_000,
      title: '单个会话保留的输出字符数',
      description: '超出后只保留尾部，并标记为已截断',
    },
    maxSessions: {
      type: 'integer',
      minimum: 1,
      default: 40,
      title: '保留的会话数量',
      description: '超出后淘汰最早的已结束会话',
    },
  },
}

export const inject = ['shell', 'rpc', 'events']

const UI_SESSION_ID = 'terminal-ui'

/**
 * 终端插件：把模型命令与用户手输命令汇聚成同一份记录。
 * 它不自己执行命令，所有执行都经过 shell 服务，因此护栏与审批只有一处。
 */
export function apply(ctx: Context, config: { maxOutputChars?: number; maxSessions?: number }): void {
  const shell = ctx.require<ShellService>('shell')
  // 界面监听的是内核事件服务；插件 Context 的内部总线与它不是同一个实例。
  const bus = ctx.require<EventBus>('events')
  const maxOutputChars = config.maxOutputChars ?? 200_000
  const maxSessions = config.maxSessions ?? 40
  const records = new Map<string, TerminalRecord>()
  const order: string[] = []

  const push = (record: TerminalRecord, text: string): void => {
    if (text === '') return
    record.output += text
    if (record.output.length > maxOutputChars) {
      record.output = record.output.slice(record.output.length - maxOutputChars)
      record.truncated = true
    }
  }

  const prune = (): void => {
    while (order.length > maxSessions) {
      const oldest = order.find((id) => records.get(id)?.status !== 'running')
      if (oldest === undefined) return
      order.splice(order.indexOf(oldest), 1)
      records.delete(oldest)
    }
  }

  const toSession = (record: TerminalRecord): TerminalSession => {
    const { output: _output, ...session } = record
    return { ...session }
  }

  /** 会话状态变化：界面据此增量刷新，不需要轮询。 */
  const notify = (record: TerminalRecord): void => {
    bus.emit('terminal/changed', { session: toSession(record) })
  }

  const unsubscribe = shell.subscribe((event) => {
    if (event.type === 'start') {
      const record: TerminalRecord = {
        id: event.id,
        sessionId: event.sessionId,
        command: event.command,
        cwd: event.cwd,
        origin: event.origin,
        status: 'running',
        exitCode: null,
        startedAt: Date.now(),
        truncated: false,
        background: false,
        output: '',
      }
      records.set(event.id, record)
      order.push(event.id)
      prune()
      notify(record)
      return
    }
    const record = records.get(event.id)
    if (!record) return
    if (event.type === 'output') {
      push(record, event.text)
      return
    }
    if (event.type === 'detach') {
      if (record.background) return
      record.background = true
      notify(record)
      return
    }
    record.exitCode = event.exitCode
    record.status = event.exitCode === null || event.exitCode !== 0 ? 'failed' : 'done'
    if (event.aborted || event.killed) record.status = 'failed'
    record.endedAt = Date.now()
    notify(record)
  })
  ctx.effect(() => unsubscribe)

  const service: TerminalService = {
    list: () => order.flatMap((id) => {
      const record = records.get(id)
      return record ? [toSession(record)] : []
    }),
    snapshot(id) {
      const record = records.get(id)
      return record ? { session: toSession(record), output: record.output } : undefined
    },
    clear() {
      for (const id of [...order]) {
        if (records.get(id)?.status !== 'running') records.delete(id)
      }
      order.length = 0
      order.push(...records.keys())
    },
  }
  ctx.provide('terminal', service)

  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  ctx.effect(() => rpc.register(ctx, 'list', {
    execute: () => service.list(),
  }))
  ctx.effect(() => rpc.register(ctx, 'snapshot', {
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
      additionalProperties: false,
    },
    execute: ({ id }: { id: string }) => service.snapshot(id) ?? null,
  }))
  ctx.effect(() => rpc.register(ctx, 'run', {
    inputSchema: {
      type: 'object',
      required: ['command'],
      properties: {
        command: { type: 'string' },
        cwd: { type: 'string' },
      },
      additionalProperties: false,
    },
    execute: async ({ command, cwd }: { command: string; cwd?: string }) => {
      const dir = typeof cwd === 'string' && cwd.trim() !== '' ? cwd : process.cwd()
      const result = await shell.run({
        command,
        cwd: dir,
        sessionId: UI_SESSION_ID,
        origin: 'user',
        waitMs: 0,
      })
      return { ok: result.ok, content: result.content, ...(result.id ? { id: result.id } : {}) }
    },
  }))
  ctx.effect(() => rpc.register(ctx, 'kill', {
    inputSchema: {
      type: 'object',
      required: ['id', 'sessionId'],
      properties: {
        id: { type: 'string' },
        sessionId: { type: 'string' },
      },
      additionalProperties: false,
    },
    execute: ({ id, sessionId }: { id: string; sessionId: string }) => {
      const session = service.snapshot(id)?.session
      if (!session || session.sessionId !== sessionId || session.status !== 'running') {
        return { ok: false, content: '进程不存在、已结束，或不属于当前会话' }
      }
      return shell.kill(id)
    },
  }))
  ctx.effect(() => rpc.register(ctx, 'clear', {
    execute: () => {
      service.clear()
      return { ok: true }
    },
  }))
}
