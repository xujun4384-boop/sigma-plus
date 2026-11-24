import type {
  Disposable,
  SlotRegistry,
  UiCleanup,
  UiLayoutInfo,
  UiManagerBridge,
  UiPluginDefinition,
  UiPluginInfo,
} from './slots.ts'

export interface UiPluginBootEntry {
  id: string
  name?: string
  url: string
  enabled?: boolean
  locked?: boolean
  /** 宿主算好的有效配置；插件通过 context.getPluginConfig 读取。 */
  config?: Record<string, unknown>
}

export interface UiPluginHostOptions {
  registry: SlotRegistry
  plugins: UiPluginBootEntry[]
  bridge?: UiManagerBridge
  /** 启动时的活动布局 id；不会触发持久化。 */
  activeLayoutId?: string | null
  onLayoutChange?: (id: string | null) => void
  onError?: (pluginId: string, error: unknown) => void
}

/**
 * UI 插件宿主：负责按 id 动态加载/卸载插件，并管理活动布局。
 * 持久化交给 preload 桥；纯 Web 预览时退化为仅当前会话生效。
 */
export class UiPluginHost {
  readonly #registry: SlotRegistry
  readonly #entries = new Map<string, UiPluginBootEntry>()
  readonly #definitions = new Map<string, UiPluginDefinition>()
  readonly #handles = new Map<string, Disposable>()
  readonly #listeners = new Set<() => void>()
  /** 每个插件串行执行启停与重载，避免并发导入互相覆盖。 */
  readonly #queues = new Map<string, Promise<void>>()
  /** 代次：卸载后，尚未完成的旧 import 不得再注册。 */
  readonly #generations = new Map<string, number>()
  readonly #bridge: UiManagerBridge | undefined
  readonly #onLayoutChange: ((id: string | null) => void) | undefined
  readonly #onError: ((pluginId: string, error: unknown) => void) | undefined
  #activeLayoutId: string | null = null

  constructor(options: UiPluginHostOptions) {
    this.#registry = options.registry
    this.#bridge = options.bridge
    this.#onLayoutChange = options.onLayoutChange
    this.#onError = options.onError
    for (const plugin of options.plugins) {
      this.#entries.set(plugin.id, { ...plugin })
    }
    this.#activeLayoutId = options.activeLayoutId ?? null
  }

  get activeLayoutId(): string | null {
    return this.#activeLayoutId
  }

  has(id: string): boolean {
    return this.#entries.has(id)
  }

  async start(): Promise<void> {
    for (const entry of this.#entries.values()) {
      if (entry.enabled === false) continue
      try {
        await this.#load(entry)
      } catch (error) {
        entry.enabled = false
        this.#onError?.(entry.id, error)
      }
    }
  }

