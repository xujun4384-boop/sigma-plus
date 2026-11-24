import { bindResizer, type UiPluginDefinition } from '@sigma-plus/ui'

interface CompactSizes {
  right: number
}

let sizes: CompactSizes = { right: 340 }
/** 上次生效的配置宽度：只有用户在设置里改了它，才重置恢复出来的拖拽宽度。 */
let appliedConfigWidth: number | null = null

const LAYOUT_ID = 'layout-compact'
const DEFAULT_RIGHT = 340

const MIN_CHAT = 300
const MIN_RIGHT = 240
const MAX_RIGHT = 520
const RESIZER_TOTAL = 6
const TOPBAR_HEIGHT = 40

const LAYOUT_CSS = `
.shell { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bg); }
.topbar {
  flex: 0 0 ${TOPBAR_HEIGHT}px;
  height: ${TOPBAR_HEIGHT}px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  -webkit-app-region: drag;
}
.topbar button, .topbar input, .topbar select { -webkit-app-region: no-drag; }
.topbar-brand { display: flex; align-items: center; gap: 6px; margin-left: 4px; }
.topbar-logo {
  width: 22px;
  height: 22px;
  flex: none;
  object-fit: contain;
  -webkit-user-drag: none;
}
.topbar-title { font-size: 13px; font-weight: 600; }
[data-ui-slot="topbar"] { display: flex; align-items: center; }
[data-ui-slot="topbar.right"] { display: flex; align-items: center; gap: 4px; margin-left: auto; }
.columns { flex: 1; min-height: 0; display: flex; }
.pane { display: flex; min-height: 0; overflow: hidden; }
/* 相邻栏之间的分隔线；最后一栏不加，避免贴到窗口边缘。 */
.pane-split { border-right: 1px solid var(--border); }
.pane-chat { flex: 1 1 auto; min-width: ${MIN_CHAT}px; }
.pane-right {
  min-width: ${MIN_RIGHT}px;
  flex-direction: column;
  background: var(--surface);
}
.pane-preview { flex: 2 1 0; border-bottom: 1px solid var(--border); }
.pane-files { flex: 1 1 0; }
.resizer {
  flex: 0 0 6px;
  width: 6px;
  cursor: col-resize;
  background: transparent;
  position: relative;
  z-index: 10;
  transition: background 0.15s;
}
.resizer::before { content: ''; position: absolute; inset: 0 -3px; }
.resizer:hover, .resizer[data-dragging="true"] { background: var(--brand); }
[data-ui-slot="chat"],
[data-ui-slot="preview"],
[data-ui-slot="files"] {
  display: flex;
  flex-direction: column;
  min-height: 0;
}
[data-ui-slot="chat"] > .ui-panel,
[data-ui-slot="preview"] > .ui-panel,
[data-ui-slot="files"] > .ui-panel {
  flex: 1;
  width: 100%;
  height: auto;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
[data-ui-slot="chat"] .ui-panel-title,
[data-ui-slot="preview"] .ui-panel-title,
[data-ui-slot="files"] .ui-panel-title {
  padding: 12px 14px 0;
  margin-bottom: 8px;
}
[data-ui-slot="chat"] .ui-panel-body,
[data-ui-slot="preview"] .ui-panel-body,
[data-ui-slot="files"] .ui-panel-body {
  flex: 1;
  min-height: 0;
  padding: 0 14px 12px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
[data-ui-slot="files"] .ui-panel-body { overflow: auto; }
`

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

/** 右栏宽度只在聊天栏存在时才需要限制；只剩右栏时它要自己铺满。 */
function clampSizes(input: CompactSizes, width: number, hasChat: boolean): CompactSizes {
  if (!hasChat) return input
  const maxRight = Math.max(
    MIN_RIGHT,
    Math.min(MAX_RIGHT, width - MIN_CHAT - RESIZER_TOTAL),
  )
  return { right: clamp(input.right, MIN_RIGHT, maxRight) }
}

