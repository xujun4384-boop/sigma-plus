import type { UiDirEntry, UiPluginDefinition } from '@sigma-plus/ui'
import { extraRootTypeStyle, fileTypeStyle, folderTypeStyle, iconMarkup } from '@sigma-plus/ui'

const STYLE = `
.ft { flex:1; min-height:0; display:flex; flex-direction:column; position:relative; font-size:13px; }
.ft-head { display:flex; align-items:center; gap:4px; padding:2px 0 6px; }
.ft-title { font-size:12px; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ft-actions { margin-left:auto; display:flex; align-items:center; gap:4px; flex-shrink:0; }
.ft-btn {
  background:none; border:1px solid var(--border); border-radius:6px; color:var(--text-muted);
  font:inherit; font-size:12px; padding:1px 8px; cursor:pointer; white-space:nowrap;
}
.ft-btn:hover { color:var(--brand-text); border-color:var(--brand); }
.ft-status { margin:0; font-size:12px; color:var(--text-muted); }
.ft-status:empty { display:none; }
.ft-tree { flex:1; min-height:0; overflow:auto; padding-bottom:8px; }

.ft-tree[hidden], .ft-results[hidden] { display:none; }
.ft-search { display:flex; align-items:center; gap:4px; padding:0 0 6px; }
.ft-search[hidden] { display:none; }
/* 输入期间这一行的宽度必须恒定：IME 组合中改宽度会打断候选，导致字符错位。 */
.ft-search-input {
  flex:1 1 0; width:0; min-width:0; height:26px; box-sizing:border-box; padding:0 8px;
  border:1px solid var(--border); border-radius:6px;
  background:var(--surface); color:var(--text); font:inherit; font-size:12px; outline:none;
  appearance:none; -webkit-appearance:none;
}
.ft-search-input::-webkit-search-cancel-button,
.ft-search-input::-webkit-search-decoration { display:none; }
.ft-search-input:focus { border-color:var(--brand); }
.ft-search-mode {
  flex:0 0 78px; width:78px; height:26px; box-sizing:border-box; padding:0 2px;
  border:1px solid var(--border); border-radius:6px;
  background:var(--surface); color:var(--text-muted); font:inherit; font-size:12px; outline:none;
}
.ft-search-mode:focus { border-color:var(--brand); }

.ft-results { flex:1; min-height:0; overflow:auto; padding-bottom:8px; }
.ft-results[hidden] { display:none; }
/* 计数放在结果区里，不与输入框同处一行，避免打字时挤压输入框。 */
.ft-results-info {
  padding:0 6px 4px; font-size:11px; color:var(--text-muted);
  white-space:nowrap; overflow:hidden; text-overflow:ellipsis;
}
.ft-results-info:empty { display:none; }
.ft-hit-list { display:flex; flex-direction:column; }
.ft-hit {
  display:flex; flex-direction:column; gap:2px; width:100%; padding:4px 6px; border:0; border-radius:6px;
  background:none; color:var(--text-muted); font:inherit; text-align:left; cursor:pointer;
}
.ft-hit:hover, .ft-hit.selected { background:rgba(255,255,255,.05); color:var(--text); }
.ft-hit.selected { background:var(--brand-soft); }
.ft-hit-head { display:flex; align-items:center; gap:4px; min-width:0; }
.ft-hit-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text); }
.ft-hit-path {
  flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  font-size:11px; color:var(--text-muted); text-align:right;
}
.ft-hit-lines { display:flex; flex-direction:column; gap:1px; padding-left:18px; }
.ft-hit-line { display:flex; gap:6px; min-width:0; font-size:11px; }
.ft-hit-no { flex-shrink:0; color:var(--text-muted); font-variant-numeric:tabular-nums; }
.ft-hit-text { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:pre; }
.ft-hit mark, .ft-hit-name mark {
  background:none; color:var(--brand-text); font-weight:600; padding:0;
}
.ft-empty { padding:10px 6px; font-size:12px; color:var(--text-muted); }

.ft-root { margin-bottom:2px; }
.ft-root > summary { display:flex; align-items:center; gap:6px; padding:4px 6px; cursor:pointer; border-radius:6px; list-style:none; color:var(--text); }
.ft-root > summary::-webkit-details-marker { display:none; }
.ft-root > summary:hover { background:rgba(255,255,255,.05); }
.ft-root.workspace > summary { font-weight:600; }
.ft-root-label { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex:1; }

.ft-dir > summary { display:flex; align-items:center; gap:4px; padding:2px 6px; cursor:pointer; border-radius:6px; color:var(--text); list-style:none; }
.ft-dir > summary::-webkit-details-marker { display:none; }
.ft-dir > summary:hover { background:rgba(255,255,255,.05); }

.ft-row {
  display:flex; align-items:center; gap:4px; width:100%; padding:2px 6px; border:0; border-radius:6px;
  background:none; color:var(--text-muted); font:inherit; text-align:left; cursor:pointer;
}
.ft-row:hover { background:rgba(255,255,255,.05); color:var(--text); }
.ft-row.active { background:var(--brand-soft); color:var(--text); }
.ft-row.drop-target { outline:1px dashed var(--brand); outline-offset:-1px; background:var(--brand-soft); }
.ft-dir.drop-target > summary, .ft-root.drop-target > summary {
  outline:1px dashed var(--brand); outline-offset:-1px; background:var(--brand-soft);
}

.ft-chevron { width:12px; height:12px; flex-shrink:0; color:var(--text-muted); transition:transform .12s ease; }
.ft-dir[open] > summary > .ft-chevron, .ft-root[open] > summary > .ft-chevron { transform:rotate(90deg); }
.ft-icon { flex-shrink:0; }
.ft-name { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ft-extra-remove {
  margin-left:auto; flex-shrink:0; background:none; border:0; color:var(--text-muted);
  font:inherit; font-size:11px; cursor:pointer; padding:0 4px; opacity:0;
}
.ft-root > summary:hover .ft-extra-remove { opacity:1; }
.ft-extra-remove:hover { color:#e8463a; }
.ft-badge { font-size:10px; color:var(--text-muted); border:1px solid var(--border); border-radius:999px; padding:0 6px; }

.ft-menu {
  position:fixed; z-index:9000; min-width:190px; padding:5px; border-radius:10px;
  background:var(--surface-muted); border:1px solid var(--border);
  box-shadow:0 10px 28px rgba(0,0,0,.45); font-size:13px;
}
.ft-menu-head { display:flex; align-items:center; gap:8px; padding:5px 8px 6px; border-bottom:1px solid var(--border); margin-bottom:4px; }
.ft-menu-name { flex:1; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text); font-weight:600; }
.ft-menu-item {
  display:flex; align-items:center; gap:8px; width:100%; padding:5px 8px; border:0; border-radius:6px;
  background:none; color:var(--text); font:inherit; text-align:left; cursor:pointer;
}
.ft-menu-item:hover:not(:disabled) { background:var(--brand-soft); color:var(--brand-text); }
.ft-menu-item:disabled { opacity:.45; cursor:default; }
.ft-menu-item.danger { color:#ef5350; }
.ft-menu-item.danger:hover { background:rgba(239,83,80,.12); color:#ef5350; }
.ft-menu-sep { height:1px; background:var(--border); margin:4px 6px; }

.ft-backdrop { position:fixed; inset:0; z-index:9500; background:rgba(0,0,0,.45); display:flex; align-items:center; justify-content:center; }
.ft-modal {
  width:380px; max-width:calc(100vw - 40px); padding:20px; border-radius:12px;
  background:var(--surface-muted); border:1px solid var(--border); box-shadow:0 18px 48px rgba(0,0,0,.5);
}
.ft-modal-title { margin:0 0 6px; font-size:15px; font-weight:600; color:var(--text); }
.ft-modal-sub { margin:0 0 12px; font-size:12px; color:var(--text-muted); word-break:break-all; }
.ft-input, .ft-select {
  width:100%; height:32px; padding:0 10px; border:1px solid var(--border); border-radius:8px;
  background:var(--surface); color:var(--text); font:inherit; font-size:13px; outline:none;
}
.ft-input:focus, .ft-select:focus { border-color:var(--brand); }
.ft-grid { display:grid; grid-template-columns:minmax(0,1.4fr) minmax(0,.9fr); gap:10px; margin-top:10px; }
.ft-field { display:flex; flex-direction:column; gap:4px; min-width:0; }
.ft-field > span { font-size:11px; color:var(--text-muted); }
.ft-modal-actions { display:flex; justify-content:flex-end; gap:8px; margin-top:18px; }
.ft-modal-btn {
  padding:6px 16px; border-radius:8px; border:1px solid var(--border); background:var(--surface);
  color:var(--text); font:inherit; font-size:13px; cursor:pointer;
}
.ft-modal-btn:hover:not(:disabled) { border-color:var(--brand); color:var(--brand-text); }
.ft-modal-btn.primary { background:var(--brand); border-color:var(--brand); color:var(--surface); }
.ft-modal-btn.danger { background:#e8463a; border-color:#e8463a; color:#fff; }
.ft-modal-btn:disabled { opacity:.5; cursor:default; }
.ft-notice {
  position:absolute; left:50%; bottom:14px; transform:translateX(-50%);
  padding:6px 12px; border-radius:8px; background:var(--surface-muted);
  border:1px solid var(--border); box-shadow:0 6px 18px rgba(0,0,0,.45);
  font-size:12px; color:var(--text); z-index:9600; pointer-events:none;
}
`

