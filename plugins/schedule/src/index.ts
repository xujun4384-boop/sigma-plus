import { randomUUID } from 'node:crypto'
import {
  errorMessage,
  failure,
  success,
  type Agent,
  type Context,
  type EventBus,
  type JsonSchema,
  type KernelPaths,
  type PluginRpcRegistry,
  type SessionStore,
  type ToolParameter,
  type ToolRegistry,
} from '@sigma-plus/core'
import {
  MAX_TITLE_LENGTH,
  MIN_EVERY_SECONDS,
  nextOccurrence,
  normalizePrompt,
  normalizeTiming,
  normalizeTitle,
  type ScheduleTarget,
  type ScheduleTask,
  type TimingInput,
} from './domain.ts'
import { ScheduleStore } from './store.ts'

export interface ScheduleConfig {
  /** 展示给界面的时区提示；留空使用系统本地时区。 */
  timeZoneNote?: string
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    timeZoneNote: {
      type: 'string',
      description: '展示给界面的时区提示；留空使用系统本地时区',
    },
  },
}

export const inject = ['tools', 'rpc', 'paths', 'events']

/** 界面与工具共用的创建输入（扁平字段，便于模型填）。 */
interface CreateInput {
  title?: unknown
  prompt?: unknown
  kind?: unknown
  at?: unknown
  everySeconds?: unknown
  time?: unknown
  weekdays?: unknown
  expression?: unknown
  targetKind?: unknown
  sessionId?: unknown
  cwd?: unknown
  /** kind=after 时的相对延迟秒数。 */
  afterSeconds?: unknown
  /** 到点是否推送提醒；不传按 true 处理。 */
  notify?: unknown
  /** 创建时的模型选择；后台执行沿用它，避免退到默认适配器。 */
  provider?: unknown
  model?: unknown
  reasoning?: unknown
}

interface EditInput extends CreateInput {
  id?: unknown
  action?: unknown
  active?: unknown
}

interface ListInput {
  active?: unknown
  limit?: unknown
  offset?: unknown
}

interface TaskPage {
  items: ScheduleTask[]
  shown: number
  total: number
  limit: number
  offset: number
}

const MAX_TIMER_MS = 2_147_000_000
const DEFAULT_LIST_LIMIT = 100
const MAX_LIST_LIMIT = 500
/** agent 尚未就绪时的重试间隔。 */
const AGENT_RETRY_MS = 5_000

/**
 * 定时任务：宿主级持久化、到点投递到会话并立即执行一轮模型。
 * 任务属于宿主；面板与模型工具使用同一套管理逻辑。
 */
