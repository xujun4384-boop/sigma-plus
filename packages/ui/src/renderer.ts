import type { Disposable, SlotRegistry, UiContext, UiContribution } from './slots.ts'

export interface UiRendererOptions {
  root: HTMLElement
  registry: SlotRegistry
  context: UiContext
  /** 布局挂载点；默认找 #ui-root，找不到就用 root。 */
  layoutHost?: HTMLElement
  /** 活动布局 id；为空或找不到时使用第一个布局。 */
  activeLayoutId?: string | null
}

/** 记住每个栏位上次看的是哪个面板，重渲染（例如插件启停）后不跳回去。 */
const activePanelBySlot = new Map<string, string>()

/**
 * DOM 渲染器：先渲染布局贡献，再由布局产出的 [data-ui-slot] 容器渲染面板。
 * 单个布局或面板报错只影响自己的容器，不会让整个界面白屏。
 *
 * 栏位容器标了 `data-ui-slot-rail` 且有多个面板时，渲染成「内容 + 竖排切换条」，
 * 同一时刻只显示一个面板——文件树与历史会话这类并列视图就靠它共存。
 */
export class UiRenderer {
  readonly #root: HTMLElement
  readonly #layoutHost: HTMLElement
  readonly #registry: SlotRegistry
  readonly #context: UiContext
  readonly #cleanups: Array<() => void> = []
  #subscription: Disposable | undefined
  #mounted = false
  #scheduled = false
  #activeLayoutId: string | null

  constructor(options: UiRendererOptions) {
    this.#root = options.root
    this.#layoutHost = options.layoutHost
      ?? options.root.querySelector<HTMLElement>('#ui-root')
      ?? options.root
    this.#registry = options.registry
    this.#context = options.context
    this.#activeLayoutId = options.activeLayoutId ?? null
  }

