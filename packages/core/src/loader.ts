import { readFile, readdir } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyDefaults, assertValidConfig, deepMerge, type JsonSchema } from './config.ts'
import { ApprovalBroker } from './approval.ts'
import { Context, PermissionSet } from './context.ts'
import { CredentialStore } from './credentials.ts'
import { isDisposable } from './disposable.ts'
import { errorMessage, PluginError } from './errors.ts'
import { EventBus } from './event-bus.ts'
import { GuardRegistry } from './guards.ts'
import { LlmRouter } from './llm.ts'
import { createLogger, type Logger } from './logger.ts'
import { manifestEntry, readManifest, type PluginManifest, type PluginUiSpec } from './manifest.ts'
import { PluginRpcRegistry, type PluginOperationInfo } from './plugin-rpc.ts'
import { PromptSections } from './prompt.ts'
import { RuntimeRegistry } from './runtime.ts'
import { SessionStore } from './session.ts'
import { ToolRegistry } from './tools.ts'
import { UserQuestionBroker } from './user-questions.ts'

export interface PluginEntry {
  id: string
  path?: string
  enabled?: boolean
  config?: Record<string, unknown>
}

export interface Profile {
  plugins: PluginEntry[]
  /** 扫描这些目录的直接子目录作为插件；显式条目优先，同 id 不重复加载。 */
  discover?: string[]
}

export interface KernelOptions {
  projectRoot: string
  profilePath?: string
  homeDir?: string
  /** 宿主额外提供的插件目录（如市场安装目录），与 profile.discover 合并。 */
  discoverDirs?: string[]
  /** 插件配置写回：市场组件需要把 MCP 配置持久化到用户 profile。 */
  configWriter?: (pluginId: string, config: Record<string, unknown>) => Promise<void>
  logger?: Logger
  env?: NodeJS.ProcessEnv
}

export type PluginStatus = 'pending' | 'active' | 'failed' | 'disposed' | 'disabled'

export interface PluginState {
  id: string
  kind: string
  status: PluginStatus
  inject: string[]
  missing: string[]
  error?: unknown
}

/** 供设置页使用的插件描述：元数据 + 当前配置 + 配置 schema。 */
export interface KernelPluginInfo {
  id: string
  name: string
  version: string
  kind: string
  runtime: string
  description: string
  enabled: boolean
  locked: boolean
  /** 当前工作区带自身目录标签时隐藏并锁定该插件。 */
  selfWorkspaceLock?: boolean
  status: PluginStatus
  config: Record<string, unknown>
  configSchema?: JsonSchema
  /** 声明式界面描述；没有声明的插件不贡献面板。 */
  ui?: PluginUiSpec
  /** 已注册的 RPC 操作，供宿主界面生成入口与表单。 */
  operations: PluginOperationInfo[]
  missing: string[]
  /** 失败原因：插件被隔离时给出可读说明，供设置页展示。 */
  error?: string
}

interface FunctionPluginModule {
  apply(ctx: Context, config: Record<string, unknown>): unknown
  inject?: unknown
  provides?: unknown
  Config?: JsonSchema
}

interface ServicePluginClass {
  new (ctx: Context, config: Record<string, unknown>): unknown
  inject?: unknown
  provides?: unknown
  Config?: JsonSchema
}

interface PluginModule {
  apply?: unknown
  inject?: unknown
  provides?: unknown
  Config?: JsonSchema
  default?: unknown
}

interface RuntimeState {
  entry: PluginEntry
  dir: string
  manifest: PluginManifest
  runtime: string
  module?: PluginModule
  shape?: 'function' | 'service'
  inject: string[]
  config: Record<string, unknown>
  configSchema?: JsonSchema
  status: PluginStatus
  missing: string[]
  /** 来自目录扫描而非 profile 显式声明：失败时隔离，不阻断内核。 */
  discovered: boolean
  context?: Context
  error?: unknown
}

const PROFILE_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['plugins'],
  properties: {
    discover: { type: 'array', items: { type: 'string' } },
    plugins: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id'],
        properties: {
          id: { type: 'string' },
          path: { type: 'string' },
          enabled: { type: 'boolean' },
          config: { type: 'object', additionalProperties: true },
        },
      },
    },
  },
}

