import type { FileGroup, UiContext, UiPluginDefinition } from '@sigma-plus/ui'
import { fileGroupOf, fileTypeStyle, iconMarkup } from '@sigma-plus/ui'

/**
 * 每轮对话结束后的「文件改动」标签：默认折叠成一行摘要，展开后按类别列出本轮新增/修改的文件。
 * 数据由 ui-chat 通过 `chat/turn/finished` 事件给到：
 * 工具自己上报的改动带准确行数；脚本/命令写出的文件由宿主的工作区监听补齐（可能没有行数）。
 */
const STYLE = `
.tfc-chrome { display: none; }
.tfc {
  flex: 1 0 100%;
  min-width: 0;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: color-mix(in srgb, var(--surface-muted) 45%, transparent);
  overflow: hidden;
}
.tfc-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  cursor: pointer;
  list-style: none;
  user-select: none;
}
.tfc-head::-webkit-details-marker { display: none; }
.tfc-head:hover .tfc-title { color: var(--text); }
.tfc-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--surface-muted);
  color: var(--text-muted);
}
.tfc-title {
  flex: none;
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
}
.tfc-spacer { flex: 1 1 auto; }
.tfc-total {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.tfc-add { color: #3fb950; }
.tfc-del { color: #f85149; }
.tfc-divider {
  flex: none;
  width: 1px;
  height: 16px;
  background: var(--border);
}
.tfc-toggle {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  color: var(--text-muted);
}
.tfc-close { display: none; }
.tfc[open] .tfc-chevron { display: none; }
.tfc[open] .tfc-close { display: inline-flex; }
.tfc-list {
  display: flex;
  flex-direction: column;
  padding: 4px 0 6px;
  border-top: 1px solid var(--border);
}
.tfc-section {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 12px 2px;
  color: var(--text-muted);
  font-size: 11px;
  line-height: 16px;
}
.tfc-section-count { opacity: .75; }
.tfc-file {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border: none;
  background: none;
  color: var(--text);
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.tfc-file:hover { background: var(--surface-muted); }
.tfc-file-icon {
  position: relative;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
}
.tfc-new {
  position: absolute;
  right: -3px;
  bottom: -3px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 10px;
  height: 10px;
  border-radius: 999px;
  background: #3fb950;
  color: #fff;
  font-size: 8px;
  line-height: 10px;
}
.tfc-file-name {
  flex: none;
  font-size: 12.5px;
}
.tfc-file-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-muted);
  font-size: 11.5px;
}
.tfc-file-stats {
  flex: none;
  display: flex;
  gap: 6px;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}
.tfc-file-note {
  flex: none;
  font-size: 11.5px;
  color: var(--text-muted);
}
`

interface TurnChange {
  path?: unknown
  full?: unknown
  added?: unknown
  removed?: unknown
  created?: unknown
}

interface TurnChangesPayload {
  element?: HTMLElement
  changes?: TurnChange[]
}

const FILES_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M8.5 3.5h6l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5H8.5A1.5 1.5 0 0 1 7 19V5a1.5 1.5 0 0 1 1.5-1.5z"/>'
  + '<path d="M14.5 3.5V8H19"/><path d="M10.5 12.5h6M10.5 16h4"/></svg>'

/** 折叠时用上下双箭头，展开时换成叉号，两种状态一眼能分。 */
const CHEVRON_ICON = '<svg class="tfc-chevron" width="14" height="14" viewBox="0 0 24 24" fill="none"'
  + ' stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M9 9.5 12 6.5l3 3M9 14.5l3 3 3-3"/></svg>'
const CLOSE_ICON = '<svg class="tfc-close" width="14" height="14" viewBox="0 0 24 24" fill="none"'
  + ' stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M7 7l10 10M17 7 7 17"/></svg>'

const GROUP_ORDER: FileGroup[] = ['code', 'document', 'media', 'other']
const GROUP_LABELS: Record<FileGroup, string> = {
  code: '代码',
  document: '文档',
  media: '音视频与图片',
  other: '其它',
}

