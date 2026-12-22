import { isAbsolute, resolve, sep } from 'node:path'
import {
  errorMessage,
  failure,
  success,
  toDisposable,
  type ApprovalBroker,
  type BeforeStepHook,
  type Context,
  type Disposable,
  type GuardRegistry,
  type JsonSchema,
  type LlmMessage,
  type ToolDefinition,
  type ToolRegistry,
} from '@sigma-plus/core'
import { RunningShell, type ShellRead, type ShellWrap } from './shell.ts'

/**
 * 可选的 shell 沙箱服务（由 sandbox-windows-acl 之类插件提供）。
 * 只管“把一次调用包装成受限执行”，不认识具体沙箱实现。
 */
export interface ShellSandboxService {
  wrap(input: {
    shellPath: string
    args: readonly string[]
    cwd: string
    sessionId: string
    env?: NodeJS.ProcessEnv
  }): { command: string; args: readonly string[]; env?: NodeJS.ProcessEnv }
}

export interface ShellConfig {
  shellPath?: string
  shellArgs?: string[]
  maxOutputBytes?: number
  maxSpillBytes?: number
  spillDir?: string
  allowedRoots?: string[]
  defaultWaitMs?: number
  maxWaitMs?: number
  /** 启动子进程前清掉疑似密钥的环境变量（默认开启）。 */
  scrubEnv?: boolean
  /** 受限/越界命令等待用户批准的最长时间（毫秒）。 */
  approvalTimeoutMs?: number
}

export interface ResolvedShellSettings {
  shellPath: string
  shellArgs: readonly string[]
  maxOutputBytes: number
  maxSpillBytes: number
  spillDir: string
  allowedRoots: readonly string[]
  defaultWaitMs: number
  maxWaitMs: number
  scrubEnv: boolean
  approvalTimeoutMs: number
}

const WINDOWS = process.platform === 'win32'

export const SHELL_DEFAULTS = {
  shellPath: WINDOWS ? 'powershell.exe' : 'bash',
  shellArgs: WINDOWS ? ['-NoProfile', '-NonInteractive', '-Command'] : ['-lc'],
  /** 单流内存尾部上限：够放一屏错误，又不至于把宿主内存吃满。 */
  maxOutputBytes: 64 * 1024,
  /** spill 文件上限；超过就放弃落盘，只保留内存尾部。 */
  maxSpillBytes: 64 * 1024 * 1024,
  spillDir: '.sigma-plus/spill',
  /** 单次调用默认等待时长；到点把控制权交回模型。 */
  defaultWaitMs: 30_000,
  /** 单次等待上限，防止模型一次挂太久。 */
  maxWaitMs: 600_000,
  scrubEnv: true,
  /** 审批等待上限：默认 30 分钟，便于用户离开电脑时通过微信确认后再点。 */
  approvalTimeoutMs: 30 * 60_000,
} as const

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    shellPath: {
      type: 'string',
      default: SHELL_DEFAULTS.shellPath,
      description: `执行命令的 shell（默认 ${SHELL_DEFAULTS.shellPath}）`,
    },
    shellArgs: {
      type: 'array',
      items: { type: 'string' },
      default: SHELL_DEFAULTS.shellArgs,
      description: '传给 shell 的参数前缀；命令本身追加在最后',
    },
    maxOutputBytes: {
      type: 'integer',
      minimum: 1024,
      default: SHELL_DEFAULTS.maxOutputBytes,
      description: '单个输出流在内存中保留的尾部字节数',
    },
    maxSpillBytes: {
      type: 'integer',
      minimum: 0,
      default: SHELL_DEFAULTS.maxSpillBytes,
      description: '完整输出落盘的上限；超过则只保留内存尾部',
    },
    spillDir: {
      type: 'string',
      default: SHELL_DEFAULTS.spillDir,
      description: '完整输出落盘目录（相对会话工作目录）',
    },
    allowedRoots: {
      type: 'array',
      items: { type: 'string' },
      description: 'workdir 可用的额外根目录；默认只允许会话工作目录',
    },
    defaultWaitMs: {
      type: 'integer',
      minimum: 0,
      default: SHELL_DEFAULTS.defaultWaitMs,
      description: '单次调用默认等待时长（毫秒）；到点返回当前输出与进程 id',
    },
    maxWaitMs: {
      type: 'integer',
      minimum: 0,
      default: SHELL_DEFAULTS.maxWaitMs,
      description: '单次等待上限（毫秒）',
    },
    scrubEnv: {
      type: 'boolean',
      default: SHELL_DEFAULTS.scrubEnv,
      description: '执行命令前清除名字里含 KEY / PASSWORD / SECRET / TOKEN 的环境变量',
    },
    approvalTimeoutMs: {
      type: 'integer',
      minimum: 1000,
      default: SHELL_DEFAULTS.approvalTimeoutMs,
      title: '审批等待时长（毫秒）',
      description: '受限或越界命令等待用户批准的最长时间；默认 30 分钟，便于用户稍后确认（例如通过管家微信转达）',
    },
  },
}

