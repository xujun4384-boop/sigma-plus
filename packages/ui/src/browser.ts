import { UiEventBusImpl } from './events.ts'
import { UiPluginHost, type UiPluginBootEntry } from './host.ts'
import { UiRenderer } from './renderer.ts'
import {
  SlotRegistry,
  type UiContext,
  type UiCleanup,
  type UiHostBridge,
  type UiManagerApi,
  type UiPluginAdmin,
  type UiPluginChangeResult,
  type UiPluginDescriptor,
  type UiPluginInfo,
  type UiThemeMode,
} from './slots.ts'

interface BootConfig {
  plugins?: UiPluginBootEntry[]
  activeLayoutId?: string | null
  /** 外观模式：auto / dark / light。 */
  theme?: string
}

interface DesktopBridge extends UiHostBridge {
  reportReady?(summary: unknown): void
  ui?: {
    listPlugins(): Promise<UiPluginInfo[]>
    setPluginEnabled(id: string, enabled: boolean): Promise<void>
    setActiveLayout(id: string | null): Promise<void>
    getLayoutState?(id: string): Promise<Record<string, unknown>>
    setLayoutState?(id: string, state: Record<string, unknown>): Promise<void>
    getTheme?(): Promise<UiThemeMode>
    setTheme?(mode: UiThemeMode): Promise<void>
    getWatchWorkspace?(): Promise<boolean>
    setWatchWorkspace?(enabled: boolean): Promise<void>
    /** 宿主重算 UI 插件清单后推送（市场安装/卸载）。 */
    onPluginsChanged?(listener: (payload: { plugins: UiPluginBootEntry[] }) => void): UiCleanup
  }
  plugins?: {
    list(): Promise<UiPluginDescriptor[]>
    setEnabled(id: string, enabled: boolean): Promise<UiPluginChangeResult>
    setConfig(id: string, config: Record<string, unknown>): Promise<UiPluginChangeResult>
    /** 宿主保存 UI 配置后广播，插件据此就地重载。 */
    onConfigChange?(listener: (payload: unknown) => void): UiCleanup
  }
}

declare global {
  interface Window {
    __SIGMA_UI__?: BootConfig
    sigma?: DesktopBridge
  }
}

