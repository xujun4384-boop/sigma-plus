import {
  failure,
  success,
  type BeforeStepHook,
  type Context,
  type Disposable,
  type JsonSchema,
  type PluginRpcRegistry,
  type ToolParameter,
  type ToolRegistry,
} from '@sigma-plus/core'

type TodoStatus = 'pending' | 'in_progress' | 'completed'

export interface Todo {
  content: string
  status: TodoStatus
}

export interface TodoCounts {
  pending: number
  inProgress: number
  completed: number
}

export interface TodoSnapshot {
  todos: Todo[]
  counts: TodoCounts
}

/** 供界面读取与修改的 todo 服务；状态按会话隔离。 */
export interface TodoService {
  snapshot(sessionId: string): Promise<TodoSnapshot>
  setStatus(sessionId: string, content: string, status: TodoStatus): Promise<TodoSnapshot>
}

interface SessionLog {
  open(id: string): Promise<{ append(type: string, data?: unknown): Promise<unknown> }>
  read(id: string): Promise<Array<{ type: string; data: unknown }>>
}

interface TodoArgs {
  todos: Todo[]
}

export interface TodoConfig {
  allowParallelInProgress?: boolean
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    allowParallelInProgress: { type: 'boolean', default: false, description: '允许多个任务同时进行' },
  },
}

const STATUSES: TodoStatus[] = ['pending', 'in_progress', 'completed']

const PARAMETERS: Record<string, ToolParameter> = {
  todos: {
    type: 'array',
    required: true,
    description: '完整任务列表，会替换旧列表',
    items: {
      type: 'object',
      additionalProperties: false,
      properties: {
        content: { type: 'string', required: true, description: '任务内容，简短祈使句' },
        status: {
          type: 'string',
          required: true,
          enum: STATUSES,
          description: 'pending | in_progress | completed',
        },
      },
    },
  },
}

export const inject = ['tools', 'session', 'rpc']

function countsOf(todos: readonly Todo[]): TodoCounts {
  return {
    pending: todos.filter((todo) => todo.status === 'pending').length,
    inProgress: todos.filter((todo) => todo.status === 'in_progress').length,
    completed: todos.filter((todo) => todo.status === 'completed').length,
  }
}

function normalizeFromLog(value: unknown): Todo[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (typeof item !== 'object' || item === null) return []
    const record = item as { content?: unknown; status?: unknown }
    if (typeof record.content !== 'string' || !record.content) return []
    if (!STATUSES.includes(record.status as TodoStatus)) return []
    return [{ content: record.content, status: record.status as TodoStatus }]
  })
}

/** 一个完整的功能插件示例：注册工具、提供服务与 RPC，并把注册包在 effect 里。 */
export function apply(ctx: Context, config: TodoConfig): void {
  const allowParallel = config.allowParallelInProgress ?? false
  const tools = ctx.require<ToolRegistry>('tools')
  const sessions = ctx.require<SessionLog>('session')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  /** 按会话保存最近一次列表；进程内缓存，缺失时从会话日志恢复。 */
  const bySession = new Map<string, Todo[]>()

  const replace = async (sessionId: string, todos: Todo[]): Promise<Todo[]> => {
    bySession.set(sessionId, todos)
    return todos
  }

  /** 读状态：内存优先，其次回放该会话最后一次 todo/write。 */
  const load = async (sessionId: string): Promise<Todo[]> => {
    const cached = bySession.get(sessionId)
    if (cached !== undefined) return cached
    let todos: Todo[] = []
    try {
      const events = await sessions.read(sessionId)
      for (const event of events) {
        if (event.type !== 'todo/write') continue
        const data = event.data as { todos?: unknown } | undefined
        todos = normalizeFromLog(data?.todos)
      }
    } catch {
      todos = []
    }
    bySession.set(sessionId, todos)
    return todos
  }

  const snapshot = async (sessionId: string): Promise<TodoSnapshot> => {
    const todos = await load(sessionId)
    return { todos, counts: countsOf(todos) }
  }

  ctx.provide<TodoService>('todo', {
    snapshot,
    async setStatus(sessionId, content, status) {
      if (!STATUSES.includes(status)) throw new Error(`任务状态非法: ${status}`)
      const todos = await load(sessionId)
      const target = todos.find((todo) => todo.content === content)
      if (!target) throw new Error(`任务不存在: ${content}`)
      if (!allowParallel && status === 'in_progress') {
        for (const todo of todos) {
          if (todo !== target && todo.status === 'in_progress') todo.status = 'pending'
        }
      }
      target.status = status
      // 界面改动同样写进会话日志，保证“模型看到的都能从日志重建”。
      const session = await sessions.open(sessionId)
      await session.append('todo/write', { todos, counts: countsOf(todos), source: 'ui' })
      bySession.set(sessionId, todos)
      return { todos, counts: countsOf(todos) }
    },
  })

  ctx.effect(() => tools.register<TodoArgs>({
    name: 'todo_write',
    description: '记录或更新多步任务列表；单步小任务不需要使用。列表整体替换，不是增量追加。',
    parameters: PARAMETERS,
    async execute(args, exec) {
      const normalized = normalizeTodos(args?.todos, allowParallel)
      if (typeof normalized === 'string') return failure(normalized)

      await replace(exec.sessionId, normalized)
      const counts = countsOf(normalized)
      await exec.emit('todo/write', { todos: normalized, counts })
      return success(
        `任务列表已更新: ${counts.pending} 待办 / ${counts.inProgress} 进行中 / ${counts.completed} 已完成`,
        { todos: normalized, counts },
      )
    },
  }))

  ctx.effect(() => attachReminder(ctx, load))

  ctx.effect(() => rpc.register(ctx, 'snapshot', {
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: { sessionId: { type: 'string' } },
      additionalProperties: false,
    },
    execute: ({ sessionId }: { sessionId: string }) => snapshot(sessionId),
  }))

  ctx.effect(() => rpc.register(ctx, 'setStatus', {
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'content', 'status'],
      properties: {
        sessionId: { type: 'string' },
        content: { type: 'string' },
        status: { type: 'string', enum: STATUSES },
      },
      additionalProperties: false,
    },
    execute: ({ sessionId, content, status }: { sessionId: string; content: string; status: TodoStatus }) => (
      ctx.require<TodoService>('todo').setStatus(sessionId, content, status)
    ),
  }))
}

