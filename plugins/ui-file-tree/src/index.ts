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
      actions.append(chooseButton, addButton, refreshButton)
      head.append(actions)

      const status = document.createElement('p')
      status.className = 'ft-status'
      const tree = document.createElement('div')
      tree.className = 'ft-tree'
      rootEl.append(head, status, tree)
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
        closeMenu()
        document.querySelectorAll('.ft-backdrop').forEach((el) => el.remove())
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

function withExtension(name: string, ext: string): string {
  const base = name.replace(/\.[^./\\]+$/u, '').replace(/[.\s]+$/u, '')
  if (!ext) return base || name
  return `${base || 'untitled'}.${ext}`
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  // IPC 错误会带上前缀，去掉后展示更干净
  return message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/u, '')
}

export default plugin
