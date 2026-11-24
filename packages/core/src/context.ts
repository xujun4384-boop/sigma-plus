import type { Agent } from './agent.ts'
import type { ApprovalBroker } from './approval.ts'
import type { CredentialStore } from './credentials.ts'
import { DisposableStore, isDisposable, toDisposable, type Disposable } from './disposable.ts'
import { PermissionError } from './errors.ts'
import { EventBus } from './event-bus.ts'
import type { GuardRegistry } from './guards.ts'
import type { LlmRouter } from './llm.ts'
import { createLogger, type Logger } from './logger.ts'
import type { LoopHooks } from './loop-hooks.ts'
import type { PluginRpcRegistry } from './plugin-rpc.ts'
import type { PromptSections } from './prompt.ts'
import type { RuntimeRegistry } from './runtime.ts'
import type { SessionStore } from './session.ts'
import type { SkillRegistry } from './skills.ts'
import type { ToolRegistry } from './tools.ts'
import type { UserQuestionBroker } from './user-questions.ts'

/**
 * 内核服务表。插件通过注入名字拿到契约，而不是 import 另一个插件。
 * 第三方插件可以用 declaration merging 扩展这张表。
 */
/** 内核提供的两个根目录；插件需要落盘自己的数据时用它，而不是猜路径。 */
export interface KernelPaths {
  projectRoot: string
  homeDir: string
}

/** 插件配置读写：市场安装 MCP 等组件时需要改写另一个插件的配置。 */
export interface PluginConfigService {
  get(pluginId: string): Record<string, unknown>
  set(pluginId: string, config: Record<string, unknown>): Promise<void>
}

export interface ServiceMap {
  tools: ToolRegistry
  session: SessionStore
  credentials: CredentialStore
  events: EventBus
  runtimes: RuntimeRegistry
  llm: LlmRouter
  agent: Agent
  rpc: PluginRpcRegistry
  approval: ApprovalBroker
  guards: GuardRegistry
  questions: UserQuestionBroker
  paths: KernelPaths
  configs: PluginConfigService
  'loop-hooks': LoopHooks
  prompt: PromptSections
  skills: SkillRegistry
}

/** 受限插件必须显式声明 service:<name> 才能取用的敏感内核服务。 */
const SENSITIVE_SERVICES = new Set(['tools', 'credentials', 'session', 'runtimes'])

export class PermissionSet {
  readonly #granted: ReadonlySet<string>

  constructor(granted: Iterable<string> = []) {
    this.#granted = new Set(granted)
  }

  /** 声明了权限清单（且不是通配全权）就进入受限模式：敏感服务需显式授权。 */
  get restricted(): boolean {
    return this.#granted.size > 0 && !this.#granted.has('*')
  }

  has(permission: string): boolean {
    if (this.#granted.has('*') || this.#granted.has(permission)) return true
    // 支持前缀通配：rpc:*、rpc:mcp-client:*。
    for (const granted of this.#granted) {
      if (granted.endsWith('*') && permission.startsWith(granted.slice(0, -1))) return true
    }
    return false
  }

  assert(permission: string): void {
    if (!this.has(permission)) {
      throw new PermissionError(`缺少权限: ${permission}`)
    }
  }

  list(): string[] {
    return [...this.#granted]
  }
}

interface SharedState {
  services: Map<string, unknown>
  events: EventBus
  serviceListeners: Set<() => void>
}

export interface ContextOptions {
  scope: string
  logger?: Logger
  permissions?: PermissionSet
  shared?: SharedState
  /** 提供该上下文的插件 id；内核激活插件时设置，子上下文继承。 */
  pluginId?: string
}

/**
 * 作用域上下文。子上下文共享服务表与事件总线，但拥有独立的撤销栈：
 * 插件卸载时只会撤销自己注册的东西。
 */
export class Context {
  readonly scope: string
  readonly pluginId: string | undefined
  readonly logger: Logger
  readonly permissions: PermissionSet
  readonly #shared: SharedState
  readonly #disposables = new DisposableStore()

  constructor(options: ContextOptions) {
    this.scope = options.scope
    this.pluginId = options.pluginId
    this.logger = options.logger ?? createLogger(options.scope)
    this.permissions = options.permissions ?? new PermissionSet()
    this.#shared = options.shared ?? {
      services: new Map(),
      events: new EventBus(),
      serviceListeners: new Set(),
    }
  }

  get events(): EventBus {
    return this.#shared.events
  }

  get<K extends keyof ServiceMap & string>(name: K): ServiceMap[K] | undefined
  get<T = unknown>(name: string): T | undefined
  get<T = unknown>(name: string): T | undefined {
    return this.#shared.services.get(name) as T | undefined
  }

  has(name: string): boolean {
    return this.#shared.services.has(name)
  }

  require<K extends keyof ServiceMap & string>(name: K): ServiceMap[K]
  require<T = unknown>(name: string): T
  require<T = unknown>(name: string): T {
    const value = this.get<T>(name)
    if (value === undefined) {
      throw new Error(`服务未就绪: ${name}（请求方 ${this.scope}）`)
    }
    if (SENSITIVE_SERVICES.has(name) && this.permissions.restricted && !this.permissions.has(`service:${name}`)) {
      throw new PermissionError(`插件 ${this.scope} 缺少服务访问权限: service:${name}`)
    }
    return value
  }

  /** 提供服务；返回值撤销后服务消失。重复提供同名服务直接报错。 */
  provide<T>(name: string, value: T): Disposable {
    if (this.#shared.services.has(name)) {
      throw new Error(`服务重复注册: ${name}（提供方 ${this.scope}）`)
    }
    this.#shared.services.set(name, value)
    this.#notifyServiceChange()
    const disposable = toDisposable(() => {
      if (this.#shared.services.get(name) === value) {
        this.#shared.services.delete(name)
        this.#notifyServiceChange()
      }
    })
    this.#disposables.add(disposable)
    return disposable
  }

  /** 注册一个随本上下文销毁的副作用。 */
  effect(fn: () => void | Disposable | (() => void | Promise<void>)): void {
    const result = fn()
    if (typeof result === 'function') {
      this.#disposables.add(toDisposable(result))
      return
    }
    if (isDisposable(result)) this.#disposables.add(result)
  }

  on<T = unknown>(type: string, handler: (payload: T) => void): void {
    this.#disposables.add(this.events.on(type, handler))
  }

  emit<T = unknown>(type: string, payload: T): void {
    this.events.emit(type, payload)
  }

  onServiceChange(listener: () => void): Disposable {
    this.#shared.serviceListeners.add(listener)
    return toDisposable(() => {
      this.#shared.serviceListeners.delete(listener)
    })
  }

  child(scope: string, permissions: Iterable<string> = [], pluginId = this.pluginId): Context {
    return new Context({
      scope: `${this.scope}/${scope}`,
      logger: this.logger.child(scope),
      permissions: new PermissionSet(permissions),
      shared: this.#shared,
      ...(pluginId === undefined ? {} : { pluginId }),
    })
  }

  async dispose(): Promise<void> {
    await this.#disposables.dispose()
  }

  #notifyServiceChange(): void {
    for (const listener of [...this.#shared.serviceListeners]) {
      try {
        listener()
      } catch {
        // 服务变化监听器失败不应影响提供者。
      }
    }
  }
}
