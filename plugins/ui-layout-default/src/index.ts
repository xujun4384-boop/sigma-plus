import { bindResizer, type UiPluginDefinition } from '@sigma-plus/ui'

interface LayoutSizes {
  chat: number
  files: number
}

type PaneName = 'chat' | 'preview' | 'files'

const LAYOUT_ID = 'layout-default'

let sizes: LayoutSizes = { chat: 780, files: 240 }

/** 从宿主恢复上次拖动结果；只接受合法数字。 */
function restoreSizes(state: Record<string, unknown>): LayoutSizes {
  const pick = (key: keyof LayoutSizes, fallback: number): number => {
    const value = Number(state[key])
    return Number.isFinite(value) && value > 0 ? value : fallback
  }
  return { chat: pick('chat', sizes.chat), files: pick('files', sizes.files) }
}

const MIN_CHAT = 360
const MIN_FILES = 200
const MIN_PREVIEW = 220
const MIN_WIDTH: Record<PaneName, number> = {
  chat: MIN_CHAT,
  preview: MIN_PREVIEW,
  files: MIN_FILES,
}
const RESIZER_TOTAL = 12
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
  /* 无边框窗口：整条顶栏可拖动，按钮自身不参与拖动。 */
  -webkit-app-region: drag;
}
.topbar button, .topbar input, .topbar select { -webkit-app-region: no-drag; }
.topbar .ui-inline { display: flex; align-items: center; }
[data-ui-slot="topbar"] { display: flex; align-items: center; }
[data-ui-slot="topbar.right"] { display: flex; align-items: center; gap: 4px; margin-left: auto; }
.topbar-brand { display: flex; align-items: center; gap: 6px; margin-left: 4px; }
.topbar-logo {
  width: 22px;
  height: 22px;
  flex: none;
  object-fit: contain;
  -webkit-user-drag: none;
}
.topbar-title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text);
}
.columns { flex: 1; min-height: 0; display: flex; }
.pane { display: flex; min-height: 0; overflow: hidden; }
/* 相邻栏之间的分隔线；最后一栏不加，避免贴到窗口边缘。 */
.pane-split { border-right: 1px solid var(--border); }
.pane-chat { min-width: ${MIN_CHAT}px; }
.pane-preview { min-width: ${MIN_PREVIEW}px; }
.pane-files { min-width: ${MIN_FILES}px; background: var(--surface); }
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

/**
 * 只为存在的栏位分配宽度：弹性栏吸收剩余空间，其余栏位按记得的像素宽度，
 * 且互相之间至少留出各自的最小宽度。被关掉的栏位不参与计算。
 */
function clampSizes(
  input: LayoutSizes,
  width: number,
  present: readonly PaneName[],
  flexible: PaneName,
): LayoutSizes {
  const resizers = Math.max(0, present.length - 1) * RESIZER_TOTAL
  const flexibleMin = present.includes(flexible) ? MIN_WIDTH[flexible] : 0
  const fixed = present.filter((name) => name !== flexible)
  const budget = (name: PaneName): number => {
    const others = fixed
      .filter((item) => item !== name)
      .reduce((total, item) => total + MIN_WIDTH[item], flexibleMin)
    return Math.max(MIN_WIDTH[name], width - resizers - others)
  }

  return {
    chat: fixed.includes('chat') ? clamp(input.chat, MIN_CHAT, budget('chat')) : input.chat,
    files: fixed.includes('files') ? clamp(input.files, MIN_FILES, budget('files')) : input.files,
  }
}

/** Sigma 风格布局：顶栏 + 聊天 / 预览 / 文件树，两处宽度可拖动。 */
const plugin: UiPluginDefinition = {
  id: 'ui-layout-default',
  name: 'Sigma 布局',
  slots: [
    { name: 'topbar' },
    { name: 'topbar.right' },
    { name: 'chat' },
    { name: 'preview' },
    { name: 'files' },
  ],
  layouts: [{
    id: 'layout-default',
    order: 10,
    render(host, context) {
      const removeStyle = context.addStyle(LAYOUT_CSS)

      const shell = document.createElement('div')
      shell.className = 'shell'

      const topbar = document.createElement('header')
      topbar.className = 'topbar'
      // 插槽单独占一个子元素：渲染器会清空插槽容器，不能把标题放在同一层。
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
      title.textContent = 'Sigma Plus'
      brand.append(logo, title)
      const topbarActions = document.createElement('div')
      topbarActions.dataset.uiSlot = 'topbar.right'
      topbar.append(topbarSlot, brand, topbarActions)

      const columns = document.createElement('div')
      columns.className = 'columns'

      // 没有任何面板的插槽不建栏位：关掉文件树后，预览自动占满它让出的空间。
      const all: PaneName[] = ['chat', 'preview', 'files']
      const present = all.filter((name) => context.hasContributions(name))
      // 弹性栏优先预览，其次文件树，最后聊天；其余栏位按像素宽度并可拖动。
      const flexible: PaneName = present.includes('preview')
        ? 'preview'
        : present.includes('files') ? 'files' : 'chat'

      const paneOf = (name: PaneName): HTMLElement => {
        const pane = document.createElement('section')
        pane.className = `pane pane-${name}`
        pane.dataset.uiSlot = name
        // 文件栏放多个面板（文件树 / 会话历史）：用右侧竖排切换条，而不是上下堆叠。
        if (name === 'files') pane.dataset.uiSlotRail = 'true'
        if (name !== present[present.length - 1]) pane.classList.add('pane-split')
        return pane
      }

      const elements = new Map<PaneName, HTMLElement>()
      for (const name of present) elements.set(name, paneOf(name))

      const apply = (): void => {
        const width = columns.clientWidth || window.innerWidth
        sizes = clampSizes(sizes, width, present, flexible)
        for (const name of present) {
          const element = elements.get(name)
          if (!element) continue
          if (name === flexible) {
            element.style.flex = '1 1 auto'
            element.style.width = ''
            continue
          }
          element.style.flex = '0 0 auto'
          element.style.width = `${name === 'chat' ? sizes.chat : sizes.files}px`
        }
      }

      const columnsRect = (): DOMRect => columns.getBoundingClientRect()
      const disposers: Array<() => void> = []
      let disposed = false

      /** 拖动结束后把宽度交给宿主保存，下次启动按这个宽度恢复。 */
      const persist = (): void => {
        void context.ui.setLayoutState(LAYOUT_ID, { chat: sizes.chat, files: sizes.files })
      }

      present.forEach((name, index) => {
        const element = elements.get(name)
        if (!element) return
        columns.append(element)
        const next = present[index + 1]
        if (!next) return

        // 分隔条归属两者中固定宽度的那个：拖它就是改那个栏位的宽度。
        const target: PaneName = name === flexible ? next : name
        const resizer = document.createElement('div')
        resizer.className = 'resizer'
        resizer.dataset.resize = target
        columns.append(resizer)
        disposers.push(bindResizer(resizer, {
          onMove(event) {
            if (target === 'chat') sizes.chat = event.clientX - columnsRect().left
            else if (target === 'files') sizes.files = columnsRect().right - event.clientX
            apply()
          },
          onEnd: persist,
        }))
      })

      shell.append(topbar, columns)
      host.append(shell)
      apply()

      // 恢复上次拖出来的宽度；加载完成前先用默认值渲染。
      void context.ui.getLayoutState(LAYOUT_ID).then((state) => {
        if (disposed) return
        sizes = restoreSizes(state)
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