async function boot(): Promise<void> {
  const config = window.__SIGMA_UI__ ?? {}
  const plugins = config.plugins ?? []

  const root = document.documentElement

  const registry = new SlotRegistry()
  const events = new UiEventBusImpl()
  const bridge = window.sigma

  // ── 外观 ──
  const normalizeTheme = (value: unknown): UiThemeMode => (
    value === 'dark' || value === 'light' ? value : 'auto'
  )
  /** 自动模式按时间切换：19:00–08:00 深色，其余浅色（与 Sigma 副本一致）。 */
  const resolveTheme = (mode: UiThemeMode): 'dark' | 'light' => {
    if (mode !== 'auto') return mode
    const hour = new Date().getHours()
    return hour >= 19 || hour < 8 ? 'dark' : 'light'
  }
  let themeMode = normalizeTheme(config.theme)
  const applyTheme = (): void => {
    root.dataset.theme = resolveTheme(themeMode)
  }
  applyTheme()
  // 自动模式每分钟重新判定，跨 19:00 / 08:00 时自动换肤。
  window.setInterval(() => {
    if (themeMode === 'auto') applyTheme()
  }, 60_000)

  let renderer: UiRenderer | undefined
  const host = new UiPluginHost({
    registry,
    plugins,
    ...(bridge?.ui ? { bridge: bridge.ui } : {}),
    activeLayoutId: config.activeLayoutId ?? null,
    onLayoutChange: (id) => renderer?.setActiveLayout(id),
    onError: (pluginId, error) => {
      console.error(`[ui] 插件加载失败: ${pluginId}`, error)
    },
  })

  await host.start()

  // 宿主保存 UI 配置后只重载目标插件；定义保持静态，render 读取新配置。
  // 市场安装/卸载后新增或移除 UI 插件：不刷新页面，直接对齐宿主清单。
  const offPlugins = bridge?.ui?.onPluginsChanged?.((payload) => {
    if (!Array.isArray(payload?.plugins)) return
    void host.syncPlugins(payload.plugins)
  })

  const offConfig = bridge?.plugins?.onConfigChange?.((payload) => {
    const data = payload as { id?: unknown; config?: unknown } | undefined
    const id = typeof data?.id === 'string' ? data.id : ''
    const config = data?.config
    if (!id || !host.has(id)) return
    if (typeof config !== 'object' || config === null || Array.isArray(config)) return
    void host.reloadPlugin(id, config as Record<string, unknown>)
  })

  // 宿主切换工作区（包括手机端远程操作）时，转成界面插件共用的事件，
  // 已有插件都监听 workspace/changed，不需要各自新增桥方法。
  const offWorkspace = bridge?.onWorkspaceChanged?.((payload) => {
    events.emit('workspace/changed', payload)
  })

  const slotNames = registry.slots().map((slot) => slot.name)
  const ui: UiManagerApi = {
    listPlugins: () => host.listPlugins(),
    setPluginEnabled: (id, enabled) => host.setPluginEnabled(id, enabled),
    listLayouts: () => host.listLayouts(),
    getActiveLayoutId: () => host.getActiveLayoutId(),
    setActiveLayout: (id) => host.setActiveLayout(id),
    getThemeMode: () => themeMode,
    setThemeMode: (mode) => {
      themeMode = normalizeTheme(mode)
      applyTheme()
      // 纯 Web 预览没有宿主存储时只在本次会话生效。
      void bridge?.ui?.setTheme?.(themeMode).catch(() => undefined)
    },
    getLayoutState: async (id) => {
      if (bridge?.ui?.getLayoutState) {
        try {
          return await bridge.ui.getLayoutState(id)
        } catch {
          return {}
        }
      }
      // 纯 Web 预览没有宿主存储：退化为当前浏览器会话内的 localStorage。
      try {
        const raw = window.localStorage.getItem(`sigma-layout:${id}`)
        return raw ? JSON.parse(raw) as Record<string, unknown> : {}
      } catch {
        return {}
      }
    },
    setLayoutState: async (id, state) => {
      if (bridge?.ui?.setLayoutState) {
        await bridge.ui.setLayoutState(id, state)
        return
      }
      try {
        window.localStorage.setItem(`sigma-layout:${id}`, JSON.stringify(state))
      } catch {
        // 隐私模式下不可写时忽略：宽度只在本次会话生效。
      }
    },
    getWatchWorkspace: async () => {
      if (!bridge?.ui?.getWatchWorkspace) return false
      try {
        return await bridge.ui.getWatchWorkspace()
      } catch {
        return false
      }
    },
    setWatchWorkspace: async (enabled) => {
      // 纯 Web 预览没有宿主监听，调用直接忽略。
      await bridge?.ui?.setWatchWorkspace?.(enabled)
    },
    onChange: (listener) => host.onChange(listener),
  }

  const pluginAdmin: UiPluginAdmin = {
    async list() {
      if (bridge?.plugins) {
        try {
          return await bridge.plugins.list()
        } catch {
          // 桥失败时退回本地 UI 插件视图。
        }
      }
      const entries = await host.listPlugins()
      return entries.map((entry) => ({
        id: entry.id,
        ...(entry.name ? { name: entry.name } : {}),
        source: 'ui' as const,
        kind: 'ui',
        runtime: 'browser',
        enabled: entry.enabled,
        locked: entry.locked,
      }))
    },
    async setEnabled(id, enabled) {
      if (host.has(id)) {
        await host.setPluginEnabled(id, enabled)
        return {}
      }
      if (!bridge?.plugins) throw new Error('宿主未提供插件管理接口')
      return bridge.plugins.setEnabled(id, enabled)
    },
    async setConfig(id, config) {
      if (!bridge?.plugins) throw new Error('宿主未提供插件配置接口')
      // 持久化后由宿主的 config-changed 广播触发目标插件重载，避免两条路径重复重载。
      return bridge.plugins.setConfig(id, config)
    },
    onChange: (listener) => host.onChange(listener),
  }

  // 插件样式按 CSS 文本复用：重渲染会先撤销再重新注入，若真的移除元素，
  // 中间会闪一帧没有样式的界面。延迟一拍再移除，同一轮重渲染就能接上。
  const styles = new Map<string, { element: HTMLStyleElement; refs: number }>()

  const context: UiContext = {
    host: {
      plugins: plugins.map((plugin) => ({ id: plugin.id, name: plugin.name })),
      slots: slotNames,
    },
    ...(bridge ? { bridge } : {}),
    events,
    ui,
    plugins: pluginAdmin,
    get settingsPages() {
      return registry.settingsPages()
    },
    hasContributions(slot) {
      return registry.contributions(slot).length > 0
    },
    getPluginConfig(id) {
      return host.getPluginConfig(id)
    },
    get theme() {
      const current = document.documentElement.dataset.theme
      return current === 'dark' ? 'dark' : 'light'
    },
    setTheme(theme) {
      document.documentElement.dataset.theme = theme
    },
    addStyle(css) {
      let entry = styles.get(css)
      if (!entry) {
        const element = document.createElement('style')
        element.dataset.uiPluginStyle = 'inline'
        element.textContent = css
        document.head.append(element)
        entry = { element, refs: 0 }
        styles.set(css, entry)
      }
      const current = entry
      current.refs += 1

      let released = false
      return () => {
        if (released) return
        released = true
        current.refs -= 1
        if (current.refs > 0) return
        queueMicrotask(() => {
          const latest = styles.get(css)
          if (!latest || latest.refs > 0) return
          styles.delete(css)
          latest.element.remove()
        })
      }
    },
    log(message) {
      console.log(`[ui] ${message}`)
    },
  }

  renderer = new UiRenderer({
    root: document.body,
    registry,
    context,
    activeLayoutId: host.getActiveLayoutId(),
  })
  renderer.mount()
  window.addEventListener('beforeunload', () => {
    offPlugins?.()
    offConfig?.()
    offWorkspace?.()
    renderer?.unmount()
  })

  // 桌面宿主用它做启动自检；纯 Web 预览时不存在。
  setTimeout(() => {
    bridge?.reportReady?.({
      slots: registry.slots().length,
      panels: document.querySelectorAll('.ui-panel').length,
      errors: document.querySelectorAll('.ui-panel-error, .ui-layout-error').length,
    })
  }, 50)
}

void boot()