export const inject = ['tools']

interface WorkspaceRuntime {
  extras(): string[]
}

interface ShellArgs extends Record<string, unknown> {
  command: string
  workdir?: string
  waitMs?: number
}

interface WaitArgs extends Record<string, unknown> {
  id: string
  waitMs?: number
}

interface KillArgs extends Record<string, unknown> {
  id: string
}

/** 结束等待时的宽限：给 close 事件留点时间，拿回最终输出。 */
const KILL_GRACE_MS = 5_000

/** 同时保留的进程上限；超出时淘汰最早结束的那条。 */
const MAX_TRACKED = 64

export type ShellOrigin = 'agent' | 'user'

/** 终端面板订阅的增量事件：开始、输出、转入后台、结束。 */
export type ShellEvent =
  | { type: 'start'; id: string; sessionId: string; origin: ShellOrigin; command: string; cwd: string }
  | { type: 'output'; id: string; stream: 'stdout' | 'stderr'; text: string }
  /** 等待窗口结束但进程仍在运行：控制权已交回调用方，它从此在后台跑。 */
  | { type: 'detach'; id: string }
  | { type: 'end'; id: string; exitCode: number | null; signal: NodeJS.Signals | null; aborted: boolean; killed: boolean }

export interface ShellRunRequest {
  command: string
  cwd: string
  sessionId: string
  origin: ShellOrigin
  waitMs?: number
  signal?: AbortSignal
}

export interface ShellRunOutcome {
  /** 是否真的执行了（被护栏拒绝时为 false）。 */
  ok: boolean
  /** 给模型或界面看的文本。 */
  content: string
  id?: string
  data?: unknown
}

export interface ShellService {
  run(request: ShellRunRequest): Promise<ShellRunOutcome>
  kill(id: string): Promise<ShellRunOutcome>
  list(): Array<{
    id: string
    sessionId: string
    command: string
    cwd: string
    origin: ShellOrigin
    running: boolean
    exitCode: number | null
  }>
  subscribe(listener: (event: ShellEvent) => void): Disposable
}

export class ShellRegistry {
  readonly #settings: ResolvedShellSettings
  readonly #shells = new Map<string, RunningShell>()
  readonly #wrap: (() => ShellWrap | undefined) | undefined

  constructor(settings: ResolvedShellSettings, wrap?: () => ShellWrap | undefined) {
    this.#settings = settings
    this.#wrap = wrap
  }

  get settings(): ResolvedShellSettings {
    return this.#settings
  }

  start(
    sessionId: string,
    input: {
      command: string
      cwd: string
      spillDir: string
      env?: NodeJS.ProcessEnv
      onChunk?: (stream: 'stdout' | 'stderr', text: string) => void
      onExit?: (state: import('./shell.ts').ShellState) => void
    },
  ): RunningShell {
    const wrap = this.#wrap?.()
    const shell = new RunningShell(sessionId, {
      command: input.command,
      cwd: input.cwd,
      spillDir: input.spillDir,
      shellPath: this.#settings.shellPath,
      shellArgs: this.#settings.shellArgs,
      maxOutputBytes: this.#settings.maxOutputBytes,
      maxSpillBytes: this.#settings.maxSpillBytes,
      ...(input.env === undefined ? {} : { env: input.env }),
      ...(wrap === undefined ? {} : { wrap }),
      ...(input.onChunk === undefined ? {} : { onChunk: input.onChunk }),
      ...(input.onExit === undefined ? {} : { onExit: input.onExit }),
    })
    this.#shells.set(shell.id, shell)
    this.#prune()
    return shell
  }

  get(id: string): RunningShell | undefined {
    return this.#shells.get(id)
  }

