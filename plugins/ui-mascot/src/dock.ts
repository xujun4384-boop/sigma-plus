/**
 * 可拖动的吉祥物容器。
 *
 * 位置持久化走宿主已有的布局状态接口（context.ui.setLayoutState），
 * 和 ui-layout-default 存栏宽是同一套机制：插件不用自己管磁盘。
 *
 * 交互
 * ────
 *  · 按住拖动 → 自由摆放，松手落位并持久化
 *  · 双击 → 回到默认锚点（输入框右上角）
 *  · 滚轮 → 缩放（0.6× ~ 2.4×）
 *
 * 锚点用「相对容器边界的百分比 + 吸附边」描述，
 * 这样窗口尺寸变化后吉祥物仍然贴在它该在的角落，而不是漂在旧坐标上。
 */

export const DEFAULT_SCALE = 1
export const MIN_SCALE = 0.6
export const MAX_SCALE = 2.4

/**
 * dock 基准高度（px），实际大小 = 基准 × scale。
 * SVG 的 viewBox 是 150×112，容器按同比例留出宽度，避免上下留白导致看着变小。
 */
export const DOCK_BASE = 84
export const DOCK_RATIO = 150 / 112

/**
 * 默认锚点：贴在父容器右下角。
 * offsetY 为负让吉祥物浮在输入框上方一点，避免被输入框边框压住；
 * offsetX 为负让开「发送」按钮。
 */
export const DEFAULT_ANCHOR = {
  xPct: 100,
  yPct: 100,
  alignRight: true,
  alignBottom: true,
  scale: DEFAULT_SCALE,
  offsetX: -86,
  offsetY: -78,
}

export const DRAG_CSS = `
.sm-dock {
  position: absolute;
  z-index: 30;
  width: 64px;
  height: 64px;
  display: grid;
  place-items: center;
  cursor: grab;
  touch-action: none;
  transition: transform .12s ease-out;
  /*
   * 浮层本身 pointer-events:none（免得挡住底下的聊天区），
   * 这里要显式打开：pointer-events 是继承属性，
   * 不写 auto 就会继承浮层的 none，吉祥物点不到也拖不动。
   */
  pointer-events: auto;
}
.sm-dock * { pointer-events: auto; }
.sm-dock[data-dragging="true"] {
  cursor: grabbing;
  transition: none;
  z-index: 60;
}
.sm-dock .sm-root {
  width: 100%;
  height: 100%;
  filter: drop-shadow(0 6px 14px rgba(0, 0, 0, .45));
}
.sm-dock .sm-root .sm-svg {
  width: 100%;
  height: 100%;
}
.sm-dock:hover .sm-root { transform: scale(1.06); }
.sm-dock[data-dragging="true"] .sm-root { transform: scale(1.1); }
.sm-dock .sm-tip {
  position: absolute;
  bottom: calc(100% + 6px);
  left: 50%;
  transform: translateX(-50%);
  padding: 3px 8px;
  border-radius: 999px;
  background: var(--surface, #202124);
  border: 1px solid var(--border, #3A3D42);
  color: var(--text, #E8EAED);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
  opacity: 0;
  pointer-events: none;
  transition: opacity .15s;
}
.sm-dock:hover .sm-tip { opacity: 1; }
`

/** 锚点：相对父容器的百分比坐标 + 对齐边 + 微调偏移。 */

/** 锚点：百分比坐标 + 对齐边 + 微调偏移。 */
export interface MascotAnchor {
  xPct: number
  yPct: number
  alignRight?: boolean
  alignBottom?: boolean
  scale?: number
  offsetX?: number
  offsetY?: number
}

/** 可拖动容器依赖的最小接口：只要能拿到 SVG 与容器。 */
export interface DockMascotLike {
  svg: SVGElement
  host: HTMLElement
}

export interface DraggableDockOptions {
  /** 坐标系容器：吉祥物在它里面绝对定位。 */
  parent: HTMLElement
  mascot: DockMascotLike
  /** 悬浮提示文字。 */
  stateLabel?: string
  /** 位置持久化回调。 */
  persist?: (stateKey: string, anchor: MascotAnchor) => void
  anchor?: MascotAnchor
  stateKey?: string
  /**
   * 默认位置的参考元素：吉祥物先按它算出初始落点，
   * 之后拖动就以 parent 为坐标系自由摆放。
   * 可以稍后用 setReference 换掉（输入区是异步就绪的）。
   */
  reference?: HTMLElement
}

export interface DraggableDock {
  dock: HTMLElement
  readonly anchor: MascotAnchor
  restore(saved: unknown): void
  setLabel(text: string): void
  setReference(element: HTMLElement | undefined): void
  destroy(): void
}