/**
 * 内核：只做四件事——建服务、读清单、按依赖激活、可逆卸载。
 * 具体能力全部来自插件；内核不认识任何具体工具或模型。
 */
export class Kernel {
  readonly ctx: Context
  readonly tools: ToolRegistry
  readonly sessions: SessionStore
  readonly credentials: CredentialStore
  readonly events: EventBus
  readonly runtimes: RuntimeRegistry
  readonly llm: LlmRouter
  readonly prompt: PromptSections
  readonly rpc: PluginRpcRegistry
  readonly approval: ApprovalBroker
  readonly guards: GuardRegistry
  readonly questions: UserQuestionBroker

  readonly #projectRoot: string
  readonly #homeDir: string
  readonly #profilePath: string
  readonly #discoverDirs: string[]
  readonly #configWriter?: (pluginId: string, config: Record<string, unknown>) => Promise<void>
  readonly #logger: Logger
  /** 准备阶段就失败的插件：保留条目标识与原因，供设置页展示“哪个插件坏了”。 */
  readonly #failures: Array<{ entry: PluginEntry; error: unknown }> = []
  readonly #states: RuntimeState[] = []
  #loaded = false

  private constructor(options: Required<Pick<KernelOptions, 'projectRoot' | 'homeDir' | 'profilePath' | 'discoverDirs'>> & {
    logger: Logger
    env: NodeJS.ProcessEnv
    configWriter?: (pluginId: string, config: Record<string, unknown>) => Promise<void>
  }) {
    this.#projectRoot = options.projectRoot
    this.#homeDir = options.homeDir
    this.#profilePath = options.profilePath
    this.#discoverDirs = options.discoverDirs
    this.#configWriter = options.configWriter
    this.#logger = options.logger

    this.events = new EventBus()
    this.tools = new ToolRegistry()
    this.runtimes = new RuntimeRegistry()
    this.llm = new LlmRouter()
    this.prompt = new PromptSections()
    this.rpc = new PluginRpcRegistry()
    this.approval = new ApprovalBroker()
    this.guards = new GuardRegistry()
    this.questions = new UserQuestionBroker(this.events)
    this.sessions = new SessionStore({
      dir: join(options.homeDir, 'sessions'),
      logger: options.logger.child('session'),
    })
    this.credentials = new CredentialStore({
      file: join(options.homeDir, 'credentials.json'),
      dotenvFile: join(options.projectRoot, '.env'),
      env: options.env,
      logger: options.logger.child('credentials'),
    })
    this.ctx = new Context({
      scope: 'kernel',
      logger: options.logger,
      permissions: new PermissionSet(['*']),
    })
  }

  static async create(options: KernelOptions): Promise<Kernel> {
    const projectRoot = resolve(options.projectRoot)
    const logger = options.logger ?? createLogger('sigma-plus')
    const kernel = new Kernel({
      projectRoot,
      homeDir: options.homeDir ? resolve(options.homeDir) : join(projectRoot, '.sigma-plus'),
      profilePath: options.profilePath ? resolve(options.profilePath) : join(projectRoot, 'profiles', 'base.json'),
      logger,
      env: options.env ?? process.env,
      discoverDirs: (options.discoverDirs ?? []).map((dir) => resolve(dir)),
      ...(options.configWriter ? { configWriter: options.configWriter } : {}),
    })
    await kernel.#init()
    return kernel
  }

  get homeDir(): string {
    return this.#homeDir
  }