export async function apply(ctx: Context, config: ScheduleConfig): Promise<void> {
  const paths = ctx.require<KernelPaths>('paths')
  const tools = ctx.require<ToolRegistry>('tools')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  // 界面监听的是内核事件服务；插件 Context 的内部总线与它不是同一个实例。
  const events = ctx.require<EventBus>('events')
  const logger = ctx.logger
  const store = new ScheduleStore(paths.homeDir)
  await store.load(logger)

  const running = new Set<string>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let ticking = false
  let disposed = false

  const notify = (): void => {
    events.emit('schedule/changed', {})
  }

  const persist = async (): Promise<void> => {
    try {
      await store.save()
    } catch (error) {
      logger.error('定时任务保存失败', error)
    }
  }

  const agentReady = (): boolean => ctx.get<Agent>('agent') !== undefined

  /** 预留的新会话是否已经真正创建过（首次投递要用 newSessionId 建会话并写 meta）。 */
  async function sessionExists(id: string): Promise<boolean> {
    const sessions = ctx.get<SessionStore>('session')
    if (!sessions) return false
    try {
      return (await sessions.read(id)).length > 0
    } catch {
      return false
    }
  }

  function normalizeTarget(
    input: { targetKind?: unknown; sessionId?: unknown; cwd?: unknown },
    fallback: { sessionId?: string; cwd?: string },
  ): ScheduleTarget {
    const kind = typeof input.targetKind === 'string' && input.targetKind ? input.targetKind : 'session'
    const cwd = typeof input.cwd === 'string' && input.cwd.trim() ? input.cwd.trim() : fallback.cwd
    if (kind === 'session') {
      const sessionId = typeof input.sessionId === 'string' && input.sessionId.trim()
        ? input.sessionId.trim()
        : fallback.sessionId
      if (!sessionId) throw new Error('目标会话缺失：请在会话中创建，或显式提供 sessionId')
      return { kind: 'session', sessionId }
    }
    if (kind === 'new_once') return { kind: 'new_once', sessionId: randomUUID(), ...(cwd ? { cwd } : {}) }
    if (kind === 'new') return { kind: 'new', ...(cwd ? { cwd } : {}) }
    throw new Error(`未知的目标类型: ${kind}`)
  }

  function timingFrom(input: CreateInput, now = new Date()): TimingInput {
    switch (input.kind) {
      case 'at':
        return { kind: 'at', at: String(input.at ?? '') }
      case 'after': {
        // 相对延迟对模型更友好：不需要知道当前绝对时间。
        const seconds = Math.trunc(Number(input.afterSeconds))
        if (!Number.isFinite(seconds) || seconds <= 0) {
          throw new Error('after_seconds 必须是正整数')
        }
        if (seconds > 366 * 24 * 3600) throw new Error('after_seconds 最多一年')
        return { kind: 'at', at: new Date(now.getTime() + seconds * 1000).toISOString() }
      }
      case 'every':
        return { kind: 'every', everySeconds: Number(input.everySeconds) }
      case 'daily':
        return { kind: 'daily', time: String(input.time ?? '') }
      case 'weekly':
        return {
          kind: 'weekly',
          time: String(input.time ?? ''),
          weekdays: Array.isArray(input.weekdays) ? input.weekdays.map((day) => Number(day)) : [],
        }
      case 'cron':
        return { kind: 'cron', expression: String(input.expression ?? '') }
      default:
        throw new Error('kind 必须是 at / after / every / daily / weekly / cron')
    }
  }

  async function createTask(
    input: CreateInput,
    fallback: { sessionId?: string; cwd?: string },
    now = new Date(),
  ): Promise<ScheduleTask> {
    const title = normalizeTitle(input.title)
    const prompt = normalizePrompt(input.prompt)
    const timing = normalizeTiming(timingFrom(input, now), now)
    const target = normalizeTarget(input, fallback)
    const next = nextOccurrence(timing, now)
    if (!next) throw new Error('这条规则没有未来发生时点')
    const timestamp = now.toISOString()
    const task: ScheduleTask = {
      id: randomUUID(),
      title,
      prompt,
      timing,
      target,
      status: 'active',
      nextRun: next.toISOString(),
      createdAt: timestamp,
      updatedAt: timestamp,
      notify: input.notify !== false,
      ...optionalRoute(input),
    }
    store.upsert(task)
    await persist()
    notify()
    arm()
    return task
  }

  async function editTask(
    input: EditInput,
    now = new Date(),
  ): Promise<ScheduleTask | { id: string; deleted: true }> {
    const id = typeof input.id === 'string' ? input.id.trim() : ''
    if (!id) throw new Error('缺少任务 id')
    const task = store.get(id)
    if (!task) throw new Error(`任务不存在: ${id}`)

    if (input.action === 'delete') {
      store.remove(id)
      await persist()
      notify()
      arm()
      return { id, deleted: true }
    }

    if (input.title !== undefined) task.title = normalizeTitle(input.title)
    if (input.prompt !== undefined) task.prompt = normalizePrompt(input.prompt)
    if (input.notify !== undefined) task.notify = input.notify !== false
    if (input.kind !== undefined) {
      const timing = normalizeTiming(timingFrom(input, now), now)
      task.timing = timing
      if (task.status === 'active') {
        const next = nextOccurrence(timing, now)
        task.nextRun = next ? next.toISOString() : null
        if (!next) task.status = 'ended'
      }
    }
    if (input.targetKind !== undefined) {
      const current = task.target
      task.target = normalizeTarget(input, {
        ...(current.kind === 'session' ? { sessionId: current.sessionId } : {}),
        ...(current.kind !== 'session' && current.cwd ? { cwd: current.cwd } : {}),
      })
    }
    if (input.active !== undefined) {
      if (input.active === true) {
        const next = nextOccurrence(task.timing, now)
        task.status = next ? 'active' : 'ended'
        task.nextRun = next ? next.toISOString() : null
      } else {
        task.status = 'paused'
      }
    }
    task.updatedAt = now.toISOString()
    await persist()
    notify()
    arm()
    return task
  }

  function listTasks(input: ListInput = {}): TaskPage {
    const active = typeof input.active === 'boolean' ? input.active : undefined
    const limit = clampLimit(input.limit)
    const offset = Math.max(0, Math.trunc(Number(input.offset ?? 0)) || 0)
    const all = store.list()
      .filter((task) => active === undefined || (active ? task.status === 'active' : task.status !== 'active'))
      .sort((left, right) => {
        if (left.status !== right.status) {
          if (left.status === 'active') return -1
          if (right.status === 'active') return 1
        }
        const leftAt = left.nextRun ?? ''
        const rightAt = right.nextRun ?? ''
        if (leftAt !== rightAt) return leftAt.localeCompare(rightAt)
        return right.updatedAt.localeCompare(left.updatedAt)
      })
    const items = all.slice(offset, offset + limit)
    return { items, shown: items.length, total: all.length, limit, offset }
  }

  function viewTask(input: unknown): ScheduleTask {
    const id = typeof input === 'string' ? input.trim() : ''
    const task = id ? store.get(id) : undefined
    if (!task) throw new Error(id ? `任务不存在: ${id}` : '缺少任务 id')
    return task
  }

  async function deliver(task: ScheduleTask, now: Date, occurrence?: string): Promise<void> {
    if (disposed || running.has(task.id)) return
    running.add(task.id)
    // 到点先广播提醒：手机端只依赖这条事件，不必等模型跑完。
    events.emit('schedule/fired', {
      id: task.id,
      title: task.title,
      prompt: task.prompt,
      notify: task.notify !== false,
      at: now.toISOString(),
      ...(task.target.kind === 'new' ? {} : { sessionId: task.target.sessionId }),
    })
    const text = `[定时任务] ${task.title}\n${task.prompt}`
    const route = {
      ...(task.provider ? { provider: task.provider } : {}),
      ...(task.model ? { model: task.model } : {}),
      ...(task.reasoning ? { reasoning: task.reasoning } : {}),
    }
    try {
      const agent = ctx.get<Agent>('agent')
      if (!agent) throw new Error('agent 服务未就绪，定时任务未执行')
      // 目标会话已知时先通知界面：用户消息会立刻出现在会话里，不必等模型跑完。
      if (task.target.kind !== 'new') {
        events.emit('schedule/delivering', { id: task.id, sessionId: task.target.sessionId })
      }
      let sessionId: string
      let failure: { code: string; message: string } | undefined
      if (task.target.kind === 'session') {
        const result = await agent.run({ prompt: text, sessionId: task.target.sessionId, ...route })
        sessionId = result.sessionId
        failure = result.failure
      } else if (task.target.kind === 'new_once') {
        const cwdOption = task.target.cwd ? { cwd: task.target.cwd } : {}
        // 首次投递走 newSessionId，让会话带上 meta 与工作目录；之后复用同一会话。
        const result = await sessionExists(task.target.sessionId)
          ? await agent.run({ prompt: text, sessionId: task.target.sessionId, ...cwdOption, ...route })
          : await agent.run({ prompt: text, newSessionId: task.target.sessionId, ...cwdOption, ...route })
        sessionId = result.sessionId
        failure = result.failure
      } else {
        const result = await agent.run({
          prompt: text,
          ...(task.target.cwd ? { cwd: task.target.cwd } : {}),
          ...route,
        })
        sessionId = result.sessionId
        failure = result.failure
      }
      if (failure) throw new Error(`${failure.code}: ${failure.message}`)
      task.lastRun = { at: now.toISOString(), ok: true, sessionId, ...(occurrence ? { occurrence } : {}) }
      events.emit('schedule/delivered', { id: task.id, sessionId })
    } catch (error) {
      const message = errorMessage(error)
      task.lastRun = {
        at: now.toISOString(),
        ok: false,
        error: message,
        ...(occurrence ? { occurrence } : {}),
      }
      // 失败也要带会话 id：界面据此刷新列表并显示未读气泡，否则自动化失败是静默的。
      const targetSessionId = task.target.kind === 'new' ? undefined : task.target.sessionId
      events.emit('schedule/delivered', {
        id: task.id,
        error: message,
        ...(targetSessionId ? { sessionId: targetSessionId } : {}),
      })
      logger.warn(`定时任务执行失败: ${task.title}（${message}）`)
    } finally {
      running.delete(task.id)
    }
  }

  function advance(task: ScheduleTask, now: Date): void {
    const next = nextOccurrence(task.timing, now)
    task.updatedAt = now.toISOString()
    if (next) {
      task.nextRun = next.toISOString()
      return
    }
    task.nextRun = null
    task.status = 'ended'
  }

  async function runTask(input: unknown, now = new Date()): Promise<ScheduleTask> {
    const task = viewTask(input)
    await deliver(task, now)
    await persist()
    notify()
    return task
  }

  async function tick(): Promise<void> {
    if (disposed || ticking) return
    ticking = true
    try {
      const now = new Date()
      const due = store.list().filter((task) => (
        task.status === 'active'
        && task.nextRun !== null
        && Number.isFinite(Date.parse(task.nextRun))
        && Date.parse(task.nextRun) <= now.getTime()
      ))
      if (due.length > 0 && !agentReady()) {
        // 模型服务尚未就绪：保留任务和下一次发生时间，稍后重试。
        timer = setTimeout(() => { void tick() }, AGENT_RETRY_MS)
        timer.unref?.()
        return
      }
      for (const task of due) {
        const occurrence = task.nextRun ?? undefined
        // 同一发生时点已经投递过（重启或并发触发）：只推进，不重复执行。
        if (occurrence !== undefined && task.lastRun?.occurrence === occurrence) {
          advance(task, now)
          continue
        }
        await deliver(task, now, occurrence)
        advance(task, now)
      }
      if (due.length > 0) {
        await persist()
        notify()
      }
    } catch (error) {
      logger.error('定时任务调度失败', error)
    } finally {
      ticking = false
      arm()
    }
  }

  function arm(): void {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    const now = Date.now()
    let next: number | undefined
    for (const task of store.list()) {
      if (task.status !== 'active' || task.nextRun === null) continue
      const at = Date.parse(task.nextRun)
      if (!Number.isFinite(at)) continue
      if (next === undefined || at < next) next = at
    }
    if (next === undefined) return
    let delay = Math.max(0, next - now)
    if (delay === 0 && !agentReady()) delay = AGENT_RETRY_MS
    timer = setTimeout(() => { void tick() }, Math.min(delay, MAX_TIMER_MS))
    timer.unref?.()
  }

  // 启动时处理停机期间错过的任务，并把定时器支起来。
  void tick()
  ctx.effect(() => ctx.onServiceChange(() => {
    if (agentReady()) void tick()
  }))
  ctx.effect(() => () => {
    disposed = true
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  })

  const bridge: ToolBridge = {
    create: (input, exec) => createTask({
      ...input,
      provider: input.provider ?? exec.provider,
      model: input.model ?? exec.model,
      reasoning: input.reasoning ?? exec.reasoning,
    }, { sessionId: exec.sessionId, cwd: exec.cwd }),
    list: (input) => listTasks(input),
    view: (input) => viewTask(input),
    edit: (input) => editTask(input),
  }
  registerTools(ctx, tools, bridge)

  ctx.effect(() => rpc.register(ctx, 'list', {
    description: '列出定时任务，活动任务在前',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        active: { type: 'boolean' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIST_LIMIT },
        offset: { type: 'integer', minimum: 0 },
      },
    },
    execute: (payload: ListInput | undefined) => listTasks(payload ?? {}),
  }))

  ctx.effect(() => rpc.register(ctx, 'create', {
    description: '创建定时任务：到点把指令投递到会话并立即执行一轮',
    execute: (payload: CreateInput | undefined) => createTask(payload ?? {}, {}),
  }))

  ctx.effect(() => rpc.register(ctx, 'edit', {
    description: '修改、暂停、恢复或删除定时任务',
    execute: (payload: EditInput | undefined) => editTask(payload ?? {}),
  }))

  ctx.effect(() => rpc.register(ctx, 'run', {
    description: '立即执行一次定时任务，不改变下一次发生时间',
    inputSchema: {
      type: 'object',
      required: ['id'],
      additionalProperties: false,
      properties: { id: { type: 'string' } },
    },
    execute: (payload: { id: string }) => runTask(payload.id),
  }))

  if (config.timeZoneNote) logger.info(`定时任务时区提示: ${config.timeZoneNote}`)
}