export function createDraggableDock(options: DraggableDockOptions): DraggableDock {
  const {
    parent,
    mascot,
    stateLabel,
    persist,
    anchor = DEFAULT_ANCHOR,
    stateKey = 'mascot',
    reference,
  } = options

  let refElement: HTMLElement | undefined = reference

  if (!document.getElementById('sm-dock-style')) {
    const style = document.createElement('style')
    style.id = 'sm-dock-style'
    style.textContent = DRAG_CSS
    document.head.append(style)
  }

  const dock = document.createElement('div')
  dock.className = 'sm-dock'
  dock.dataset.dragging = 'false'
  dock.title = '拖动可摆放 · 双击复位 · 滚轮缩放'

  const tip = document.createElement('div')
  tip.className = 'sm-tip'
  tip.textContent = stateLabel ?? ''

  dock.append(mascot.host ?? mascot.svg.parentElement ?? mascot.svg, tip)
  parent.append(dock)

  let current: MascotAnchor = { ...anchor }
  let scale: number = current.scale ?? DEFAULT_SCALE

  /** 按当前锚点与缩放摆放。 */
  /**
   * 用参考元素算出初始锚点（换算到 parent 坐标系）。
   *
   * 贴的是参考元素的**右上角**，不是右下角：输入框很矮，
   * 贴右下角会让吉祥物整个压在输入区下面；
   * 贴右上角则像「站在输入框旁边」，既不挡输入文字，也看得见。
   */
  const computeAnchorFromReference = (): MascotAnchor => {
    if (!refElement) return { ...anchor }
    const refRect = refElement.getBoundingClientRect()
    const parentRect = parent.getBoundingClientRect()
    if (refRect.width === 0 || refRect.height === 0 || parentRect.width === 0) return { ...anchor }
    const xPct = Math.round(((refRect.right - parentRect.left) / parentRect.width) * 100)
    const yPct = Math.round(((refRect.top - parentRect.top) / parentRect.height) * 100)
    return {
      ...anchor,
      xPct,
      yPct,
      alignRight: true,
      alignBottom: false,
      // 往上抬一点，吉祥物跨在输入框上沿，不挡住输入文字。
      offsetX: -6,
      offsetY: -10,
    }
  }

  const place = (): void => {
    const rect = parent.getBoundingClientRect()
    const size = DOCK_BASE * scale
    const offsetX = current.offsetX ?? 0
    const offsetY = current.offsetY ?? 0
    const width = size * DOCK_RATIO
    const left = (current.xPct / 100) * rect.width - (current.alignRight ? width : 0) + offsetX
    const top = (current.yPct / 100) * rect.height - (current.alignBottom ? size : 0) + offsetY
    dock.style.left = `${Math.round(left)}px`
    dock.style.top = `${Math.round(top)}px`
    dock.style.width = `${Math.round(width)}px`
    dock.style.height = `${Math.round(size)}px`
    if (mascot.svg) {
      mascot.svg.removeAttribute('width')
      mascot.svg.removeAttribute('height')
    }
  }

  /** 把当前落点换算回百分比锚点。 */
  const captureAnchor = (): void => {
    const rect = parent.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const dockRect = dock.getBoundingClientRect()
    const left = dockRect.left - rect.left
    const top = dockRect.top - rect.top
    current.xPct = Math.round(Math.min(100, Math.max(0, (left / rect.width) * 100)))
    current.yPct = Math.round(Math.min(100, Math.max(0, (top / rect.height) * 100)))
    // 拖过之后就不再按边对齐，改用绝对百分比 + 零偏移。
    current.alignRight = false
    current.alignBottom = false
    current.offsetX = 0
    current.offsetY = 0
  }

  // ── 拖动 ──
  /** 用户是否亲手拖过：拖过之后就不再自动重置位置。 */
  let userMoved = false
  /** 已从持久化数据恢复过用户位置：这时不再用参考元素覆盖。 */
  let restored = false
  let dragging = false
  let startX = 0
  let startY = 0
  let originLeft = 0
  let originTop = 0

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return
    dragging = true
    dock.dataset.dragging = 'true'
    startX = event.clientX
    startY = event.clientY
    const rect = dock.getBoundingClientRect()
    originLeft = rect.left
    originTop = rect.top
    document.body.style.userSelect = 'none'
    event.preventDefault()
  }

  const onPointerMove = (event: PointerEvent): void => {
    if (!dragging) return
    const dx = event.clientX - startX
    const dy = event.clientY - startY
    const parentRect = parent.getBoundingClientRect()
    const dockRect = dock.getBoundingClientRect()
    const maxLeft = Math.max(0, parentRect.width - dockRect.width)
    const maxTop = Math.max(0, parentRect.height - dockRect.height)
    const nextLeft = Math.min(maxLeft, Math.max(0, originLeft - parentRect.left + dx))
    const nextTop = Math.min(maxTop, Math.max(0, originTop - parentRect.top + dy))
    dock.style.left = `${Math.round(nextLeft)}px`
    dock.style.top = `${Math.round(nextTop)}px`
  }

  const onPointerUp = (): void => {
    if (!dragging) return
    dragging = false
    dock.dataset.dragging = 'false'
    document.body.style.userSelect = ''
    captureAnchor()
    userMoved = true
    persist?.(stateKey, current)
  }

  // ── 双击复位 ──
  // 回到「贴着参考元素」的位置；有参考元素时用它重算，
  // 没有就退回默认锚点。
  const onDoubleClick = (): void => {
    current = refElement ? computeAnchorFromReference() : { ...DEFAULT_ANCHOR, scale }
    scale = current.scale ?? DEFAULT_SCALE
    userMoved = false
    restored = false
    place()
    persist?.(stateKey, current)
  }

  // ── 滚轮缩放 ──
  const onWheel = (event: WheelEvent): void => {
    event.preventDefault()
    const next = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * (event.deltaY > 0 ? 0.92 : 1.08)))
    scale = next
    current.scale = next
    place()
    persist?.(stateKey, current)
  }

  dock.addEventListener('pointerdown', onPointerDown)
  document.addEventListener('pointermove', onPointerMove)
  document.addEventListener('pointerup', onPointerUp)
  document.addEventListener('pointercancel', onPointerUp)
  dock.addEventListener('dblclick', onDoubleClick)
  dock.addEventListener('wheel', onWheel, { passive: false })

  const onResize = (): void => place()
  window.addEventListener('resize', onResize)

  const api: DraggableDock = {
    dock,
    get anchor() { return { ...current } },
    /** 从持久化数据恢复位置。 */
    restore(saved: unknown) {
      if (!saved || typeof saved !== 'object') return
      const data = saved as Record<string, unknown>
      const { xPct, yPct, alignRight, alignBottom, scale: s, offsetX, offsetY } = data
      if (typeof xPct === 'number' && Number.isFinite(xPct)
        && typeof yPct === 'number' && Number.isFinite(yPct)) {
        current = {
          xPct, yPct,
          alignRight: alignRight === true,
          alignBottom: alignBottom === true,
          scale: typeof s === 'number' && Number.isFinite(s) ? s : DEFAULT_SCALE,
          offsetX: typeof offsetX === 'number' && Number.isFinite(offsetX) ? offsetX : 0,
          offsetY: typeof offsetY === 'number' && Number.isFinite(offsetY) ? offsetY : 0,
        }
        scale = current.scale ?? DEFAULT_SCALE
        // 恢复出来的就是用户上次自己摆的位置，不再被默认锚点覆盖。
        userMoved = true
        restored = true
      }
      place()
    },
    setLabel(text: string) {
      tip.textContent = text
    },
    /**
     * 更换参考元素并重新定位默认落点。
     * 用户已经拖过往就尊重用户的选择，不强行挪回去。
     *
     * 参考元素刚挂上时可能还没布局好（宽高都是 0），
     * 所以连续几帧各试一次，等拿到真实尺寸才落位。
     */
    setReference(element: HTMLElement | undefined) {
      refElement = element
      if (!element || userMoved) return
      let attempts = 0
      const tryPlace = (): void => {
        attempts += 1
        // 恢复用户位置是异步的，可能在重试期间才回来；
        // 一旦用户位置已生效，就不再用参考元素覆盖它。
        if (restored || userMoved) return
        const rect = element.getBoundingClientRect()
        if (rect.width > 0 && rect.height > 0) {
          current = computeAnchorFromReference()
          place()
          return
        }
        // 还没布局好：下一帧再试，最多试 30 帧（约半秒）。
        if (attempts < 30) requestAnimationFrame(tryPlace)
      }
      tryPlace()
    },
    destroy() {
      dock.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointercancel', onPointerUp)
      dock.removeEventListener('dblclick', onDoubleClick)
      dock.removeEventListener('wheel', onWheel)
      window.removeEventListener('resize', onResize)
      dock.remove()
    },
  }

  if (refElement && !restored) {
    current = computeAnchorFromReference()
    scale = current.scale ?? DEFAULT_SCALE
  }
  place()
  return api
}

export default createDraggableDock