  get pluginStates(): readonly PluginState[] {
    return this.#states.map((state) => ({
      id: state.manifest.id,
      kind: state.manifest.kind,
      status: state.status,
      inject: [...state.inject],
      missing: [...state.missing],
      ...(state.error === undefined ? {} : { error: state.error }),
    }))
  }

  /** 设置页用的完整插件描述，包含被禁用的插件与准备阶段就失败的插件。 */
  describePlugins(): KernelPluginInfo[] {
    const active = this.#states.map((state) => ({
      id: state.manifest.id,
      name: state.manifest.name,
      version: state.manifest.version,
      kind: state.manifest.kind,
      runtime: state.runtime,
      description: state.manifest.description ?? '',
      enabled: state.entry.enabled !== false,
      locked: state.manifest.locked === true,
      ...(state.manifest.selfWorkspaceLock === true ? { selfWorkspaceLock: true } : {}),
      status: state.status,
      config: { ...state.config },
      ...(state.configSchema ? { configSchema: state.configSchema } : {}),
      ...(state.manifest.ui ? { ui: state.manifest.ui } : {}),
      operations: this.rpc.describe(state.manifest.id),
      missing: [...state.missing],
      ...(state.error === undefined ? {} : { error: errorMessage(state.error) }),
    }))
    // 清单都读不出来的插件也要露出来，否则用户只看到“少了一个插件”。
    const failed = this.#failures.map(({ entry, error }) => ({
      id: entry.id,
      name: entry.id,
      version: '0.0.0',
      kind: 'tool',
      runtime: 'node',
      description: '',
      enabled: entry.enabled !== false,
      locked: false,
      status: 'failed' as PluginStatus,
      config: {},
      operations: [],
      missing: [],
      error: errorMessage(error),
    }))
    return [...active, ...failed]
  }

  async load(): Promise<void> {
    if (this.#loaded) return

    const base = await readProfile(this.#profilePath)
    // 基础 profile 是权威清单，必须写全 path；用户覆盖层只记录差异，可以只有 id。
    assertProfile(base, this.#profilePath, true)
    const user = await readProfileIfExists(join(this.#homeDir, 'profile.json'))
    const profile = mergeProfiles(base, user)
    assertProfile(profile, this.#profilePath, false)

    const discovered = await this.#discover(this.#withDiscoverDirs(profile))
    const discoveredById = new Map(discovered.map((plugin) => [plugin.id, plugin]))
    const declaredIds = new Set(profile.plugins.map((entry) => entry.id))

    // profile 里只写 id 的覆盖项：路径从扫描结果补齐（用户启停发现的插件会走这条路）。
    const entries: PluginEntry[] = []
    const seen = new Set<string>()
    for (const entry of profile.plugins) {
      const found = entry.path ? undefined : discoveredById.get(entry.id)
      const resolved: PluginEntry | undefined = entry.path
        ? entry
        : found
          ? {
              ...found,
              ...entry,
              path: found.path,
              ...(found.config || entry.config
                ? { config: deepMerge(found.config ?? {}, entry.config ?? {}) as Record<string, unknown> }
                : {}),
            }
          : undefined
      if (!resolved) {
        if (entry.enabled !== false) {
          // 覆盖层里可能残留其它宿主（如界面插件）的条目：没有 path 就不是内核插件。
          this.#logger.warn(`忽略没有路径的插件条目: ${entry.id}`)
        }
        continue
      }
      if (seen.has(resolved.id)) throw new PluginError(`重复的插件条目 id: ${resolved.id}`)
      seen.add(resolved.id)
      entries.push(resolved)
    }
    for (const plugin of discovered) {
      if (seen.has(plugin.id)) continue
      seen.add(plugin.id)
      entries.push(plugin)
    }

    for (const entry of entries) {
      const discoveredEntry = !declaredIds.has(entry.id)
      let state: RuntimeState
      try {
        state = await this.#prepare(entry, discoveredEntry)
      } catch (error) {
        // 清单损坏、入口语法不被运行时支持等，都只影响这个插件自己：
        // profile 结构错误在更早的 assertProfile 已经中断，这里不再牺牲整个内核。
        this.#logger.error(`插件准备失败，已隔离: ${entry.id}`, error)
        this.#failures.push({ entry, error })
        continue
      }
      if (entry.enabled === false) {
        state.status = 'disabled'
        this.#logger.info(`插件已禁用: ${entry.id}`)
      }
      this.#states.push(state)
    }

    await this.#flush()

    const pending = this.#states.filter((state) => state.status === 'pending')
    // 依赖永远缺失的插件同样只隔离：内核其余能力继续可用，界面能看到缺什么。
    for (const state of pending) {
      state.status = 'failed'
      state.error = new PluginError(`依赖未就绪: ${state.missing.join(', ')}`)
      this.#logger.error(`插件未就绪，已隔离: ${state.manifest.id}（缺少 ${state.missing.join(', ')}）`)
    }

    this.#loaded = true
    const active = this.#states.filter((state) => state.status === 'active').length
    this.#logger.info(`内核加载完成: ${active}/${this.#states.length} 个插件已激活`)
  }

  async dispose(): Promise<void> {
    for (const state of [...this.#states].reverse()) {
      if (state.context) {
        try {
          await state.context.dispose()
        } catch (error) {
          this.#logger.error(`插件卸载失败: ${state.manifest.id}`, error)
        }
      }
      if (state.status === 'active') state.status = 'disposed'
    }
    this.approval.dispose()
    this.questions.dispose()
    await this.ctx.dispose()
    this.#loaded = false
  }

  async #init(): Promise<void> {
    await this.credentials.load()
    this.ctx.provide('events', this.events)
    this.ctx.provide('tools', this.tools)
    this.ctx.provide('runtimes', this.runtimes)
    this.ctx.provide('llm', this.llm)
    this.ctx.provide('prompt', this.prompt)
    this.ctx.provide('rpc', this.rpc)
    this.ctx.provide('approval', this.approval)
    this.ctx.provide('guards', this.guards)
    this.ctx.provide('questions', this.questions)
    this.ctx.provide('session', this.sessions)
    this.ctx.provide('credentials', this.credentials)
    this.ctx.provide('paths', { projectRoot: this.#projectRoot, homeDir: this.#homeDir })
    this.ctx.provide('configs', {
      get: (pluginId: string) => {
        const state = this.#states.find((item) => item.manifest.id === pluginId)
        return state ? structuredClone(state.config) : {}
      },
      set: async (pluginId: string, config: Record<string, unknown>) => {
        await this.#configWriter?.(pluginId, structuredClone(config))
        const state = this.#states.find((item) => item.manifest.id === pluginId)
        if (state) state.config = structuredClone(config)
      },
    })
  }

  /** 宿主额外给的插件目录与 profile.discover 合并，保持内核只认目录不认业务。 */
  #withDiscoverDirs(profile: Profile): Profile {
    if (this.#discoverDirs.length === 0) return profile
    return {
      ...profile,
      discover: [...new Set([...(profile.discover ?? []), ...this.#discoverDirs])],
    }
  }

  async #prepare(entry: PluginEntry, discovered = false): Promise<RuntimeState> {
    if (!entry.path) {
      throw new PluginError(`插件条目缺少 path: ${entry.id}`)
    }
    const dir = isAbsolute(entry.path) ? entry.path : resolve(this.#projectRoot, entry.path)
    const manifest = await readManifest(dir)
    if (manifest.id !== entry.id) {
      throw new PluginError(`插件条目 id (${entry.id}) 与清单 id (${manifest.id}) 不一致: ${dir}`)
    }
    const runtime = manifest.runtime ?? 'node'
    let module: PluginModule | undefined
    let shape: 'function' | 'service' | undefined
    let declarer: { inject?: unknown; Config?: JsonSchema } | undefined

    if (runtime === 'node') {
      const entryPath = resolve(dir, manifestEntry(manifest))
      try {
        module = (await import(pathToFileURL(entryPath).href)) as PluginModule
      } catch (error) {
        throw new PluginError(`导入插件入口失败: ${entryPath}`, { cause: error })
      }
      shape = resolveShape(module, manifest.id)
      declarer = shape === 'service' ? (module.default as ServicePluginClass) : module
    }

    const configSchema = declarer?.Config ?? module?.Config ?? manifest.configSchema
    const rawConfig = deepMerge({}, entry.config ?? {}) as Record<string, unknown>
    const config = (configSchema ? applyDefaults(configSchema, rawConfig) : rawConfig) as Record<string, unknown>
    if (configSchema) {
      assertValidConfig(configSchema, config, `插件 ${manifest.id}`)
    }

    return {
      entry,
      dir,
      manifest,
      runtime,
      ...(module ? { module } : {}),
      ...(shape ? { shape } : {}),
      inject: normalizeStrings(declarer?.inject ?? manifest.inject),
      config,
      ...(configSchema ? { configSchema } : {}),
      status: 'pending',
      missing: [],
      discovered,
    }
  }

  async #activate(state: RuntimeState): Promise<void> {
    const context = this.ctx.child(state.manifest.id, state.manifest.permissions ?? [], state.manifest.id)
    state.context = context
    try {
      if (state.runtime !== 'node') {
        await this.#activateExternal(state, context)
      } else if (state.shape === 'function') {
        const module = state.module
        if (!module) throw new PluginError(`插件入口缺失: ${state.manifest.id}`)
        const result = await (module as unknown as FunctionPluginModule).apply(context, state.config)
        if (typeof result === 'function') {
          context.effect(() => result as () => void)
        } else if (isDisposable(result)) {
          context.effect(() => result)
        }
      } else if (state.shape === 'service') {
        const module = state.module
        if (!module) throw new PluginError(`插件入口缺失: ${state.manifest.id}`)
        const ctor = module.default as ServicePluginClass
        const instance = new ctor(context, state.config)
        for (const name of normalizeStrings(ctor.provides)) {
          context.provide(name, instance)
        }
        const start = (instance as { start?: () => unknown }).start
        if (typeof start === 'function') {
          await start.call(instance)
        }
        const stop = (instance as { stop?: () => unknown }).stop
        if (typeof stop === 'function') {
          context.effect(() => async () => {
            await stop.call(instance)
          })
        }
      } else {
        throw new PluginError(`无法识别的插件形态: ${state.manifest.id}`)
      }
      state.status = 'active'
      state.missing = []
      this.#logger.info(`插件已激活: ${state.manifest.id}`)
      this.events.emit('plugin/active', { id: state.manifest.id, kind: state.manifest.kind })
    } catch (error) {
      state.status = 'failed'
      state.error = error
      throw new PluginError(`插件激活失败: ${state.manifest.id}`, { cause: error })
    }
  }

  async #activateExternal(state: RuntimeState, context: Context): Promise<void> {
    const runtime = this.runtimes.get(state.runtime)
    if (!runtime) {
      throw new PluginError(`运行时未就绪: ${state.runtime}（插件 ${state.manifest.id}）`)
    }
    const instance = await runtime.load({
      manifest: state.manifest,
      dir: state.dir,
      config: state.config,
      context,
    })
    context.effect(() => ({ dispose: () => instance.dispose() }))
    for (const tool of instance.tools) {
      context.effect(() => this.tools.register({
        name: tool.name,
        description: tool.description,
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
        execute: (args: Record<string, unknown>, exec) => tool.invoke(args, exec),
      }))
    }
    for (const operation of instance.operations ?? []) {
      context.effect(() => this.rpc.register(context, operation.name, {
        ...(operation.description ? { description: operation.description } : {}),
        ...(operation.inputSchema ? { inputSchema: operation.inputSchema } : {}),
        execute: (payload: unknown) => operation.invoke(payload),
      }))
    }
  }

  async #flush(): Promise<void> {
    let progressed = true
    while (progressed) {
      progressed = false
      for (const state of this.#states) {
        if (state.status !== 'pending') continue
        const missing = state.inject.filter((name) => !this.ctx.has(name))
        if (state.runtime !== 'node' && !this.#hasRuntime(state.runtime)) {
          missing.push(`runtime:${state.runtime}`)
        }
        state.missing = missing
        if (missing.length > 0) continue
        try {
          await this.#activate(state)
        } catch (error) {
          // 单个插件激活失败（入口抛错、运行时不可用等）只降级它自己。
          this.#logger.error(`插件激活失败，已隔离: ${state.manifest.id}`, error)
        }
        progressed = true
      }
    }
  }

  #hasRuntime(name: string): boolean {
    return this.runtimes.get(name) !== undefined
  }

  /**
   * 扫描 discover 目录的直接子目录：有合法 plugin.json 的就算插件。
   * UI 插件归浏览器宿主加载，内核不认领；普通目录静默跳过。
   */
  async #discover(profile: Profile): Promise<PluginEntry[]> {
    const roots = profile.discover ?? []
    const found: PluginEntry[] = []
    const seen = new Set<string>()
    for (const root of roots) {
      const dir = isAbsolute(root) ? root : resolve(this.#projectRoot, root)
      let names: string[]
      try {
        const items = await readdir(dir, { withFileTypes: true })
        names = items.filter((item) => item.isDirectory()).map((item) => item.name).sort()
      } catch (error) {
        // 安装目录在首次安装前不存在是常态，不用每次都告警。
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          this.#logger.warn(`插件发现目录不可读，已跳过: ${dir}`, error)
        }
        continue
      }
      for (const name of names) {
        const pluginDir = join(dir, name)
        let manifest: PluginManifest
        try {
          manifest = await readManifest(pluginDir)
        } catch {
          continue
        }
        if (manifest.kind === 'ui' || seen.has(manifest.id)) continue
        seen.add(manifest.id)
        found.push({ id: manifest.id, path: pluginDir })
      }
    }
    if (found.length > 0) {
      this.#logger.info(`插件发现: ${found.map((plugin) => plugin.id).join(', ')}`)
    }
    return found
  }
}

function resolveShape(module: PluginModule, id: string): 'function' | 'service' {
  if (typeof module.apply === 'function') return 'function'
  if (typeof module.default === 'function') return 'service'
  throw new PluginError(`插件 ${id} 必须导出 apply() 或默认导出服务类`)
}

function normalizeStrings(value: unknown): string[] {
  if (typeof value === 'string') return value ? [value] : []
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string')
  return []
}

async function readProfile(path: string): Promise<Profile> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    throw new PluginError(`读取 profile 失败: ${path}`, { cause: error })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new PluginError(`profile 不是合法 JSON: ${path}`, { cause: error })
  }
  assertValidConfig(PROFILE_SCHEMA, parsed, `profile ${path}`)
  return parsed as Profile
}

async function readProfileIfExists(path: string): Promise<Profile | undefined> {
  try {
    return await readProfile(path)
  } catch (error) {
    if (typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    // readProfileError 的 cause 才是 ENOENT，这里继续按缺失处理。
    if (error instanceof PluginError && isMissingFile((error as { cause?: unknown }).cause)) {
      return undefined
    }
    throw error
  }
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT'
}

export function mergeProfiles(base: Profile, patch: Profile | undefined): Profile {
  if (!patch) return base
  const byId = new Map<string, PluginEntry>()
  const order: string[] = []
  for (const entry of base.plugins) {
    byId.set(entry.id, entry)
    order.push(entry.id)
  }
  for (const entry of patch.plugins) {
    const existing = byId.get(entry.id)
    if (existing) {
      byId.set(entry.id, {
        ...existing,
        ...entry,
        config: deepMerge(existing.config ?? {}, entry.config ?? {}) as Record<string, unknown>,
      })
    } else {
      byId.set(entry.id, entry)
      order.push(entry.id)
    }
  }
  return {
    plugins: order.map((id) => {
      const entry = byId.get(id)
      if (!entry) throw new PluginError(`profile 合并失败: ${id}`)
      return entry
    }),
    ...(base.discover || patch.discover
      ? { discover: [...new Set([...(base.discover ?? []), ...(patch.discover ?? [])])] }
      : {}),
  }
}

function assertProfile(profile: Profile, source: string, requirePath: boolean): void {
  assertValidConfig(PROFILE_SCHEMA, profile, `profile ${source}`)
  if (!requirePath) return
  for (const entry of profile.plugins) {
    if (entry.enabled !== false && !entry.path) {
      throw new PluginError(`profile ${source} 中的插件 ${entry.id} 缺少 path`)
    }
  }
}