interface ToolBridge {
  create(
    input: CreateInput,
    exec: { sessionId: string; cwd: string; provider?: string; model?: string; reasoning?: string },
  ): Promise<ScheduleTask>
  list(input: ListInput): TaskPage
  view(input: unknown): ScheduleTask
  edit(input: EditInput): Promise<ScheduleTask | { id: string; deleted: true }>
}

/** 只保留模型路由里非空的三项，写入任务供后台执行沿用。 */
function optionalRoute(input: CreateInput): { provider?: string; model?: string; reasoning?: string } {
  const pick = (value: unknown): string | undefined => (
    typeof value === 'string' && value.trim() ? value.trim() : undefined
  )
  const provider = pick(input.provider)
  const model = pick(input.model)
  const reasoning = pick(input.reasoning)
  return {
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(reasoning ? { reasoning } : {}),
  }
}

/** 时间规则的模型参数；`kind` 在创建时必填，编辑时可选。 */
const KIND_FIELD: ToolParameter = {
  type: 'string',
  enum: ['at', 'after', 'every', 'daily', 'weekly', 'cron'],
  description: '时间规则：at 绝对时间、after 相对延迟、every 固定间隔、daily 每天、weekly 每周、cron 五段表达式',
}

const TIMING_FIELDS: Record<string, ToolParameter> = {
  kind: KIND_FIELD,
  at: { type: 'string', description: 'kind=at 时必填：ISO 时间，必须晚于当前时间' },
  after_seconds: {
    type: 'integer',
    description: 'kind=after 时必填：从现在起延迟多少秒执行，适合"半小时后回来看看"这类场景',
  },
  every_seconds: { type: 'integer', description: `kind=every 时必填：间隔秒数，至少 ${MIN_EVERY_SECONDS}` },
  time: { type: 'string', description: 'kind=daily/weekly 时必填：本地时间 HH:mm 或 HH:mm:ss' },
  weekdays: {
    type: 'array',
    items: { type: 'integer' },
    description: 'kind=weekly 时必填：1-7，周一为 1，周日为 7',
  },
  expression: { type: 'string', description: 'kind=cron 时必填：五段 Cron（分 时 日 月 周）' },
}

