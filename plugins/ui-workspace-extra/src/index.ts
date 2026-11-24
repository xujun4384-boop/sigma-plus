import type { UiDirEntry, UiPluginDefinition } from '@sigma-plus/ui'

const STYLE = `
.wx { display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.wx-head { display: flex; align-items: center; gap: 8px; }
.wx-status { margin: 0; font-size: 12px; color: var(--text-muted); }
.wx-add {
  margin-left: auto;
  background: none;
  border: 1px solid var(--border);
  border-radius: 6px;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  padding: 1px 8px;
  cursor: pointer;
}
.wx-add:hover { color: var(--brand-text); border-color: var(--brand); }
.wx-list { display: flex; flex-direction: column; gap: 4px; overflow: auto; min-height: 0; }
.wx-dir > summary {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  padding: 2px 0;
  color: var(--text);
  font-size: 13px;
}
.wx-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.wx-remove {
  margin-left: auto;
  background: none;
  border: 0;
  color: var(--text-muted);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  padding: 0 4px;
}
.wx-remove:hover { color: #e8463a; }
.wx-file {
  display: block;
  width: 100%;
  text-align: left;
  padding: 2px 0 2px 14px;
  background: none;
  border: 0;
  color: var(--text-muted);
  cursor: pointer;
  font: inherit;
  font-size: 13px;
}
.wx-file:hover { color: var(--brand-text); }
`

/** 附加目录是独立 UI 插件：不需要时可在插件管理里关掉。 */
const plugin: UiPluginDefinition = {
  id: 'ui-workspace-extra',
  name: '附加目录',
  contributions: [{
    id: 'workspace-extra.files',
    slot: 'files',
    title: '附加目录',
    order: 60,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      let disposed = false
      /** 刷新时恢复展开状态：key 是附加目录内的绝对路径。 */
      const openDirs = new Set<string>()
      let loadSeq = 0

      const root = document.createElement('div')
      root.className = 'wx'
      const head = document.createElement('div')
      head.className = 'wx-head'
      const status = document.createElement('p')
      status.className = 'wx-status'
      const add = document.createElement('button')
      add.type = 'button'
      add.className = 'wx-add'
      add.textContent = '添加目录'
      head.append(status, add)
      const list = document.createElement('div')
      list.className = 'wx-list'
      root.append(head, list)
      mount.append(root)

      const bridge = context.bridge
      if (!bridge?.listDir || !bridge.workspace) {
        status.textContent = '浏览器预览模式：未连接内核'
        add.hidden = true
        return () => {
          disposed = true
          removeStyle()
          mount.replaceChildren()
        }
      }

      const baseName = (path: string): string => {
        const parts = path.split(/[\\/]/u).filter(Boolean)
        return parts[parts.length - 1] ?? path
      }

      const joinPath = (rootPath: string, child: string): string => {
        const left = rootPath.replace(/[\\/]+$/u, '')
        const right = child.replace(/^[\\/]+/u, '')
        return right ? `${left}/${right}` : left
      }

      const loadDir = async (
        rootPath: string,
        dirPath: string,
        container: HTMLElement,
        depth: number,
      ): Promise<void> => {
        const entries = await bridge.listDir?.(dirPath) ?? []
        if (disposed) return
        for (const entry of entries) {
          if (disposed) return
          const absolute = joinPath(rootPath, entry.path)
          if (entry.type === 'directory') {
            container.append(renderDirectory(rootPath, absolute, entry, depth + 1))
          } else {
            container.append(renderFile(absolute, entry, depth + 1))
          }
        }
      }

      const renderDirectory = (
        rootPath: string,
        dirPath: string,
        entry: UiDirEntry,
        depth: number,
      ): HTMLElement => {
        const details = document.createElement('details')
        const summary = document.createElement('summary')
        summary.textContent = entry.name
        summary.style.paddingLeft = `${depth * 10}px`
        details.append(summary)
        const children = document.createElement('div')
        details.append(children)

        let loaded = false
        const loadChildren = (): void => {
          if (!details.open || loaded) return
          loaded = true
          void loadDir(rootPath, dirPath, children, depth)
            .catch((error: unknown) => {
              if (!disposed) status.textContent = `读取失败: ${error instanceof Error ? error.message : String(error)}`
            })
        }
        details.addEventListener('toggle', () => {
          if (details.open) openDirs.add(dirPath)
          else openDirs.delete(dirPath)
          loadChildren()
        })
        if (openDirs.has(dirPath)) {
          details.open = true
          loadChildren()
        }
        return details
      }

      const renderFile = (absolute: string, entry: UiDirEntry, depth: number): HTMLButtonElement => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'wx-file'
        button.textContent = entry.name
        button.style.paddingLeft = `${depth * 10 + 14}px`
        button.addEventListener('click', () => {
          context.events.emit('file/open', { path: absolute })
        })
        return button
      }

      const render = (dirs: string[]): void => {
        list.replaceChildren()
        status.textContent = dirs.length === 0 ? '还没有附加目录' : `${dirs.length} 个附加目录`
        for (const dir of dirs) {
          const details = document.createElement('details')
          details.className = 'wx-dir'
          const summary = document.createElement('summary')
          const name = document.createElement('span')
          name.className = 'wx-name'
          name.textContent = baseName(dir)
          summary.title = dir
          const remove = document.createElement('button')
          remove.type = 'button'
          remove.className = 'wx-remove'
          remove.textContent = '移除'
          remove.addEventListener('click', (event) => {
            event.preventDefault()
            event.stopPropagation()
            void removeDir(dir)
          })
          summary.append(name, remove)
          const children = document.createElement('div')
          details.append(summary, children)

          let loaded = false
          const loadChildren = (): void => {
            if (!details.open || loaded) return
            loaded = true
            void loadDir(dir, dir, children, 0)
              .catch((error: unknown) => {
                if (!disposed) status.textContent = `读取失败: ${error instanceof Error ? error.message : String(error)}`
              })
          }
          details.addEventListener('toggle', () => {
            if (details.open) openDirs.add(dir)
            else openDirs.delete(dir)
            loadChildren()
          })
          if (openDirs.has(dir)) {
            details.open = true
            loadChildren()
          }
          list.append(details)
        }
      }

      const load = async (): Promise<void> => {
        const seq = ++loadSeq
        try {
          const result = await bridge.workspace?.extras()
          if (disposed || seq !== loadSeq) return
          render(result?.dirs ?? [])
        } catch (error) {
          if (!disposed) status.textContent = `读取失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      const addDir = async (): Promise<void> => {
        try {
          const result = await bridge.workspace?.addExtra()
          if (!result) return
          await load()
        } catch (error) {
          status.textContent = `添加失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      const removeDir = async (dir: string): Promise<void> => {
        try {
          await bridge.workspace?.removeExtra(dir)
          await load()
        } catch (error) {
          status.textContent = `移除失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      add.addEventListener('click', () => {
        void addDir()
      })
      const offWorkspace = context.events.on('workspace/changed', () => {
        openDirs.clear()
        void load()
      })
      const offFsChange = bridge.onFsChange?.(() => {
        void load()
      })
      void load()

      return () => {
        disposed = true
        offWorkspace()
        offFsChange?.()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