  async listPlugins(): Promise<UiPluginInfo[]> {
    if (this.#bridge) {
      try {
        return await this.#bridge.listPlugins()
      } catch {
        // 桥失败时退回本地视图。
      }
    }
    return [...this.#entries.values()].map((entry) => ({
      id: entry.id,
      ...(entry.name ? { name: entry.name } : {}),
      enabled: entry.enabled !== false,
      locked: entry.locked === true,
    }))
  }

  async setPluginEnabled(id: string, enabled: boolean): Promise<void> {
    const entry = this.#entries.get(id)
    if (!entry) throw new Error(`未知 UI 插件: ${id}`)
    if (entry.locked && !enabled) {
      throw new Error(`插件已锁定，不能禁用: ${id}`)
    }
    await this.#serialize(id, async () => {
      if (this.#bridge) await this.#bridge.setPluginEnabled(id, enabled)
      if (enabled) {
        await this.#load(entry)
        entry.enabled = true
      } else {
        this.#unload(id)
        entry.enabled = false
      }
    })
    this.#notify()
  }

  /** 读取宿主保存的有效配置；未声明配置的插件得到空对象。 */
  getPluginConfig(id: string): Readonly<Record<string, unknown>> {
    return this.#entries.get(id)?.config ?? {}
  }

  /**
   * 用宿主的完整插件条目对齐当前加载状态：新增的加载、消失的卸下、配置变化的重载。
   * 用于市场安装/卸载后不刷新整个页面也能出现新面板。
   */
  async syncPlugins(entries: readonly UiPluginBootEntry[]): Promise<void> {
    const next = new Map(entries.map((entry) => [entry.id, entry]))

    for (const id of [...this.#entries.keys()]) {
      if (next.has(id)) continue
      await this.#serialize(id, async () => {
        this.#unload(id)
        this.#definitions.delete(id)
        this.#entries.delete(id)
      })
    }

    for (const entry of next.values()) {
      const existing = this.#entries.get(entry.id)
      if (!existing) {
        this.#entries.set(entry.id, { ...entry })
        if (entry.enabled !== false) {
          await this.#serialize(entry.id, () => this.#load(entry))
        }
        continue
      }
      const configChanged = JSON.stringify(existing.config ?? {}) !== JSON.stringify(entry.config ?? {})
      const wasEnabled = existing.enabled !== false
      this.#entries.set(entry.id, { ...existing, ...entry })
      if (entry.enabled === false) {
        await this.#serialize(entry.id, async () => {
          this.#unload(entry.id)
        })
        continue
      }
      if (!wasEnabled || !this.#handles.has(entry.id)) {
        await this.#serialize(entry.id, () => this.#load(entry))
        continue
      }
      if (configChanged) await this.reloadPlugin(entry.id, entry.config ?? {})
    }

    this.#notify()
  }

  /**
   * 应用新配置并只重载目标插件。
   * 定义保持静态，render 每次都会重新读取 context.getPluginConfig。
   */
  async reloadPlugin(id: string, config: Record<string, unknown>): Promise<void> {
    const entry = this.#entries.get(id)
    if (!entry) throw new Error(`未知 UI 插件: ${id}`)
    await this.#serialize(id, async () => {
      entry.config = { ...config }
      this.#unload(id)
      // 已禁用的插件只更新配置，不能被这次重载重新挂载。
      if (entry.enabled !== false) await this.#load(entry)
    })
    this.#notify()
  }

  listLayouts(): UiLayoutInfo[] {
    return this.#registry.layouts().map((layout) => ({
      id: layout.id,
      pluginId: layout.pluginId,
    }))
  }

  getActiveLayoutId(): string | null {
    return this.#activeLayoutId
  }

  async setActiveLayout(id: string | null): Promise<void> {
    if (this.#bridge) await this.#bridge.setActiveLayout(id)
    this.#activeLayoutId = id
    this.#onLayoutChange?.(id)
    this.#notify()
  }

  onChange(listener: () => void): UiCleanup {
    this.#listeners.add(listener)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  async #load(entry: UiPluginBootEntry): Promise<void> {
    if (this.#handles.has(entry.id)) return
    const generation = (this.#generations.get(entry.id) ?? 0) + 1
    this.#generations.set(entry.id, generation)
    let definition = this.#definitions.get(entry.id)
    if (!definition) {
      const module = await import(/* @vite-ignore */ entry.url)
      // 导入期间插件可能已被卸载或重载，旧代次不得再注册。
      if (this.#generations.get(entry.id) !== generation) return
      definition = ((module as { default?: UiPluginDefinition }).default ?? module) as UiPluginDefinition
      this.#definitions.set(entry.id, definition)
    }
    if (this.#generations.get(entry.id) !== generation) return
    this.#handles.set(entry.id, this.#registry.registerPlugin(definition))
  }

  #unload(id: string): void {
    this.#generations.set(id, (this.#generations.get(id) ?? 0) + 1)
    const handle = this.#handles.get(id)
    if (!handle) return
    handle.dispose()
    this.#handles.delete(id)
  }

  /** 同一插件的启停与重载串行执行，避免并发导入产生重复注册。 */
  #serialize<T>(id: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#queues.get(id) ?? Promise.resolve()
    const run = previous.then(task, task)
    this.#queues.set(id, run.then(() => undefined, () => undefined))
    return run
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      } catch {
        // 单个订阅者失败不影响其它订阅者。
      }
    }
  }
}