/** 紧凑布局：聊天居中，预览与文件树收进右栏；右栏宽度可拖动。 */
const plugin: UiPluginDefinition = {
  id: 'ui-layout-compact',
  name: '紧凑布局',
  slots: [
    { name: 'topbar' },
    { name: 'topbar.right' },
    { name: 'chat' },
    { name: 'preview' },
    { name: 'files' },
  ],
  layouts: [{
    id: 'layout-compact',
    order: 20,
    render(host, context) {
      const removeStyle = context.addStyle(LAYOUT_CSS)

      // 配置只决定初始宽度；用户在设置里改了它才重置，否则沿用上次拖动结果。
      const configured = Number(context.getPluginConfig('ui-layout-compact').rightWidth)
      const initialRight = Number.isFinite(configured) ? configured : DEFAULT_RIGHT
      if (appliedConfigWidth !== null && appliedConfigWidth !== initialRight) {
        sizes = { right: initialRight }
      }
      appliedConfigWidth = initialRight

      const shell = document.createElement('div')
      shell.className = 'shell'

      const topbar = document.createElement('header')
      topbar.className = 'topbar'
      const topbarSlot = document.createElement('div')
      topbarSlot.dataset.uiSlot = 'topbar'
      const brand = document.createElement('div')
      brand.className = 'topbar-brand'
      const logo = document.createElement('img')
      logo.className = 'topbar-logo'
      logo.src = '/assets/sigma-icon.png'
      logo.alt = ''
      logo.draggable = false
      const title = document.createElement('span')
      title.className = 'topbar-title'
      title.textContent = 'Sigma Plus · 紧凑'
      brand.append(logo, title)
      const topbarActions = document.createElement('div')
      topbarActions.dataset.uiSlot = 'topbar.right'
      topbar.append(topbarSlot, brand, topbarActions)

      const columns = document.createElement('div')
      columns.className = 'columns'

      // 没有面板的插槽不建栏位，剩下的栏位自动铺满。
      const hasChat = context.hasContributions('chat')
      const hasPreview = context.hasContributions('preview')
      const hasFiles = context.hasContributions('files')
      const hasRight = hasPreview || hasFiles

      const disposers: Array<() => void> = []
      let disposed = false
      let right: HTMLElement | null = null

      if (hasChat) {
        const chat = document.createElement('section')
        chat.className = hasRight ? 'pane pane-chat pane-split' : 'pane pane-chat'
        chat.dataset.uiSlot = 'chat'
        columns.append(chat)
      }

      if (hasChat && hasRight) {
        const resizer = document.createElement('div')
        resizer.className = 'resizer'
        resizer.dataset.resize = 'right'
        columns.append(resizer)
        const columnsRect = (): DOMRect => columns.getBoundingClientRect()
        disposers.push(bindResizer(resizer, {
          onMove(event) {
            sizes.right = columnsRect().right - event.clientX
            apply()
          },
          onEnd() {
            void context.ui.setLayoutState(LAYOUT_ID, { right: sizes.right })
          },
        }))
      }

      if (hasRight) {
        right = document.createElement('div')
        right.className = 'pane pane-right'
        if (hasPreview) {
          const preview = document.createElement('section')
          preview.className = hasFiles ? 'pane pane-preview pane-split' : 'pane pane-preview'
          preview.dataset.uiSlot = 'preview'
          right.append(preview)
        }
        if (hasFiles) {
          const files = document.createElement('section')
          files.className = 'pane pane-files'
          files.dataset.uiSlot = 'files'
          // 与默认布局一致：文件栏用右侧竖排切换条承载多个面板。
          files.dataset.uiSlotRail = 'true'
          right.append(files)
        }
        columns.append(right)
      }

      shell.append(topbar, columns)
      host.append(shell)

      const apply = (): void => {
        if (!right) return
        const width = columns.clientWidth || window.innerWidth
        sizes = clampSizes(sizes, width, hasChat)
        // 聊天栏不在时，右栏就是唯一内容，必须自己铺满。
        right.style.flex = hasChat ? '0 0 auto' : '1 1 auto'
        right.style.width = hasChat ? `${sizes.right}px` : ''
      }
      apply()

      // 恢复上次拖出来的宽度；没有保存过则沿用配置里的初始宽度。
      void context.ui.getLayoutState(LAYOUT_ID).then((state) => {
        if (disposed) return
        const saved = Number(state.right)
        if (!Number.isFinite(saved) || saved <= 0) return
        sizes = { right: saved }
        apply()
      })

      const onWindowResize = (): void => {
        apply()
      }
      window.addEventListener('resize', onWindowResize)

      return () => {
        disposed = true
        for (const dispose of disposers) dispose()
        window.removeEventListener('resize', onWindowResize)
        shell.remove()
        removeStyle()
      }
    },
  }],
}

export default plugin