const CHEVRON = '<svg class="ft-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none"'
  + ' stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<path d="M9 6l6 6-6 6"/></svg>'

/** 新建文件时可选的扩展名分组（用于新建弹窗的格式下拉）。 */
const EXT_GROUPS: Array<{ label: string; exts: string[] }> = [
  { label: '文档与文本', exts: ['md', 'txt', 'docx', 'pdf', 'rtf', 'tex'] },
  { label: '表格数据', exts: ['xlsx', 'csv', 'tsv'] },
  { label: '演示文稿', exts: ['pptx', 'key', 'odp'] },
  { label: '开发代码', exts: ['py', 'js', 'ts', 'tsx', 'jsx', 'java', 'c', 'cpp', 'h', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'sh', 'ps1', 'bat'] },
  { label: '网页前端', exts: ['html', 'htm', 'css', 'scss', 'less', 'vue', 'svelte'] },
  { label: '数据与配置', exts: ['json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'env', 'sql'] },
  { label: '图片与媒体', exts: ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'mp4', 'mov', 'mp3', 'wav', 'flac'] },
  { label: '其他类型', exts: ['log', 'zip', 'tar', 'gz'] },
]

function baseName(path: string): string {
  const parts = path.split(/[\\/]/u).filter(Boolean)
  return parts[parts.length - 1] ?? path
}

function joinPath(rootPath: string, child: string): string {
  const left = rootPath.replace(/[\\/]+$/u, '')
  const right = child.replace(/^[\\/]+/u, '')
  return right ? `${left}/${right}` : left
}

function parentOf(path: string): string {
  const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return index > 0 ? path.slice(0, index) : path
}

/** 树里的一个根：工作区用相对路径（base=''），附加目录用绝对路径。 */
interface RootNode {
  id: string
  kind: 'workspace' | 'extra'
  /** 逻辑基准：工作区为 ''；附加目录为其绝对路径 */
  base: string
  /** 绝对路径（复制路径、在资源管理器中显示用） */
  absolute: string
  label: string
}

interface MenuTarget {
  kind: 'file' | 'dir' | 'root'
  /** 打开预览用的路径（工作区相对路径；附加目录为绝对路径） */
  openPath: string
  absolute: string
  name: string
  /** 目录操作的目标（新建/粘贴时用） */
  dirPath: string
  root?: RootNode
  node?: HTMLElement
}

const plugin: UiPluginDefinition = {
  id: 'ui-file-tree',
  name: '文件树',
  contributions: [{
    id: 'file-tree.files',
    slot: 'files',
    title: '文件',
    order: 30,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge
      let disposed = false

      const rootEl = document.createElement('div')
      rootEl.className = 'ft'
      const head = document.createElement('div')
      head.className = 'ft-head'
      const actions = document.createElement('div')
      actions.className = 'ft-actions'
      const chooseButton = document.createElement('button')
      chooseButton.type = 'button'
      chooseButton.className = 'ft-btn file-tree-choose'
      chooseButton.textContent = '打开文件夹'
      const addButton = document.createElement('button')
      addButton.type = 'button'
      addButton.className = 'ft-btn ft-add-dir'
      addButton.textContent = '添加目录'
      const refreshButton = document.createElement('button')
      refreshButton.type = 'button'
      refreshButton.className = 'ft-btn'
      refreshButton.textContent = '刷新'
      const searchButton = document.createElement('button')
      searchButton.type = 'button'
      searchButton.className = 'ft-btn ft-search-toggle'
      searchButton.textContent = '搜索'
      searchButton.title = '按文件名或文件内容模糊查找（Ctrl/⌘ + F）'
      actions.append(chooseButton, addButton, searchButton, refreshButton)
      head.append(actions)

      const searchBar = document.createElement('div')
      searchBar.className = 'ft-search'
      searchBar.hidden = true
      const searchInput = document.createElement('input')
      searchInput.type = 'text'
      searchInput.className = 'ft-search-input'
      searchInput.placeholder = '输入文件名或内容关键字…'
      searchInput.spellcheck = false
      searchInput.autocomplete = 'off'
      searchInput.setAttribute('aria-label', '搜索文件')
      const searchMode = document.createElement('select')
      searchMode.className = 'ft-search-mode'
      searchMode.title = '搜索范围'
      for (const [value, label] of [['both', '名称+内容'], ['name', '仅名称'], ['content', '仅内容']] as const) {
        const option = document.createElement('option')
        option.value = value
        option.textContent = label
        searchMode.append(option)
      }
      searchBar.append(searchInput, searchMode)

      const results = document.createElement('div')
      results.className = 'ft-results'
      results.hidden = true
      /** 结果区顶部的计数/进度说明；不在搜索行里，避免打字时改变输入框宽度。 */
      const searchCount = document.createElement('div')
      searchCount.className = 'ft-results-info'
      const hitList = document.createElement('div')
      hitList.className = 'ft-hit-list'
      results.append(searchCount, hitList)

      const status = document.createElement('p')
      status.className = 'ft-status'
      const tree = document.createElement('div')
      tree.className = 'ft-tree'
      rootEl.append(head, searchBar, status, tree, results)
      mount.append(rootEl)

      if (!bridge?.listDir) {
        status.textContent = '浏览器预览模式：未连接内核'
        actions.hidden = true
        return () => {
          disposed = true
          removeStyle()
          mount.replaceChildren()
        }
      }
      if (!bridge.workspace) {
        chooseButton.hidden = true
        addButton.hidden = true
      }

      // ── 状态 ──
      let roots: RootNode[] = []
      /** 展开状态：key 为逻辑路径（工作区相对 / 附加目录绝对）。 */
      const openPaths = new Set<string>()
      /** 被手动折叠的根节点 id（其余根默认展开）。 */
      const collapsedRoots = new Set<string>()
      /** 选中项（与预览打开的路径一致）。 */
      let activePath: string | null = null
      let reloading = false
      let reloadQueued = false
      /** 内部剪贴板：复制后粘贴用。 */
      let clipboardPath: string | null = null
      let noticeTimer: number | undefined

      const rowByPath = new Map<string, HTMLElement>()

      /** 已渲染的目录容器：文件变化时只同步受影响的目录，避免整棵树重绘闪烁。 */
      interface LoadedDir {
        key: string
        root: RootNode
        logical: string
        container: HTMLElement
        depth: number
        /** 用于和文件监听事件比较的绝对路径（统一斜杠）。 */
        normalized: string
        rows: Map<string, HTMLElement>
      }
      const loadedDirs = new Map<string, LoadedDir>()

      const normalizePath = (path: string): string => {
        const slashed = path.replace(/\\/gu, '/').replace(/\/+$/u, '')
        return /^[a-zA-Z]:\//u.test(slashed) ? slashed.toLowerCase() : slashed
      }

      const parentDirOf = (path: string): string => {
        const normalized = path.replace(/\\/gu, '/')
        const index = normalized.lastIndexOf('/')
        return index > 0 ? normalized.slice(0, index) : normalized
      }

      /** 逻辑路径 → 绝对路径：工作区根下是相对路径，附加目录的 logical 本身就是绝对路径。 */
      const absoluteOf = (root: RootNode, logical: string): string => (
        root.kind === 'workspace' ? joinPath(root.absolute, logical) : logical
      )

      const syncDirEntries = (
        root: RootNode,
        logical: string,
        container: HTMLElement,
        depth: number,
        entries: readonly UiDirEntry[],
      ): void => {
        const key = `${root.id}\u0000${logical}`
        let state = loadedDirs.get(key)
        if (!state || state.container !== container) {
          state = {
            key,
            root,
            logical,
            container,
            depth,
            normalized: normalizePath(absoluteOf(root, logical)),
            rows: new Map(),
          }
          loadedDirs.set(key, state)
        }

        const wanted = new Set(entries.map((entry) => entry.name))
        for (const [name, row] of [...state.rows]) {
          if (wanted.has(name)) continue
          const path = row.dataset.path
          if (path && rowByPath.get(path) === row) rowByPath.delete(path)
          row.remove()
          state.rows.delete(name)
        }

        // 按顺序落位：已存在的行保持原 DOM（展开状态、hover 都不受影响）。
        let cursor: Element | null = container.firstElementChild
        for (const entry of entries) {
          let row = state.rows.get(entry.name)
          if (!row) {
            row = entry.type === 'directory'
              ? renderDirectory(entry, depth, root)
              : renderFile(entry, depth, root)
            row.dataset.name = entry.name
            state.rows.set(entry.name, row)
          }
          if (row === cursor) {
            cursor = cursor.nextElementSibling
            continue
          }
          container.insertBefore(row, cursor)
        }
      }

      const notify = (message: string): void => {
        const existing = rootEl.querySelector('.ft-notice')
        existing?.remove()
        if (noticeTimer !== undefined) window.clearTimeout(noticeTimer)
        const notice = document.createElement('div')
        notice.className = 'ft-notice'
        notice.textContent = message
        rootEl.append(notice)
        noticeTimer = window.setTimeout(() => notice.remove(), 2600)
      }

      const setActive = (path: string | null): void => {
        activePath = path
        for (const [key, row] of rowByPath) row.classList.toggle('active', key === path)
      }

      // ── 渲染 ──

      const iconSpan = (style: ReturnType<typeof fileTypeStyle>): HTMLSpanElement => {
        const span = document.createElement('span')
        span.className = 'ft-icon'
        span.style.color = style.color
        span.innerHTML = iconMarkup(style)
        return span
      }

      /** 让某个容器可以接收内部拖拽（拖动 = 移动到该目录）。 */
      const bindDropTarget = (
        element: HTMLElement,
        targetDir: () => string,
        highlight: HTMLElement = element,
      ): void => {
        const clear = (): void => highlight.classList.remove('drop-target')
        element.addEventListener('dragover', (event) => {
          if (!event.dataTransfer?.types.includes('application/x-sigma-path')) return
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = 'move'
          highlight.classList.add('drop-target')
        })
        element.addEventListener('dragleave', () => clear())
        element.addEventListener('drop', (event) => {
          const source = event.dataTransfer?.getData('application/x-sigma-path') ?? ''
          clear()
          if (!source) return
          event.preventDefault()
          event.stopPropagation()
          void moveInto(source, targetDir())
        })
      }

      /** 文件行 / 目录行都可作为拖拽源；同时在事件总线上广播，方便聊天区兜底读取。 */
      const bindDragSource = (element: HTMLElement, absolute: string, isDirectory = false): void => {
        element.draggable = true
        element.addEventListener('dragstart', (event) => {
          context.events.emit('file-drag/start', { path: absolute, isDirectory })
          if (!event.dataTransfer) return
          // copyMove：拖到对话区用 copy（只引用不搬文件），拖到目录里用 move。
          event.dataTransfer.effectAllowed = 'copyMove'
          event.dataTransfer.setData('application/x-sigma-path', absolute)
          event.dataTransfer.setData('text/plain', absolute)
        })
        element.addEventListener('dragend', () => {
          context.events.emit('file-drag/end', {})
        })
      }

      const renderFile = (entry: UiDirEntry, depth: number, root: RootNode): HTMLButtonElement => {
        const style = fileTypeStyle(entry.name)
        const openPath = root.kind === 'workspace' ? entry.path : joinPath(root.base, entry.path)
        const absolute = joinPath(root.absolute, entry.path)
        const row = document.createElement('button')
        row.type = 'button'
        row.className = 'ft-row file-file'
        row.dataset.path = openPath
        row.dataset.kind = style.kind
        row.style.paddingLeft = `${depth * 14 + 6}px`
        row.append(iconSpan(style))
        const name = document.createElement('span')
        name.className = 'ft-name'
        name.textContent = entry.name
        // 列宽不够时名称会被截断，悬停显示完整名称。
        row.title = entry.name
        name.title = entry.name
        row.append(name)
        row.addEventListener('click', () => {
          setActive(openPath)
          context.events.emit('file/open', { path: openPath })
        })
        row.addEventListener('contextmenu', (event) => {
          event.preventDefault()
          setActive(openPath)
          openMenu(event, {
            kind: 'file',
            openPath,
            absolute,
            name: entry.name,
            dirPath: joinPath(root.absolute, parentOf(entry.path)),
            root,
            node: row,
          })
        })
        bindDragSource(row, absolute)
        rowByPath.set(openPath, row)
        return row
      }

      const renderDirectory = (entry: UiDirEntry, depth: number, root: RootNode): HTMLElement => {
        const logical = root.kind === 'workspace' ? entry.path : joinPath(root.base, entry.path)
        const absolute = joinPath(root.absolute, entry.path)
        const details = document.createElement('details')
        details.className = 'ft-dir'
        details.dataset.path = logical
        const summary = document.createElement('summary')
        summary.style.paddingLeft = `${depth * 14 + 6}px`
        const chevron = document.createElement('span')
        chevron.innerHTML = CHEVRON
        const icon = iconSpan(folderTypeStyle(false))
        const name = document.createElement('span')
        name.className = 'ft-name'
        name.textContent = entry.name
        // 列宽不够时名称会被截断，悬停显示完整名称。
        summary.title = entry.name
        name.title = entry.name
        summary.append(chevron.firstElementChild as HTMLElement, icon, name)

        const children = document.createElement('div')
        details.append(summary, children)

        let loaded = false
        const loadChildren = (): void => {
          if (!details.open || loaded) return
          loaded = true
          void loadDir(root, logical, children, depth + 1)
            .catch((error: unknown) => {
              if (disposed) return
              loaded = false
              status.textContent = `读取失败: ${errorText(error)}`
            })
        }
        details.addEventListener('toggle', () => {
          if (details.open) openPaths.add(logical)
          else openPaths.delete(logical)
          icon.innerHTML = iconMarkup(folderTypeStyle(details.open))
          loadChildren()
        })
        if (openPaths.has(logical)) {
          details.open = true
          icon.innerHTML = iconMarkup(folderTypeStyle(true))
          loadChildren()
        }
        summary.addEventListener('contextmenu', (event) => {
          event.preventDefault()
          openMenu(event, {
            kind: 'dir',
            openPath: logical,
            absolute,
            name: entry.name,
            dirPath: absolute,
            root,
          })
        })
        bindDragSource(summary, absolute, true)
        bindDropTarget(details, () => absolute)
        return details
      }

      const loadDir = async (
        root: RootNode,
        dirPath: string,
        container: HTMLElement,
        depth: number,
      ): Promise<void> => {
        const entries = await bridge.listDir?.(dirPath) ?? []
        if (disposed) return
        syncDirEntries(root, dirPath, container, depth, entries)
      }

      const renderRoot = (root: RootNode): HTMLElement => {
        const details = document.createElement('details')
        details.className = `ft-root ${root.kind}`
        details.dataset.root = root.id
        const summary = document.createElement('summary')
        const chevron = document.createElement('span')
        chevron.innerHTML = CHEVRON
        const style = root.kind === 'workspace' ? folderTypeStyle(true) : extraRootTypeStyle(true)
        const icon = iconSpan(style)
        const label = document.createElement('span')
        label.className = root.kind === 'workspace' ? 'ft-root-label file-tree-root' : 'ft-root-label'
        label.textContent = root.label
        label.title = root.absolute
        summary.append(chevron.firstElementChild as HTMLElement, icon, label)
        if (root.kind === 'extra') {
          const badge = document.createElement('span')
          badge.className = 'ft-badge'
          badge.textContent = '附加'
          const remove = document.createElement('button')
          remove.type = 'button'
          remove.className = 'ft-extra-remove'
          remove.textContent = '移除'
          remove.title = '从文件树移除该目录'
          remove.addEventListener('click', (event) => {
            event.preventDefault()
            event.stopPropagation()
            void removeExtra(root)
          })
          summary.append(badge, remove)
        }
        const children = document.createElement('div')
        details.append(summary, children)

        let loaded = false
        const loadChildren = (): void => {
          if (!details.open || loaded) return
          loaded = true
          void loadDir(root, root.kind === 'workspace' ? '' : root.base, children, 1)
            .catch((error: unknown) => {
              if (disposed) return
              loaded = false
              status.textContent = `读取失败: ${errorText(error)}`
            })
        }
        details.addEventListener('toggle', () => {
          if (details.open) collapsedRoots.delete(root.id)
          else collapsedRoots.add(root.id)
          loadChildren()
        })
        if (!collapsedRoots.has(root.id)) details.open = true
        loadChildren()
        summary.addEventListener('contextmenu', (event) => {
          event.preventDefault()
          openMenu(event, {
            kind: 'root',
            openPath: root.kind === 'workspace' ? '' : root.base,
            absolute: root.absolute,
            name: root.label,
            dirPath: root.absolute,
            root,
          })
        })
        bindDropTarget(details, () => root.absolute)
        return details
      }

      // ── 右键菜单 ──

      let menu: HTMLElement | null = null
      const closeMenu = (): void => {
        menu?.remove()
        menu = null
      }

      const menuItem = (
        label: string,
        onPick: () => void,
        options: { danger?: boolean; disabled?: boolean } = {},
      ): HTMLButtonElement => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = `ft-menu-item${options.danger ? ' danger' : ''}`
        button.textContent = label
        button.disabled = options.disabled === true
        button.addEventListener('click', () => {
          closeMenu()
          onPick()
        })
        return button
      }

      const openMenu = (event: MouseEvent, target: MenuTarget): void => {
        closeMenu()
        const panel = document.createElement('div')
        panel.className = 'ft-menu'

        const headRow = document.createElement('div')
        headRow.className = 'ft-menu-head'
        const headName = document.createElement('span')
        headName.className = 'ft-menu-name'
        headName.textContent = target.name
        headName.title = target.name
        const headKind = document.createElement('span')
        headKind.className = 'ft-badge'
        headKind.textContent = target.kind === 'file' ? '文件' : target.kind === 'dir' ? '文件夹' : '根目录'
        headRow.append(headName, headKind)
        panel.append(headRow)

        if (target.kind === 'file') {
          panel.append(
            menuItem('打开', () => {
              // 右键「打开」交给系统默认程序，预览仍然走左键点击。
              void (async () => {
                try {
                  await bridge.openPath?.(target.absolute)
                } catch (error) {
                  notify(errorText(error))
                }
              })()
            }),
            menuItem('添加到对话', () => {
              context.events.emit('chat/attach', {
                path: target.absolute,
                name: target.name,
                isDirectory: false,
              })
              notify('已添加到对话')
            }),
            menuItem('在文件夹中显示', () => { void showInFolder(target.absolute) }),
            menuItem('复制路径', () => { void copyPath(target.absolute) }),
            csep(),
            menuItem('复制', () => { clipboardPath = target.openPath; notify('已复制到剪贴板') }),
            menuItem('粘贴', () => { void pasteInto(target.dirPath) }, { disabled: !clipboardPath }),
            csep(),
            menuItem('重命名', () => { openRenameModal(target) }),
            menuItem('删除', () => { openDeleteModal(target) }, { danger: true }),
          )
        } else {
          panel.append(
            menuItem('新建文件', () => { openCreateModal('file', target.dirPath) }),
            menuItem('新建文件夹', () => { openCreateModal('folder', target.dirPath) }),
            menuItem('添加到对话', () => {
              context.events.emit('chat/attach', {
                path: target.absolute,
                name: target.name,
                isDirectory: true,
              })
              notify('已添加文件夹到对话')
            }),
            csep(),
            menuItem('在文件夹中显示', () => { void showInFolder(target.absolute) }),
            menuItem('复制路径', () => { void copyPath(target.absolute) }),
            csep(),
            menuItem('粘贴', () => { void pasteInto(target.dirPath) }, { disabled: !clipboardPath }),
          )
          if (target.kind === 'dir') {
            panel.append(
              csep(),
              menuItem('重命名', () => { openRenameModal(target) }),
              menuItem('删除', () => { openDeleteModal(target) }, { danger: true }),
            )
          }
        }

        document.body.append(panel)
        const rect = panel.getBoundingClientRect()
        const x = Math.min(event.clientX, window.innerWidth - rect.width - 8)
        const y = Math.min(event.clientY, window.innerHeight - rect.height - 8)
        panel.style.left = `${Math.max(8, x)}px`
        panel.style.top = `${Math.max(8, y)}px`
        menu = panel

        const onPointerDown = (down: MouseEvent): void => {
          if (!panel.contains(down.target as Node)) close()
        }
        const onKey = (key: KeyboardEvent): void => {
          if (key.key === 'Escape') close()
        }
        const close = (): void => {
          closeMenu()
          document.removeEventListener('mousedown', onPointerDown, true)
          document.removeEventListener('keydown', onKey, true)
        }
        setTimeout(() => {
          document.addEventListener('mousedown', onPointerDown, true)
          document.addEventListener('keydown', onKey, true)
        }, 0)
      }

      function csep(): HTMLElement {
        const sep = document.createElement('div')
        sep.className = 'ft-menu-sep'
        return sep
      }

      // ── 弹窗 ──

      const openModal = (build: (close: () => void) => HTMLElement): void => {
        const backdrop = document.createElement('div')
        backdrop.className = 'ft-backdrop'
        const close = (): void => backdrop.remove()
        const panel = build(close)
        backdrop.append(panel)
        backdrop.addEventListener('mousedown', (event) => {
          if (event.target === backdrop) close()
        })
        document.body.append(backdrop)
        const input = panel.querySelector('input')
        input?.focus()
        input?.select?.()
      }

      const openCreateModal = (kind: 'file' | 'folder', parentDir: string): void => {
        openModal((close) => {
          const panel = document.createElement('div')
          panel.className = 'ft-modal'
          const title = document.createElement('h3')
          title.className = 'ft-modal-title'
          title.textContent = kind === 'file' ? '新建文件' : '新建文件夹'
          const sub = document.createElement('p')
          sub.className = 'ft-modal-sub'
          sub.textContent = parentDir
          const input = document.createElement('input')
          input.className = 'ft-input'
          input.placeholder = kind === 'file' ? '文件名，如 notes.md' : '文件夹名'
          panel.append(title, sub, input)

          let ext = kind === 'file' ? 'md' : ''
          if (kind === 'file') {
            const grid = document.createElement('div')
            grid.className = 'ft-grid'
            const groupField = document.createElement('label')
            groupField.className = 'ft-field'
            const groupLabel = document.createElement('span')
            groupLabel.textContent = '类别'
            const groupSelect = document.createElement('select')
            groupSelect.className = 'ft-select'
            EXT_GROUPS.forEach((group, index) => {
              const option = document.createElement('option')
              option.value = String(index)
              option.textContent = group.label
              groupSelect.append(option)
            })
            groupField.append(groupLabel, groupSelect)

            const extField = document.createElement('label')
            extField.className = 'ft-field'
            const extLabel = document.createElement('span')
            extLabel.textContent = '格式'
            const extSelect = document.createElement('select')
            extSelect.className = 'ft-select'
            const fillExts = (index: number): void => {
              extSelect.replaceChildren()
              const none = document.createElement('option')
              none.value = ''
              none.textContent = '无扩展名'
              extSelect.append(none)
              for (const item of EXT_GROUPS[index]?.exts ?? []) {
                const option = document.createElement('option')
                option.value = item
                option.textContent = `.${item}`
                extSelect.append(option)
              }
              ext = EXT_GROUPS[index]?.exts[0] ?? ''
              extSelect.value = ext
            }
            fillExts(0)
            groupSelect.addEventListener('change', () => fillExts(Number(groupSelect.value)))
            extSelect.addEventListener('change', () => { ext = extSelect.value })
            input.addEventListener('input', () => {
              const match = /\.([^./\\]+)$/u.exec(input.value)
              if (!match) return
              const found = (match[1] ?? '').toLowerCase()
              const index = EXT_GROUPS.findIndex((group) => group.exts.includes(found))
              if (index < 0) return
              groupSelect.value = String(index)
              fillExts(index)
              extSelect.value = found
              ext = found
            })
            extField.append(extLabel, extSelect)
            grid.append(groupField, extField)
            panel.append(grid)
          }

          const actionsRow = document.createElement('div')
          actionsRow.className = 'ft-modal-actions'
          const cancel = document.createElement('button')
          cancel.type = 'button'
          cancel.className = 'ft-modal-btn'
          cancel.textContent = '取消'
          const confirm = document.createElement('button')
          confirm.type = 'button'
          confirm.className = 'ft-modal-btn primary'
          confirm.textContent = '创建'
          actionsRow.append(cancel, confirm)
          panel.append(actionsRow)

          const submit = async (): Promise<void> => {
            const raw = input.value.trim()
            if (!raw) return
            const name = kind === 'folder' ? raw : withExtension(raw, ext)
            confirm.disabled = true
            try {
              if (kind === 'file') {
                if (!bridge.createFile) throw new Error('当前宿主不支持新建文件')
                await bridge.createFile(joinPath(parentDir, name))
              } else {
                if (!bridge.createFolder) throw new Error('当前宿主不支持新建文件夹')
                await bridge.createFolder(joinPath(parentDir, name))
              }
              close()
              notify(kind === 'file' ? `已创建 ${name}` : `已创建文件夹 ${name}`)
              await reloadTree()
            } catch (error) {
              confirm.disabled = false
              notify(errorText(error))
            }
          }
          cancel.addEventListener('click', close)
          confirm.addEventListener('click', () => { void submit() })
          input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') void submit()
            if (event.key === 'Escape') close()
          })
          return panel
        })
      }

      const openRenameModal = (target: MenuTarget): void => {
        openModal((close) => {
          const panel = document.createElement('div')
          panel.className = 'ft-modal'
          const title = document.createElement('h3')
          title.className = 'ft-modal-title'
          title.textContent = '重命名'
          const sub = document.createElement('p')
          sub.className = 'ft-modal-sub'
          sub.textContent = target.absolute
          const input = document.createElement('input')
          input.className = 'ft-input'
          input.value = target.name
          const actionsRow = document.createElement('div')
          actionsRow.className = 'ft-modal-actions'
          const cancel = document.createElement('button')
          cancel.type = 'button'
          cancel.className = 'ft-modal-btn'
          cancel.textContent = '取消'
          const confirm = document.createElement('button')
          confirm.type = 'button'
          confirm.className = 'ft-modal-btn primary'
          confirm.textContent = '重命名'
          actionsRow.append(cancel, confirm)
          panel.append(title, sub, input, actionsRow)

          const submit = async (): Promise<void> => {
            const name = input.value.trim()
            if (!name || name === target.name) {
              close()
              return
            }
            confirm.disabled = true
            try {
              if (!bridge.renameEntry) throw new Error('当前宿主不支持重命名')
              await bridge.renameEntry(target.absolute, name)
              close()
              notify(`已重命名为 ${name}`)
              await reloadTree()
            } catch (error) {
              confirm.disabled = false
              notify(errorText(error))
            }
          }
          cancel.addEventListener('click', close)
          confirm.addEventListener('click', () => { void submit() })
          input.addEventListener('keydown', (event) => {
            if (event.key === 'Enter') void submit()
            if (event.key === 'Escape') close()
          })
          return panel
        })
      }

      const openDeleteModal = (target: MenuTarget): void => {
        openModal((close) => {
          const panel = document.createElement('div')
          panel.className = 'ft-modal'
          const title = document.createElement('h3')
          title.className = 'ft-modal-title'
          title.textContent = target.kind === 'dir' ? '删除文件夹' : '删除文件'
          const sub = document.createElement('p')
          sub.className = 'ft-modal-sub'
          sub.textContent = `${target.name}\n${target.absolute}\n\n删除后不可恢复。`
          sub.style.whiteSpace = 'pre-wrap'
          const actionsRow = document.createElement('div')
          actionsRow.className = 'ft-modal-actions'
          const cancel = document.createElement('button')
          cancel.type = 'button'
          cancel.className = 'ft-modal-btn'
          cancel.textContent = '取消'
          const confirm = document.createElement('button')
          confirm.type = 'button'
          confirm.className = 'ft-modal-btn danger'
          confirm.textContent = '删除'
          actionsRow.append(cancel, confirm)
          panel.append(title, sub, actionsRow)

          const submit = async (): Promise<void> => {
            confirm.disabled = true
            try {
              if (!bridge.deleteEntry) throw new Error('当前宿主不支持删除')
              await bridge.deleteEntry(target.absolute)
              close()
              notify(`已删除 ${target.name}`)
              if (activePath === target.openPath) setActive(null)
              await reloadTree()
            } catch (error) {
              confirm.disabled = false
              notify(errorText(error))
            }
          }
          cancel.addEventListener('click', close)
          confirm.addEventListener('click', () => { void submit() })
          return panel
        })
      }

      // ── 文件操作 ──

      const showInFolder = async (path: string): Promise<void> => {
        try {
          await bridge.showItemInFolder?.(path)
        } catch (error) {
          notify(errorText(error))
        }
      }

      const copyPath = async (path: string): Promise<void> => {
        try {
          await bridge.writeClipboard?.(path)
          notify('路径已复制')
        } catch (error) {
          notify(errorText(error))
        }
      }

      /** 内部拖拽：把条目移动到目标目录。 */
      const moveInto = async (source: string, targetDir: string): Promise<void> => {
        try {
          if (!bridge.moveEntry) throw new Error('当前宿主不支持移动')
          await bridge.moveEntry(source, targetDir)
          notify('已移动')
          await reloadTree()
        } catch (error) {
          notify(errorText(error))
        }
      }

      const pasteInto = async (targetDir: string): Promise<void> => {
        if (!clipboardPath) return
        try {
          if (!bridge.copyEntry) throw new Error('当前宿主不支持复制')
          await bridge.copyEntry(clipboardPath, targetDir)
          notify('已粘贴')
          await reloadTree()
        } catch (error) {
          notify(errorText(error))
        }
      }

      const removeExtra = async (root: RootNode): Promise<void> => {
        try {
          await bridge.workspace?.removeExtra(root.absolute)
          openPaths.delete(root.id)
          notify(`已移除 ${root.label}`)
          await loadRoots()
        } catch (error) {
          notify(errorText(error))
        }
      }

      // ── 模糊查找（文件名 / 文件内容）──
      // 全部走宿主已有的 listDir / readFile，不新增任何 IPC，基座保持不动。

      /** 单个命中：一条文件记录（含若干匹配行）。 */
      interface SearchHit {
        root: RootNode
        /** 打开预览用的路径（与树里一致） */
        openPath: string
        name: string
        /** 相对所属根的展示路径 */
        display: string
        /** 名称/路径是否命中 */
        byName: boolean
        /** 命中行（1 起算的行号 + 片段） */
        lines: Array<{ no: number; text: string }>
      }

      let searchToken = 0
      let searchTimer: number | undefined
      let searchHits: SearchHit[] = []
      let searchSelected = -1
      let searchOpen = false
      /** 输入法组合中（拼音未上屏）：此时不触发搜索，避免重排打断候选。 */
      let composing = false

      const cancelSearch = (): void => {
        searchToken += 1
        if (searchTimer !== undefined) {
          window.clearTimeout(searchTimer)
          searchTimer = undefined
        }
      }

      /** 进度说明只写进结果区顶部，不动搜索行。 */
      const setSearchInfo = (message: string): void => {
        searchCount.textContent = message
      }

      const renderSearchStatus = (message: string): void => {
        hitList.replaceChildren()
        setSearchInfo('')
        if (message) {
          const empty = document.createElement('div')
          empty.className = 'ft-empty'
          empty.textContent = message
          hitList.append(empty)
        }
      }

      const highlightInto = (target: HTMLElement, text: string, needle: string): void => {
        if (!needle) {
          target.textContent = text
          return
        }
        const lower = text.toLowerCase()
        const key = needle.toLowerCase()
        let index = 0
        let at = lower.indexOf(key, index)
        if (at < 0) {
          target.textContent = text
          return
        }
        while (at >= 0) {
          if (at > index) target.append(text.slice(index, at))
          const mark = document.createElement('mark')
          mark.textContent = text.slice(at, at + key.length)
          target.append(mark)
          index = at + key.length
          at = lower.indexOf(key, index)
        }
        if (index < text.length) target.append(text.slice(index))
      }

      const openHit = (hit: SearchHit): void => {
        setActive(hit.openPath)
        context.events.emit('file/open', { path: hit.openPath, name: hit.name })
      }

      const renderHits = (): void => {
        hitList.replaceChildren()
        setSearchInfo(searchHits.length > 0 ? `${searchHits.length} 个文件` : '')
        if (searchHits.length === 0) {
          const empty = document.createElement('div')
          empty.className = 'ft-empty'
          empty.textContent = '没有匹配的文件'
          hitList.append(empty)
          return
        }
        searchHits.forEach((hit, index) => {
          const row = document.createElement('button')
          row.type = 'button'
          row.className = `ft-hit${index === searchSelected ? ' selected' : ''}`
          const headRow = document.createElement('span')
          headRow.className = 'ft-hit-head'
          headRow.append(iconSpan(fileTypeStyle(hit.name)))
          const name = document.createElement('span')
          name.className = 'ft-hit-name'
          if (hit.byName) highlightInto(name, hit.name, searchInput.value.trim())
          else name.textContent = hit.name
          name.title = hit.name
          const path = document.createElement('span')
          path.className = 'ft-hit-path'
          path.textContent = hit.display
          path.title = hit.display
          headRow.append(name, path)
          row.append(headRow)

          if (hit.lines.length > 0) {
            const lines = document.createElement('span')
            lines.className = 'ft-hit-lines'
            for (const line of hit.lines) {
              const lineRow = document.createElement('span')
              lineRow.className = 'ft-hit-line'
              const no = document.createElement('span')
              no.className = 'ft-hit-no'
              no.textContent = String(line.no)
              const text = document.createElement('span')
              text.className = 'ft-hit-text'
              highlightInto(text, line.text, searchInput.value.trim())
              lineRow.append(no, text)
              lines.append(lineRow)
            }
            row.append(lines)
          }

          row.addEventListener('click', () => {
            searchSelected = index
            for (const other of hitList.querySelectorAll('.ft-hit')) other.classList.remove('selected')
            row.classList.add('selected')
            openHit(hit)
          })
          hitList.append(row)
        })
      }

      const runSearch = async (): Promise<void> => {
        // 组合中一律不搜：任何重排都可能让候选窗与插入点错位（上次就是这里出的问题）。
        if (composing) return
        const query = searchInput.value.trim()
        const mode = searchMode.value as 'both' | 'name' | 'content'
        cancelSearch()
        const token = searchToken
        if (!query) {
          searchHits = []
          searchSelected = -1
          renderSearchStatus('')
          return
        }
        renderSearchStatus('搜索中…')

        // 第一步：把候选文件全部列出来（目录遍历与读文件分开，名称模式完全不读文件）。
        interface Candidate {
          root: RootNode
          openPath: string
          name: string
          display: string
          byName: boolean
        }
        const candidates: Candidate[] = []
        let scanned = 0
        let truncated = false

        const walk = async (root: RootNode, dir: string, depth: number): Promise<void> => {
          if (token !== searchToken || disposed || truncated) return
          if (depth > MAX_SEARCH_DEPTH) return
          const entries = await bridge.listDir?.(dir) ?? []
          if (token !== searchToken || disposed) return
          for (const entry of entries) {
            if (token !== searchToken || disposed || truncated) return
            const logical = root.kind === 'workspace' ? entry.path : joinPath(root.base, entry.path)
            if (entry.type === 'directory') {
              if (SKIP_SEARCH_DIRS.has(entry.name)) continue
              await walk(root, logical, depth + 1)
              continue
            }
            scanned += 1
            if (scanned > MAX_SEARCH_FILES) {
              truncated = true
              return
            }
            candidates.push({
              root,
              openPath: logical,
              name: entry.name,
              display: root.kind === 'workspace' ? entry.path : logical,
              byName: mode !== 'content' && fuzzyScore(logical, query) >= 0,
            })
            if (scanned % 200 === 0) setSearchInfo(`已扫描 ${scanned} 个文件…`)
          }
        }

        try {
          for (const root of roots) await walk(root, root.kind === 'workspace' ? '' : root.base, 0)
        } catch (error) {
          if (token !== searchToken || disposed) return
          renderSearchStatus(`搜索失败: ${errorText(error)}`)
          return
        }
        if (token !== searchToken || disposed) return

        // 第二步：内容匹配（小并发，读不到内容的文件直接算无命中）。
        const hits: SearchHit[] = []
        if (mode === 'name') {
          for (const item of candidates) {
            if (!item.byName) continue
            hits.push({ ...item, lines: [] })
          }
        } else {
          let cursor = 0
          const worker = async (): Promise<void> => {
            while (cursor < candidates.length) {
              if (token !== searchToken || disposed) return
              const index = cursor
              cursor += 1
              const item = candidates[index]
              if (!item) continue
              const lines = await matchLines(bridge.readFile, item.openPath, query)
              if (!item.byName && lines.length === 0) continue
              hits.push({ ...item, lines })
              if (hits.length % 20 === 0) setSearchInfo(`命中 ${hits.length} 个文件…`)
            }
          }
          await Promise.all(Array.from({ length: SEARCH_CONCURRENCY }, () => worker()))
        }
        if (token !== searchToken || disposed) return
        if (hits.length > MAX_SEARCH_HITS) {
          hits.length = MAX_SEARCH_HITS
          truncated = true
        }

        hits.sort((left, right) => {
          if (left.byName !== right.byName) return left.byName ? -1 : 1
          const leftScore = fuzzyScore(left.display, query)
          const rightScore = fuzzyScore(right.display, query)
          if (leftScore !== rightScore) return rightScore - leftScore
          return left.display.localeCompare(right.display)
        })
        searchHits = hits
        searchSelected = hits.length > 0 ? 0 : -1
        renderHits()
        if (truncated) setSearchInfo(`${hits.length} 个文件（结果已截断）`)
      }

      const scheduleSearch = (): void => {
        if (searchTimer !== undefined) window.clearTimeout(searchTimer)
        searchTimer = window.setTimeout(() => {
          searchTimer = undefined
          void runSearch()
        }, 260)
      }

      const setSearchOpen = (open: boolean): void => {
        searchOpen = open
        searchBar.hidden = !open
        results.hidden = !open
        tree.hidden = open
        searchButton.textContent = open ? '收起' : '搜索'
        if (open) {
          // 不做 select()：全选会与输入法抢选区，组合中的字符容易落到光标前面。
          searchInput.focus()
          scheduleSearch()
        } else {
          cancelSearch()
          composing = false
          searchHits = []
          searchSelected = -1
          hitList.replaceChildren()
          setSearchInfo('')
        }
      }

      searchButton.addEventListener('click', () => setSearchOpen(!searchOpen))
      // 输入法组合期间不触发搜索：重排结果会让候选窗与插入点错位。
      searchInput.addEventListener('compositionstart', () => { composing = true })
      searchInput.addEventListener('compositionend', () => {
        composing = false
        scheduleSearch()
      })
      searchInput.addEventListener('input', () => {
        if (composing) return
        scheduleSearch()
      })
      searchMode.addEventListener('change', () => { void runSearch() })
      searchInput.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          setSearchOpen(false)
          return
        }
        // 回车在拼音候选阶段属于输入法，不能拿去切结果。
        if (event.key !== 'Enter' || composing || event.isComposing || searchHits.length === 0) return
        event.preventDefault()
        const step = event.shiftKey ? -1 : 1
        searchSelected = (searchSelected + step + searchHits.length) % searchHits.length
        const hit = searchHits[searchSelected]
        if (!hit) return
        for (const other of hitList.querySelectorAll('.ft-hit')) other.classList.remove('selected')
        const row = hitList.children[searchSelected] as HTMLElement | undefined
        row?.classList.add('selected')
        row?.scrollIntoView({ block: 'nearest' })
        openHit(hit)
      })

      const onGlobalKey = (event: KeyboardEvent): void => {
        if (event.isComposing) return
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
          if (!rootEl.isConnected || rootEl.offsetParent === null) return
          const active = document.activeElement
          if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) {
            if (active !== searchInput) return
          }
          event.preventDefault()
          if (!searchOpen) setSearchOpen(true)
          else searchInput.focus()
        }
      }
      document.addEventListener('keydown', onGlobalKey)

      // ── 根列表与刷新 ──

      const loadRoots = async (): Promise<void> => {
        const workspace = await bridge.workspace?.get().catch(() => undefined)
        const extras = await bridge.workspace?.extras().catch(() => undefined)
        if (disposed) return
        const next: RootNode[] = []
        if (workspace?.path) {
          next.push({
            id: 'workspace',
            kind: 'workspace',
            base: '',
            absolute: workspace.path,
            label: baseName(workspace.path) || workspace.path,
          })
        }
        for (const dir of extras?.dirs ?? []) {
          next.push({
            id: `extra:${dir}`,
            kind: 'extra',
            base: dir,
            absolute: dir,
            label: baseName(dir) || dir,
          })
        }
        roots = next
        renderRoots()
      }

      const renderRoots = (): void => {
        const scroll = tree.scrollTop
        tree.replaceChildren()
        rowByPath.clear()
        loadedDirs.clear()
        for (const root of roots) tree.append(renderRoot(root))
        if (activePath) {
          for (const [key, row] of rowByPath) row.classList.toggle('active', key === activePath)
        }
        tree.scrollTop = scroll
      }

      const reloadTree = async (silent = false): Promise<void> => {
        if (reloading) {
          reloadQueued = true
          return
        }
        reloading = true
        if (!silent) status.textContent = '读取中…'
        try {
          await loadRoots()
          if (!disposed) status.textContent = ''
        } catch (error) {
          if (!disposed) status.textContent = `读取失败: ${errorText(error)}`
        } finally {
          reloading = false
          if (reloadQueued && !disposed) {
            reloadQueued = false
            void reloadTree(silent)
          }
        }
      }

      chooseButton.addEventListener('click', () => { void chooseFolder() })
      addButton.addEventListener('click', () => { void addExtraDir() })
      refreshButton.addEventListener('click', () => { void reloadTree() })

      const chooseFolder = async (): Promise<void> => {
        try {
          const selected = await bridge.workspace?.choose()
          if (!selected) return
          openPaths.clear()
          setActive(null)
          await reloadTree()
          context.events.emit('workspace/changed', { path: selected.path })
        } catch (error) {
          status.textContent = `打开失败: ${errorText(error)}`
        }
      }

      const addExtraDir = async (): Promise<void> => {
        try {
          const result = await bridge.workspace?.addExtra()
          if (!result) return
          await reloadTree()
          notify('已添加附加目录')
        } catch (error) {
          notify(`添加失败: ${errorText(error)}`)
        }
      }

      // 预览打开任意文件时高亮并滚动到可见位置。
      const offOpen = context.events.on<{ path?: string }>('file/open', (payload) => {
        if (!payload?.path) return
        setActive(payload.path)
        const row = rowByPath.get(payload.path)
        row?.scrollIntoView({ block: 'nearest' })
      })

      const offWorkspace = context.events.on('workspace/changed', () => {
        openPaths.clear()
        setActive(null)
        void reloadTree()
        // 根列表变化后搜索范围也变了：重跑一次，或清空旧结果。
        if (searchOpen) scheduleSearch()
        else {
          cancelSearch()
          searchHits = []
          searchSelected = -1
          hitList.replaceChildren()
          setSearchInfo('')
        }
      })

      // 文件监听：只同步受影响的已展开目录。渲染视频时会短时间写入大量帧图片，
      // 整树重建会让文件树不停闪动，这里改成静默增量更新。
      const pendingDirs = new Set<string>()
      let syncTimer: number | undefined
      let silentReloadTimer: number | undefined

      const flushDirSync = async (): Promise<void> => {
        const targets = [...pendingDirs]
        pendingDirs.clear()
        if (targets.length === 0 || disposed) return
        const changed = new Set(targets.map(normalizePath))
        // 目录被删或整树重建后，旧容器不再连接，顺手清掉登记。
        for (const [key, state] of [...loadedDirs]) {
          if (!state.container.isConnected) loadedDirs.delete(key)
        }
        const jobs: Promise<void>[] = []
        for (const state of loadedDirs.values()) {
          if (!changed.has(state.normalized)) continue
          jobs.push(loadDir(state.root, state.logical, state.container, state.depth).catch((error: unknown) => {
            if (!disposed) status.textContent = `读取失败: ${errorText(error)}`
          }))
        }
        await Promise.all(jobs)
      }

      const scheduleDirSync = (dirs: readonly string[]): void => {
        for (const dir of dirs) pendingDirs.add(dir)
        if (syncTimer !== undefined) return
        syncTimer = window.setTimeout(() => {
          syncTimer = undefined
          void flushDirSync()
        }, 400)
      }

      /** 宿主没给出具体路径时的兜底：静默整树刷新，不显示读取状态。 */
      const scheduleSilentReload = (): void => {
        if (silentReloadTimer !== undefined) return
        silentReloadTimer = window.setTimeout(() => {
          silentReloadTimer = undefined
          void reloadTree(true)
        }, 400)
      }

      const offFsChange = bridge.onFsChange?.((payload) => {
        // 搜索打开时结果列表也要跟着磁盘变化重算（节流同上）。
        if (searchOpen && searchInput.value.trim()) scheduleSearch()
        const paths = (payload as { paths?: unknown } | undefined)?.paths
        if (!Array.isArray(paths) || paths.length === 0) {
          scheduleSilentReload()
          return
        }
        const dirs = paths.filter((path): path is string => typeof path === 'string').map(parentDirOf)
        if (dirs.length === 0) {
          scheduleSilentReload()
          return
        }
        scheduleDirSync(dirs)
      })

      void reloadTree()

      return () => {
        disposed = true
        if (noticeTimer !== undefined) window.clearTimeout(noticeTimer)
        if (syncTimer !== undefined) window.clearTimeout(syncTimer)
        if (silentReloadTimer !== undefined) window.clearTimeout(silentReloadTimer)
        offOpen()
        offWorkspace()
        offFsChange?.()
        cancelSearch()
        document.removeEventListener('keydown', onGlobalKey)
        closeMenu()
        document.querySelectorAll('.ft-backdrop').forEach((el) => el.remove())
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

// ── 模糊查找的全局限制与匹配规则 ──

/** 递归扫描时最多看的文件数，超出就截断，避免在大仓库里把界面卡住。 */
const MAX_SEARCH_FILES = 4000
/** 最多返回的命中文件数。 */
const MAX_SEARCH_HITS = 200
/** 最多往下走的目录层数。 */
const MAX_SEARCH_DEPTH = 12
/** 每个文件最多展示的匹配行数。 */
const MAX_MATCH_LINES = 3
/** 匹配行的最大长度，超出截断。 */
const MAX_MATCH_LINE_CHARS = 160
/** 读文件内容时的并发数，兼顾速度与主进程负载。 */
const SEARCH_CONCURRENCY = 6
/** 只按名称查找时不必读文件内容；内容查找跳过这些目录。 */
const SKIP_SEARCH_DIRS = new Set([
  'node_modules', '.git', '.svn', '.hg', '.sigma-plus', '.sigma2.0', 'dist', 'build', 'out',
  '.next', '.cache', '.venv', 'venv', '__pycache__', 'target', 'vendor', 'coverage',
])

/**
 * 名称模糊匹配：支持子序列（`ftree` 命中 `ui-file-tree`）与连续子串。
 * 命中返回分数（越大越相关），不命中返回 -1。
 */
function fuzzyScore(haystack: string, needle: string): number {
  if (!needle) return 0
  const text = haystack.toLowerCase()
  const key = needle.toLowerCase()
  const direct = text.indexOf(key)
  if (direct >= 0) return 1000 - Math.min(direct, 500) + (key.length / Math.max(text.length, 1)) * 100

  let score = 0
  let cursor = 0
  let streak = 0
  for (const char of key) {
    const at = text.indexOf(char, cursor)
    if (at < 0) return -1
    streak = at === cursor ? streak + 1 : 0
    score += 10 + streak * 4 - Math.min(at - cursor, 20)
    cursor = at + 1
  }
  return score
}

/** 判断一段文本是否视为可搜的文本（不含大量控制字符 / NUL）。 */
function looksBinary(sample: string): boolean {
  return /[\u0000-\u0008\u000E-\u001F]/u.test(sample)
}
/** 读文件并挑出匹配行；读不到（大文件 / 二进制 / 越权）一律当作无命中。 */
async function matchLines(
  readFile: ((path: string) => Promise<{ content: string }>) | undefined,
  path: string,
  needle: string,
): Promise<Array<{ no: number; text: string }>> {
  if (!readFile) return []
  let content = ''
  try {
    const file = await readFile(path)
    content = file?.content ?? ''
  } catch {
    return []
  }
  if (!content || looksBinary(content.slice(0, 2000))) return []
  const key = needle.toLowerCase()
  const found: Array<{ no: number; text: string }> = []
  const lines = content.split(/\r?\n/u)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (!line.toLowerCase().includes(key)) continue
    const trimmed = line.trim()
    const at = trimmed.toLowerCase().indexOf(key)
    const start = Math.max(0, at - 40)
    const slice = trimmed.slice(start, start + MAX_MATCH_LINE_CHARS)
    found.push({ no: index + 1, text: `${start > 0 ? '…' : ''}${slice}` })
    if (found.length >= MAX_MATCH_LINES) break
  }
  return found
}

function withExtension(name: string, ext: string): string {  const base = name.replace(/\.[^./\\]+$/u, '').replace(/[.\s]+$/u, '')
  if (!ext) return base || name
  return `${base || 'untitled'}.${ext}`
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  // IPC 错误会带上前缀，去掉后展示更干净
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '')
}

export default plugin