  list(sessionId: string): RunningShell[] {
    return [...this.#shells.values()].filter((shell) => shell.sessionId === sessionId)
  }

  /** 取出该会话里已结束、但结果还没送到模型手上的进程。 */
  drainCompleted(sessionId: string): RunningShell[] {
    const done: RunningShell[] = []
    for (const shell of this.#shells.values()) {
      if (shell.sessionId !== sessionId) continue
      if (shell.state.running || shell.delivered) continue
      shell.markDelivered()
      done.push(shell)
    }
    return done
  }

  /** 插件卸载时结束所有仍在运行的进程，避免留下孤儿。 */
  dispose(): void {
    for (const shell of this.#shells.values()) {
      if (shell.state.running) shell.kill()
    }
    this.#shells.clear()
  }

  #prune(): void {
    if (this.#shells.size <= MAX_TRACKED) return
    for (const [id, shell] of this.#shells) {
      if (this.#shells.size <= MAX_TRACKED) return
      if (shell.state.running) continue
      this.#shells.delete(id)
    }
  }
}

/**
 * shell 三件套：执行、等待/看进度、结束。
 *
 * 刻意没有「总超时」：`shell` 只等一小段就把控制权交回模型，由模型根据输出决定
 * 继续等待还是结束。死循环和卡死的进程因此都能被模型自己处理，长任务也不会被误杀。
 */
export function apply(ctx: Context, config: ShellConfig): void {
  const tools = ctx.require<ToolRegistry>('tools')
  // 沙箱插件可能晚于本插件激活，因此每次执行时再取服务。
  const sandboxWrap = (): ShellWrap | undefined => {
    const sandbox = ctx.get<ShellSandboxService>('shell-sandbox')
    return sandbox === undefined ? undefined : (input) => sandbox.wrap(input)
  }
  const registry = new ShellRegistry(resolveSettings(config), sandboxWrap)
  const extraRoots = (): readonly string[] => ctx.get<WorkspaceRuntime>('workspace')?.extras() ?? []
  const service = createShellService(ctx, registry, extraRoots)

  ctx.provide('shell', service)
  for (const tool of createShellTools(registry, extraRoots, service.run)) {
    ctx.effect(() => tools.register(tool))
  }
  ctx.effect(() => attachCompletion(ctx, registry))
  ctx.effect(() => () => registry.dispose())
}

const APPROVAL_TEXT: Record<string, string> = {
  rejected: '用户拒绝',
  timeout: '等待批准超时',
  unavailable: '没有可用的审批通道',
}

/** 名字像密钥的环境变量不传给子进程。 */
function scrubbedEnv(): NodeJS.ProcessEnv {
  const output: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/(?:KEY|PASSWORD|SECRET|TOKEN)/iu.test(key)) continue
    output[key] = value
  }
  return output
}

/**
 * 命令执行的唯一入口：护栏判定 → （必要时）审批 → 执行 → 广播增量。
 * 工具调用和终端面板都走这里，保证两侧受同一套策略约束。
 */