function span(className: string, text?: string): HTMLSpanElement {
  const node = document.createElement('span')
  node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function nameOf(path: string): string {
  const parts = path.split(/[\\/]/u)
  return parts[parts.length - 1] || path
}

interface NormalizedChange {
  path: string
  full: string
  /** 有准确行数才展示 +N/-N；二进制文件或外部修改没有数字。 */
  added?: number
  removed?: number
  created: boolean
  group: FileGroup
}

/** 只保留形状正确的条目：界面不猜数据含义，坏数据直接跳过。 */
function normalize(input: TurnChange[] | undefined): NormalizedChange[] {
  const output: NormalizedChange[] = []
  for (const item of input ?? []) {
    if (item === null || typeof item !== 'object') continue
    const full = typeof item.full === 'string' ? item.full : ''
    const path = typeof item.path === 'string' && item.path !== '' ? item.path : full
    if (path === '' && full === '') continue
    const number = (value: unknown): number | undefined => (
      typeof value === 'number' && Number.isFinite(value) ? value : undefined
    )
    const name = nameOf(path)
    output.push({
      path,
      full: full || path,
      added: number(item.added),
      removed: number(item.removed),
      created: item.created === true,
      group: fileGroupOf(fileTypeStyle(name).kind),
    })
  }
  return output.sort((left, right) => left.path.localeCompare(right.path))
}

function renderRow(change: NormalizedChange, context: UiContext): HTMLButtonElement {
  const name = nameOf(change.path)
  const style = fileTypeStyle(name)
  const row = document.createElement('button')
  row.type = 'button'
  row.className = 'tfc-file'
  row.title = `在预览区打开 ${change.full}`

  const fileIcon = span('tfc-file-icon')
  fileIcon.style.color = style.color
  fileIcon.innerHTML = iconMarkup(style, 14)
  if (change.created) {
    const badge = span('tfc-new', '+')
    badge.title = '本轮新增'
    fileIcon.append(badge)
  }

  row.append(fileIcon, span('tfc-file-name', name), span('tfc-file-path', change.path))
  if (change.added !== undefined || change.removed !== undefined) {
    const stats = span('tfc-file-stats')
    if (change.added !== undefined) stats.append(span('tfc-add', `+${change.added}`))
    if (change.removed !== undefined) stats.append(span('tfc-del', `-${change.removed}`))
    row.append(stats)
  } else {
    // 没有可靠行数时只说明状态，避免用 +0/-0 误导。
    row.append(span('tfc-file-note', change.created ? '新增' : '已修改'))
  }

  row.addEventListener('click', () => {
    context.events.emit('file/open', { path: change.full, name })
  })
  return row
}

function renderChanges(payload: TurnChangesPayload, context: UiContext): void {
  const target = payload.element
  if (!target) return
  target.querySelector(':scope > .tfc')?.remove()

  const changes = normalize(payload.changes)
  if (changes.length === 0) return

  const hasStats = changes.some((item) => item.added !== undefined || item.removed !== undefined)
  const totalAdded = changes.reduce((sum, item) => sum + (item.added ?? 0), 0)
  const totalRemoved = changes.reduce((sum, item) => sum + (item.removed ?? 0), 0)

  const box = document.createElement('details')
  box.className = 'tfc'

  const head = document.createElement('summary')
  head.className = 'tfc-head'
  const icon = span('tfc-icon')
  icon.innerHTML = FILES_ICON
  const title = span('tfc-title', `${changes.length} 个文件已更改`)
  const toggle = span('tfc-toggle')
  toggle.innerHTML = CHEVRON_ICON + CLOSE_ICON
  head.append(icon, title, span('tfc-spacer'))
  if (hasStats) {
    const total = span('tfc-total')
    total.append(span('tfc-add', `+${totalAdded}`), span('tfc-del', `-${totalRemoved}`))
    head.append(total)
  }
  head.append(span('tfc-divider'), toggle)

  const list = document.createElement('div')
  list.className = 'tfc-list'
  for (const group of GROUP_ORDER) {
    const items = changes.filter((item) => item.group === group)
    if (items.length === 0) continue
    const section = span('tfc-section')
    section.append(span('tfc-section-name', GROUP_LABELS[group]), span('tfc-section-count', String(items.length)))
    list.append(section)
    for (const change of items) list.append(renderRow(change, context))
  }

  box.append(head, list)
  target.append(box)
}

const plugin: UiPluginDefinition = {
  id: 'ui-turn-changes',
  name: '回合改动',
  contributions: [{
    // 和回合统计一样挂成 chrome-less 贡献：只订阅事件，把标签塞进每轮的 footer 容器。
    id: 'turn-changes.chrome',
    slot: 'topbar',
    order: 190,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      mount.classList.add('tfc-chrome')
      mount.replaceChildren()
      const off = context.events.on<TurnChangesPayload>('chat/turn/finished', (payload) => {
        if (!payload?.element) return
        renderChanges(payload, context)
      })
      return () => {
        off()
        removeStyle()
        mount.classList.remove('tfc-chrome')
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