const TARGET_FIELDS: Record<string, ToolParameter> = {
  target_kind: {
    type: 'string',
    enum: ['session', 'new_once', 'new'],
    description: '投递目标：session 当前会话、new_once 新会话并复用、new 每次新会话；默认当前会话',
  },
  session_id: { type: 'string', description: 'target_kind=session 时的会话 id；默认当前会话' },
  cwd: { type: 'string', description: '新建会话时的工作目录；默认当前会话目录' },
}

/** 四个模型工具；参数保持扁平，模型不需要嵌套结构。 */
function registerTools(ctx: Context, tools: ToolRegistry, bridge: ToolBridge): void {
  ctx.effect(() => tools.register<Record<string, unknown>>({
    name: 'schedule_create',
    description: '创建定时任务。到点把指令作为用户消息投递到目标会话，并立即执行一轮模型。'
      + '只在用户明确要求定时执行时使用。',
    parameters: {
      title: { type: 'string', required: true, description: `任务名称，最多 ${MAX_TITLE_LENGTH} 字` },
      prompt: { type: 'string', required: true, description: '每次到点时执行的指令' },
      ...TIMING_FIELDS,
      kind: { ...KIND_FIELD, required: true },
      ...TARGET_FIELDS,
      notify: { type: 'boolean', description: '到点是否推送提醒，默认 true' },
    },
    async execute(args, exec) {
      try {
        const task = await bridge.create(asCreateInput(args), exec)
        return success(JSON.stringify(task, null, 2), task)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<Record<string, unknown>>({
    name: 'schedule_list',
    description: '列出定时任务，活动任务在前。',
    parameters: {
      active: { type: 'boolean', description: 'true 只看活动任务，false 只看暂停与已结束' },
      limit: { type: 'integer', description: `返回条数，默认 ${DEFAULT_LIST_LIMIT}，最多 ${MAX_LIST_LIMIT}` },
      offset: { type: 'integer', description: '跳过的条数' },
    },
    async execute(args) {
      const page = bridge.list(asListInput(args))
      return success(JSON.stringify(page, null, 2), page)
    },
  }))

  ctx.effect(() => tools.register<Record<string, unknown>>({
    name: 'schedule_view',
    description: '按 id 查看一条定时任务。',
    parameters: { id: { type: 'string', required: true, description: '任务 id' } },
    async execute(args) {
      try {
        const task = bridge.view(args.id)
        return success(JSON.stringify(task, null, 2), task)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<Record<string, unknown>>({
    name: 'schedule_edit',
    description: '修改、暂停、恢复或删除定时任务。更新时只传要改的字段。',
    parameters: {
      id: { type: 'string', required: true, description: '任务 id' },
      action: { type: 'string', required: true, enum: ['update', 'delete'], description: 'update 或 delete' },
      active: { type: 'boolean', description: 'false 暂停，true 恢复并重算下一次发生时间' },
      title: { type: 'string', description: '新的任务名称' },
      prompt: { type: 'string', description: '新的指令' },
      ...TIMING_FIELDS,
      ...TARGET_FIELDS,
      notify: { type: 'boolean', description: '到点是否推送提醒' },
    },
    async execute(args) {
      try {
        const result = await bridge.edit(asEditInput(args))
        return success(JSON.stringify(result, null, 2), result)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))
}

/** 工具参数用 snake_case，内部统一成扁平 camelCase。 */
function asCreateInput(args: Record<string, unknown>): CreateInput {
  return {
    title: args.title,
    prompt: args.prompt,
    kind: args.kind,
    at: args.at,
    afterSeconds: args.after_seconds,
    everySeconds: args.every_seconds,
    time: args.time,
    weekdays: args.weekdays,
    expression: args.expression,
    targetKind: args.target_kind,
    sessionId: args.session_id,
    cwd: args.cwd,
    notify: args.notify,
  }
}

function asEditInput(args: Record<string, unknown>): EditInput {
  return {
    ...asCreateInput(args),
    id: args.id,
    action: args.action,
    active: args.active,
  }
}

function asListInput(args: Record<string, unknown>): ListInput {
  return { active: args.active, limit: args.limit, offset: args.offset }
}

function clampLimit(value: unknown): number {
  const number = Math.trunc(Number(value ?? DEFAULT_LIST_LIMIT))
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_LIST_LIMIT
  return Math.min(number, MAX_LIST_LIMIT)
}