export function createShellService(
  ctx: Context,
  registry: ShellRegistry,
  extraRoots: () => readonly string[] = () => [],
): ShellService {
  const settings = registry.settings
  const listeners = new Set<(event: ShellEvent) => void>()
  const meta = new Map<string, { cwd: string; origin: ShellOrigin }>()
  const ended = new Set<string>()

  const emit = (event: ShellEvent): void => {
    for (const listener of [...listeners]) {
      try {
        listener(event)
      } catch {
        // 单个订阅者失败不应打断命令执行。
      }
    }
  }

  /** 进程真正结算时才发 end：可能晚于本次等待窗口。 */
  const emitEnd = (id: string, state: import('./shell.ts').ShellState): void => {
    if (ended.has(id)) return
    ended.add(id)
    emit({
      type: 'end',
      id,
      exitCode: state.exitCode,
      signal: state.signal,
      aborted: state.aborted,
      killed: state.killed,
    })
  }

  const run: ShellService['run'] = async (request) => {
    const command = request.command.trim()
    if (!command) return { ok: false, content: 'command 不能为空' }

    const guards = ctx.get<GuardRegistry>('guards')
    if (guards) {
      const decision = await guards.check({
        origin: request.origin,
        action: 'shell',
        facts: { command, cwd: request.cwd, sessionId: request.sessionId },
      })
      if (decision.kind === 'deny') {
        return { ok: false, content: `命令被安全策略拒绝: ${decision.reason}` }
      }
      if (decision.kind === 'ask') {
        const approval = ctx.get<ApprovalBroker>('approval')
        if (!approval) {
          return { ok: false, content: `需要用户批准，但当前没有可用的审批通道: ${decision.reason}` }
        }
        const answer = await approval.request({
          title: '执行命令需要批准',
          detail: `${command}\n目录: ${request.cwd}`,
          reason: decision.reason,
          // 只有会话（agent）发起的命令才归属于该会话；终端面板里用户手输的命令没有会话归属，审批应全局显示。
          ...(request.origin === 'agent' && request.sessionId ? { sessionId: request.sessionId } : {}),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
          timeoutMs: settings.approvalTimeoutMs,
        })
        if (answer !== 'allowed-once') {
          return {
            ok: false,
            content: `命令未获批准（${APPROVAL_TEXT[answer] ?? answer}），已停止执行。`
              + '请先向用户说明原因，不要尝试绕过限制。',
          }
        }
      }
    }

    const holder: { id?: string } = {}
    const shell = registry.start(request.sessionId, {
      command,
      cwd: request.cwd,
      spillDir: resolve(request.cwd, settings.spillDir),
      ...(settings.scrubEnv ? { env: scrubbedEnv() } : {}),
      onChunk: (stream, text) => {
        if (holder.id === undefined) return
        emit({ type: 'output', id: holder.id, stream, text })
      },
      onExit: (state) => {
        if (holder.id === undefined) return
        emitEnd(holder.id, state)
      },
    })
    holder.id = shell.id
    meta.set(shell.id, { cwd: request.cwd, origin: request.origin })
    emit({
      type: 'start',
      id: shell.id,
      sessionId: request.sessionId,
      origin: request.origin,
      command,
      cwd: request.cwd,
    })

    const state = await shell.wait(clampWait(request.waitMs, settings), request.signal)
    // 等待结束仍在跑，说明本次调用不会再等它：标记为后台进程。
    if (state.running) emit({ type: 'detach', id: shell.id })
    const read = shell.read()
    if (state.spawnError !== undefined) {
      return { ok: false, content: `命令未能启动: ${state.spawnError}` }
    }
    if (!state.running) shell.markDelivered()
    return { ok: true, content: render(read, shell.id), id: shell.id, data: describe(read, shell.id) }
  }

  const kill: ShellService['kill'] = async (id) => {
    const shell = registry.get(id)
    if (!shell) return { ok: false, content: `未知进程: ${id}` }
    if (shell.state.running) {
      shell.kill()
      await shell.wait(KILL_GRACE_MS)
    }
    const read = shell.read()
    shell.markDelivered()
    return { ok: true, content: render(read, shell.id), id: shell.id, data: describe(read, shell.id) }
  }

  return {
    run,
    kill,
    list() {
      return [...meta.entries()].flatMap(([id, info]) => {
        const shell = registry.get(id)
        if (!shell) return []
        return [{
          id,
          sessionId: shell.sessionId,
          command: shell.command,
          cwd: info.cwd,
          origin: info.origin,
          running: shell.state.running,
          exitCode: shell.state.exitCode,
        }]
      })
    },
    subscribe(listener) {
      listeners.add(listener)
      return toDisposable(() => {
        listeners.delete(listener)
      })
    },
  }
}

export function resolveSettings(config: ShellConfig): ResolvedShellSettings {
  return {
    shellPath: config.shellPath ?? SHELL_DEFAULTS.shellPath,
    shellArgs: config.shellArgs ?? SHELL_DEFAULTS.shellArgs,
    maxOutputBytes: config.maxOutputBytes ?? SHELL_DEFAULTS.maxOutputBytes,
    maxSpillBytes: config.maxSpillBytes ?? SHELL_DEFAULTS.maxSpillBytes,
    spillDir: config.spillDir ?? SHELL_DEFAULTS.spillDir,
    allowedRoots: config.allowedRoots ?? [],
    defaultWaitMs: config.defaultWaitMs ?? SHELL_DEFAULTS.defaultWaitMs,
    maxWaitMs: config.maxWaitMs ?? SHELL_DEFAULTS.maxWaitMs,
    scrubEnv: config.scrubEnv ?? SHELL_DEFAULTS.scrubEnv,
    approvalTimeoutMs: Math.max(1000, config.approvalTimeoutMs ?? SHELL_DEFAULTS.approvalTimeoutMs),
  }
}