/**
 * loop-hooks 由 loop 插件提供，可能比本插件后激活，也可能根本没装。
 * 因此按服务变化动态挂载：有 loop 就挂提醒，没有就只保留工具能力。
 */
function attachReminder(ctx: Context, load: (sessionId: string) => Promise<Todo[]>): () => void {
  let registration: Disposable | undefined

  const sync = (): void => {
    const hooks = ctx.get('loop-hooks')
    if (hooks && !registration) {
      registration = hooks.beforeStep(createReminderHook(load))
    } else if (!hooks && registration) {
      void registration.dispose()
      registration = undefined
    }
  }

  sync()
  const listener = ctx.onServiceChange(sync)
  return () => {
    listener.dispose()
    void registration?.dispose()
  }
}

/**
 * 未完成的列表在一次 run 的首轮注入一次（新会话或续写会话都算）：
 * 同一次 run 里反复提醒没有新信息，只会把上下文撑大。
 */
function createReminderHook(load: (sessionId: string) => Promise<Todo[]>): BeforeStepHook {
  return {
    name: 'todo-reminder',
    async beforeStep({ turn, sessionId }) {
      if (turn !== 0) return
      const todos = await load(sessionId)
      const unfinished = todos.filter((todo) => todo.status !== 'completed')
      if (unfinished.length === 0) return

      const completed = todos.length - unfinished.length
      const summary = unfinished.map((todo) => `- [${todo.status}] ${todo.content}`).join('\n')
      return [{
        role: 'user',
        content: `[系统] 上一轮未完成的任务（${completed}/${todos.length} 已完成，`
          + `${unfinished.length} 项待继续）：\n${summary}\n`
          + '如果本轮与这些任务有关就接着推进；无关时用 todo_write 提交一份新的完整列表（会整体替换旧列表）。',
        // 宿主注入的上下文：界面据此不把它当成用户输入。
        source: { kind: 'todo-reminder' },
      }]
    },
  }
}

function normalizeTodos(value: unknown, allowParallel: boolean): Todo[] | string {
  if (!Array.isArray(value)) return 'todos 必须是数组'
  const todos: Todo[] = []
  const seen = new Set<string>()
  let active = 0
  for (const item of value) {
    if (typeof item !== 'object' || item === null) return 'todos 的每一项必须是对象'
    const record = item as Record<string, unknown>
    const content = typeof record.content === 'string' ? record.content.trim() : ''
    const status = record.status
    if (!content) return '任务内容不能为空'
    if (seen.has(content)) return `任务内容重复: ${content}`
    if (typeof status !== 'string' || !STATUSES.includes(status as TodoStatus)) {
      return `任务状态非法: ${String(status)}`
    }
    seen.add(content)
    if (status === 'in_progress') active += 1
    todos.push({ content, status: status as TodoStatus })
  }
  if (!allowParallel && active > 1) {
    return `最多只能有一个进行中的任务（当前 ${active} 个）`
  }
  return todos
}