  /** 切换活动布局；同一时刻只渲染一个布局。 */
  setActiveLayout(id: string | null): void {
    if (this.#activeLayoutId === id) return
    this.#activeLayoutId = id
    if (this.#mounted) this.#render()
  }

  mount(): void {
    if (this.#mounted) return
    this.#mounted = true
    this.#subscription = this.#registry.subscribe(() => this.#schedule())
    this.#render()
  }

  refresh(): void {
    if (this.#mounted) this.#render()
  }

  unmount(): void {
    this.#mounted = false
    this.#subscription?.dispose()
    this.#subscription = undefined
    this.#disposeContributions()
  }

  #schedule(): void {
    if (this.#scheduled) return
    this.#scheduled = true
    queueMicrotask(() => {
      this.#scheduled = false
      if (this.#mounted) this.#render()
    })
  }

  #disposeContributions(): void {
    for (const cleanup of this.#cleanups.splice(0).reverse()) {
      try {
        cleanup()
      } catch {
        // 单个清理失败不应阻止其它清理。
      }
    }
  }

  #render(): void {
    this.#disposeContributions()
    this.#renderLayouts()
    this.#renderOverlays()

    const containers = this.#layoutHost.querySelectorAll<HTMLElement>('[data-ui-slot]')
    for (const container of containers) {
      const slot = container.dataset.uiSlot
      if (!slot) continue

      const contributions = this.#registry.contributions(slot)
      // 没有贡献时保留布局自带的占位内容。
      if (contributions.length === 0) continue
      container.replaceChildren()

      const tabbed = contributions.filter((item) => (item.chrome ?? 'panel') === 'panel')
      if (container.dataset.uiSlotRail === undefined || tabbed.length < 2) {
        for (const contribution of contributions) {
          container.append(this.#createPanel(contribution))
        }
        continue
      }

      const body = document.createElement('div')
      body.className = 'ui-slot-body'
      const rail = document.createElement('div')
      rail.className = 'ui-slot-rail'
      container.append(body, rail)

      const entries: Array<{ contribution: UiContribution; element: HTMLElement }> = []
      for (const contribution of contributions) {
        const element = this.#createPanel(contribution)
        body.append(element)
        if (contribution.chrome !== 'none') entries.push({ contribution, element })
      }

      const select = (id: string): void => {
        activePanelBySlot.set(slot, id)
        for (const entry of entries) entry.element.hidden = entry.contribution.id !== id
        for (const button of rail.children) {
          const element = button as HTMLElement
          if (element.dataset.slotPanel === id) element.dataset.active = 'true'
          else delete element.dataset.active
        }
      }

      for (const entry of entries) {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'ui-slot-tab'
        button.dataset.slotPanel = entry.contribution.id
        button.textContent = entry.contribution.title ?? entry.contribution.id
        button.title = entry.contribution.title ?? entry.contribution.id
        button.addEventListener('click', () => select(entry.contribution.id))
        rail.append(button)
      }

      const remembered = activePanelBySlot.get(slot)
      const initial = entries.find((entry) => entry.contribution.id === remembered)?.contribution.id
        ?? entries[0]?.contribution.id
        ?? ''
      select(initial)
    }
  }

  /**
   * 浮层：渲染到布局根节点下的 .ui-overlay 层。
   * 这一层覆盖整个布局区，所以浮层里的元素可以跨栏位拖动；
   * 放在插槽里则会被栏位容器裁掉。
   */
  #renderOverlays(): void {
    const overlays = this.#registry.overlays()
    if (overlays.length === 0) return

    const host = document.createElement('div')
    host.className = 'ui-overlay-layer'
    host.dataset.uiOverlayLayer = 'true'
    this.#layoutHost.append(host)

    for (const contribution of overlays) {
      const wrapper = document.createElement('div')
      wrapper.className = 'ui-overlay'
      wrapper.dataset.contributionId = contribution.id
      host.append(wrapper)
      try {
        const cleanup = contribution.render(wrapper, this.#context)
        if (typeof cleanup === 'function') this.#cleanups.push(cleanup)
      } catch (error) {
        wrapper.classList.add('ui-overlay-error')
        wrapper.textContent = `浮层加载失败: ${error instanceof Error ? error.message : String(error)}`
      }
    }
  }

  #createPanel(contribution: UiContribution): HTMLElement {
    const chrome = contribution.chrome ?? 'panel'
    const wrapper = document.createElement(chrome === 'none' ? 'div' : 'section')
    wrapper.className = chrome === 'none' ? 'ui-inline' : 'ui-panel'
    wrapper.dataset.contributionId = contribution.id

    if (chrome === 'panel' && contribution.title) {
      const heading = document.createElement('h2')
      heading.className = 'ui-panel-title'
      heading.textContent = contribution.title
      wrapper.append(heading)
    }

    const body = chrome === 'none' ? wrapper : document.createElement('div')
    if (chrome === 'panel') {
      body.className = 'ui-panel-body'
      wrapper.append(body)
    }

    try {
      const cleanup = contribution.render(body, this.#context)
      if (typeof cleanup === 'function') this.#cleanups.push(cleanup)
    } catch (error) {
      wrapper.classList.add(chrome === 'none' ? 'ui-inline-error' : 'ui-panel-error')
      body.textContent = `面板加载失败: ${error instanceof Error ? error.message : String(error)}`
    }

    return wrapper
  }

  #renderLayouts(): void {
    this.#layoutHost.replaceChildren()

    const layouts = this.#registry.layouts()
    const active = this.#activeLayoutId
      ? layouts.find((layout) => layout.id === this.#activeLayoutId)
      : undefined
    const chosen = active ?? layouts[0]
    if (!chosen) return

    const host = document.createElement('div')
    host.className = 'ui-layout'
    host.dataset.layoutId = chosen.id
    this.#layoutHost.append(host)

    try {
      const cleanup = chosen.render(host, this.#context)
      if (typeof cleanup === 'function') this.#cleanups.push(cleanup)
    } catch (error) {
      host.classList.add('ui-layout-error')
      host.textContent = `布局加载失败: ${error instanceof Error ? error.message : String(error)}`
    }
  }
}