export function createShellTools(
  registry: ShellRegistry,
  extraRoots: () => readonly string[] = () => [],
  run?: ShellService['run'],
): ToolDefinition[] {
  const settings = registry.settings
  // 没有注入 shell 服务时（例如单测直接构造工具），退化为直接执行，行为与旧版一致。
  const runner: ShellService['run'] = run ?? (async (request) => {
    const shell = registry.start(request.sessionId, {
      command: request.command,
      cwd: request.cwd,
      spillDir: resolve(request.cwd, settings.spillDir),
    })
    const state = await shell.wait(clampWait(request.waitMs, settings), request.signal)
    const read = shell.read()
    if (state.spawnError !== undefined) return { ok: false, content: `命令未能启动: ${state.spawnError}` }
    if (!state.running) shell.markDelivered()
    return { ok: true, content: render(read, shell.id), id: shell.id, data: describe(read, shell.id) }
  })
  return [
    shellTool(registry, settings, extraRoots, runner),
    waitTool(registry, settings),
    killTool(registry),
  ]
}

function shellTool(
  registry: ShellRegistry,
  settings: ResolvedShellSettings,
  extraRoots: () => readonly string[],
  run: ShellService['run'],
): ToolDefinition<ShellArgs> {
  return {
    name: 'shell',
    description: '在当前会话目录执行 shell 命令。最多等待 waitMs（默认 '
      + `${Math.round(settings.defaultWaitMs / 1000)} 秒）；没跑完也不杀，而是返回进程 id 和已捕获输出，`
      + '之后用 shell_wait 继续等待或看进度，用 shell_kill 结束。'
      + '非零退出码以 [exit code: N] 标记返回，不代表工具本身失败。'
      + '输出超限时只保留尾部，完整内容会写入文件并把路径告诉你。'
      + '读写文件、搜索内容请优先用 read / write / edit / glob / grep。',
    parameters: {
      command: { type: 'string', required: true, description: '要执行的命令' },
      workdir: { type: 'string', description: '工作目录；默认会话工作目录，必须在允许的根目录内' },
      waitMs: { type: 'integer', description: '本次最多等待的毫秒数；0 表示不等待，直接返回进程 id' },
    },
    async execute(args, exec) {
      try {
        const command = typeof args.command === 'string' ? args.command.trim() : ''
        if (!command) return failure('command 不能为空')

        const base = resolve(exec.cwd)
        const roots = [
          base,
          ...settings.allowedRoots.map((root) => (isAbsolute(root) ? resolve(root) : resolve(base, root))),
          ...extraRoots().map((root) => (isAbsolute(root) ? resolve(root) : resolve(base, root))),
        ]
        const cwd = args.workdir ? resolveWorkdir(base, roots, args.workdir) : base

        // 统一入口：护栏与审批都在这里生效，工具自己不再直接 spawn。
        const outcome = await run({
          command,
          cwd,
          sessionId: exec.sessionId,
          origin: 'agent',
          ...(args.waitMs === undefined ? {} : { waitMs: args.waitMs }),
          ...(exec.signal === undefined ? {} : { signal: exec.signal }),
        })
        if (!outcome.ok) return failure(outcome.content)
        return outcome.data === undefined
          ? success(outcome.content)
          : success(outcome.content, outcome.data)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }
}

function waitTool(registry: ShellRegistry, settings: ResolvedShellSettings): ToolDefinition<WaitArgs> {
  return {
    name: 'shell_wait',
    description: '等待一个由 shell 启动的进程，最多 waitMs（0 表示只看当前进度立即返回）。'
      + '返回自上次读取以来的新输出与当前状态；进程已结束时会给出退出码。',
    parameters: {
      id: { type: 'string', required: true, description: 'shell 返回的进程 id' },
      waitMs: { type: 'integer', description: '最多等待的毫秒数；0 表示只查看进度' },
    },
    async execute(args, exec) {
      const shell = registry.get(args.id)
      if (!shell) return failure(unknownShell(registry, exec.sessionId, args.id))

      const state = await shell.wait(clampWait(args.waitMs, settings), exec.signal)
      const read = shell.read()
      if (!state.running) shell.markDelivered()
      return success(render(read, shell.id), describe(read, shell.id))
    },
  }
}

function killTool(registry: ShellRegistry): ToolDefinition<KillArgs> {
  return {
    name: 'shell_kill',
    description: '结束一个由 shell 启动的进程（连同子进程），并返回最后一段输出与结束原因。',
    parameters: {
      id: { type: 'string', required: true, description: 'shell 返回的进程 id' },
    },
    async execute(args, exec) {
      const shell = registry.get(args.id)
      if (!shell) return failure(unknownShell(registry, exec.sessionId, args.id))

      if (shell.state.running) {
        shell.kill()
        await shell.wait(KILL_GRACE_MS, exec.signal)
      }
      const read = shell.read()
      shell.markDelivered()
      return success(render(read, shell.id), describe(read, shell.id))
    },
  }
}

/** 进程结束但没人来取结果时，在下一步把结果送回会话——否则输出就丢了。 */
function attachCompletion(ctx: Context, registry: ShellRegistry): () => void {
  let registration: Disposable | undefined

  const sync = (): void => {
    const hooks = ctx.get('loop-hooks')
    if (hooks && !registration) {
      registration = hooks.beforeStep(createCompletionHook(registry))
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

export function createCompletionHook(registry: ShellRegistry): BeforeStepHook {
  return {
    name: 'shell-completion',
    beforeStep({ sessionId }): LlmMessage[] | undefined {
      const done = registry.drainCompleted(sessionId)
      if (done.length === 0) return undefined
      // 必须带 source.kind：这是宿主注入的后台回执，不是用户发言。
      // 少了它，聊天界面会把它画成用户气泡，并顺带把当前这一轮切断（endTurn）。
      return done.map((shell) => ({
        role: 'user' as const,
        content: `<system-reminder>\n[后台命令已结束] ${shell.command}\n${render(shell.read(), shell.id)}\n</system-reminder>`,
        source: { kind: 'shell-completion' },
      }))
    },
  }
}

function clampWait(value: unknown, settings: ResolvedShellSettings): number {
  const requested = typeof value === 'number' && Number.isFinite(value)
    ? Math.trunc(value)
    : settings.defaultWaitMs
  return Math.max(0, Math.min(requested, settings.maxWaitMs))
}

function unknownShell(registry: ShellRegistry, sessionId: string, id: string): string {
  const known = registry.list(sessionId).map((shell) => shell.id)
  return `未知进程: ${id}${known.length > 0 ? `；可用: ${known.join(', ')}` : '（当前会话没有进程）'}`
}

function render(read: ShellRead, id: string): string {
  const parts: string[] = []
  const stdout = read.stdout.text.trimEnd()
  const stderr = read.stderr.text.trimEnd()

  if (stdout.length > 0) parts.push(stdout)
  if (read.stdout.lossy) parts.push('[部分输出已从内存丢弃，完整内容见 spill 文件]')
  if (read.stdout.truncated) parts.push(truncationNotice('stdout', read.stdout.spillPath))
  if (stderr.length > 0) {
    parts.push('[stderr]')
    parts.push(stderr)
    if (read.stderr.truncated) parts.push(truncationNotice('stderr', read.stderr.spillPath))
  }
  if (parts.length === 0) parts.push(read.state.running ? '(本段无新输出)' : '(无输出)')

  parts.push(statusLine(read.state, id))
  return parts.join('\n')
}

function truncationNotice(label: string, spillPath: string | undefined): string {
  return spillPath === undefined
    ? `[${label} 已截断，完整内容不可用]`
    : `[${label} 已截断，完整内容: ${spillPath}]`
}

/** 状态行是所有 shell 结果的统一尾部，模型据此判断下一步。 */
function statusLine(state: ShellRead['state'], id: string): string {
  // 结束原因优先于运行状态：进程树可能还有几十毫秒才真正退出。
  if (state.aborted) return '[killed: 用户取消]'
  if (state.killed) return '[killed: 已结束进程]'
  if (state.running) {
    return `[still running: ${id}]（用 shell_wait 继续等待或看进度，shell_kill 结束）`
  }
  if (state.signal !== null) return `[killed by signal: ${state.signal}]`
  return `[exit code: ${state.exitCode ?? 'unknown'}]`
}

function describe(read: ShellRead, id: string): Record<string, unknown> {
  return {
    id,
    running: read.state.running,
    exitCode: read.state.exitCode,
    signal: read.state.signal,
    aborted: read.state.aborted,
    killed: read.state.killed,
    truncated: { stdout: read.stdout.truncated, stderr: read.stderr.truncated },
    ...(read.stdout.spillPath ? { stdoutSpill: read.stdout.spillPath } : {}),
    ...(read.stderr.spillPath ? { stderrSpill: read.stderr.spillPath } : {}),
  }
}

function resolveWorkdir(base: string, roots: readonly string[], target: string): string {
  const full = isAbsolute(target) ? resolve(target) : resolve(base, target)
  const within = roots.some((root) => {
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`
    return full === root || full.startsWith(prefix)
  })
  if (!within) throw new Error(`workdir 越界: ${target}（可用根目录: ${roots.join(' | ')}）`)
  return full
}
