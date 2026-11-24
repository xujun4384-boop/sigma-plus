import type { UiPluginDefinition } from '@sigma-plus/ui'

interface MarketComponentView {
  type: 'plugin' | 'skill' | 'mcp'
  id?: string
}

interface MarketInstalled {
  id: string
  name: string
  version: string
  installedAt: string
  components: Array<{ type: 'plugin' | 'skill'; id: string; path: string }>
}

interface ComponentState {
  type: 'plugin' | 'skill' | 'mcp'
  id: string
  enabled: boolean
}

interface PackageState {
  id: string
  enabled: boolean
  components: ComponentState[]
}

interface MarketEntryView {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  permissions?: string[]
  kind?: string
  catalog: string
  components: MarketComponentView[]
  installed: MarketInstalled | null
  updateAvailable: boolean
  state: PackageState | null
}

const STYLE = `
.mk { display: flex; flex-direction: column; gap: 10px; }
.mk-head { display: flex; align-items: center; gap: 8px; }
.mk-status { flex: 1; margin: 0; color: var(--text); }
.mk-refresh {
  height: 28px; padding: 0 12px;
  border-radius: 6px; border: 1px solid var(--border);
  background: var(--surface-muted); color: var(--text);
  font: inherit; cursor: pointer;
}
.mk-refresh:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.mk-refresh:disabled { opacity: .55; cursor: default; }
.mk-list { display: flex; flex-direction: column; gap: 8px; }
.mk-card {
  display: flex; align-items: flex-start; gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border); border-radius: 8px;
  background: var(--surface);
}
.mk-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
.mk-title { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.mk-name { font-weight: 600; }
.mk-version { font-size: 12px; color: var(--text-muted); }
.mk-desc { margin: 0; font-size: 12px; color: var(--text-muted); }
.mk-perms { display: flex; flex-wrap: wrap; gap: 4px; }
.mk-perm {
  font-size: 11px; padding: 1px 6px; border-radius: 10px;
  background: var(--surface-muted); color: var(--text-muted);
}
.mk-actions { flex: none; display: flex; gap: 6px; align-items: center; }
.mk-actions button {
  height: 26px; padding: 0 12px;
  border-radius: 6px; border: 1px solid var(--border);
  background: var(--surface-muted); color: var(--text);
  font: inherit; cursor: pointer;
}
.mk-actions button:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.mk-actions button:disabled { opacity: .55; cursor: default; }
.mk-installed { font-size: 12px; color: var(--text-muted); }
.mk-state {
  font-size: 11px; padding: 1px 8px; border-radius: 10px;
  border: 1px solid var(--border);
  color: var(--text-muted);
}
.mk-state[data-enabled="true"] { color: var(--brand-text); border-color: var(--brand); }
.mk-state[data-enabled="false"] { color: #e8463a; border-color: #e8463a; }
.mk-state[data-partial="true"] { color: #d29b1d; border-color: #d29b1d; }
.mk-hint { margin: 0; font-size: 12px; color: var(--text-muted); line-height: 20px; }
.mk-empty { margin: 0; font-size: 12px; color: var(--text-muted); }
`

/**
 * 插件市场设置页：目录读取与安装动作都在 plugin-market 插件里，
 * 这里只负责展示、确认与刷新，不认识下载或解包细节。
 */
const plugin: UiPluginDefinition = {
  id: 'ui-market',
  name: '插件市场',
  settingsPages: [{
    id: 'market',
    title: '插件市场',
    order: 40,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge
      let disposed = false
      let entries: MarketEntryView[] = []
      let busy = ''

      const root = document.createElement('div')
      root.className = 'mk'
      const head = document.createElement('div')
      head.className = 'mk-head'
      const status = document.createElement('p')
      status.className = 'mk-status'
      status.textContent = '正在读取市场清单…'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.className = 'mk-refresh'
      refresh.textContent = '刷新'
      head.append(status, refresh)
      const list = document.createElement('div')
      list.className = 'mk-list'
      const installedLine = document.createElement('p')
      installedLine.className = 'mk-installed'
      const hint = document.createElement('p')
      hint.className = 'mk-hint'
      hint.textContent = '安装后的插件落在用户插件目录，内核会自动发现；'
        + '插件若要出现在「插件」标签页，需要在 plugin.json 里声明 ui。'
      root.append(head, installedLine, list, hint)
      mount.append(root)

      if (!bridge) {
        status.textContent = '浏览器预览模式：未连接内核'
        refresh.disabled = true
        return () => {
          disposed = true
          removeStyle()
          mount.replaceChildren()
        }
      }

      const invoke = (operation: string, payload?: Record<string, unknown>): Promise<unknown> => (
        bridge.invokePlugin('plugin-market', operation, payload)
      )

      const actionButton = (label: string, onClick: () => void): HTMLButtonElement => {
        const button = document.createElement('button')
        button.type = 'button'
        button.textContent = label
        button.addEventListener('click', onClick)
        return button
      }

      const render = (): void => {
        list.replaceChildren()
        const installed = entries.filter((entry) => entry.installed !== null)
        installedLine.textContent = installed.length > 0
          ? `已安装 ${installed.length} 个市场插件：${installed.map((entry) => entry.name).join('、')}`
          : '还没有从市场安装插件'

        if (entries.length === 0) {
          const empty = document.createElement('p')
          empty.className = 'mk-empty'
          empty.textContent = '市场清单为空。本地市场还没有插件（market/catalog.json）；'
            + '也可以在「插件」页打开插件市场的详情，在 sources 里添加远程清单。'
          list.append(empty)
          return
        }

        for (const entry of entries) {
          const card = document.createElement('div')
          card.className = 'mk-card'
          card.dataset.marketEntry = entry.id
          const main = document.createElement('div')
          main.className = 'mk-main'
          const title = document.createElement('div')
          title.className = 'mk-title'
          const name = document.createElement('span')
          name.className = 'mk-name'
          name.textContent = entry.name
          const version = document.createElement('span')
          version.className = 'mk-version'
          version.textContent = `v${entry.version}${entry.author ? ` · ${entry.author}` : ''}`
          title.append(name, version)
          main.append(title)

          if (entry.description) {
            const desc = document.createElement('p')
            desc.className = 'mk-desc'
            desc.textContent = entry.description
            main.append(desc)
          }

          const components = entry.components ?? []
          if (components.length > 0) {
            const badges = document.createElement('div')
            badges.className = 'mk-perms'
            const labels: Record<string, string> = { plugin: '插件', skill: '技能', mcp: 'MCP' }
            for (const component of components) {
              const chip = document.createElement('span')
              chip.className = 'mk-perm'
              chip.textContent = labels[component.type] ?? component.type
              badges.append(chip)
            }
            main.append(badges)
          }

          const permissions = entry.permissions ?? []
          if (permissions.length > 0) {
            const perms = document.createElement('div')
            perms.className = 'mk-perms'
            for (const permission of permissions) {
              const chip = document.createElement('span')
              chip.className = 'mk-perm'
              chip.textContent = permission
              perms.append(chip)
            }
            main.append(perms)
          }

          const actions = document.createElement('div')
          actions.className = 'mk-actions'
          if (entry.installed) {
            const state = entry.state
            if (state) {
              const chip = document.createElement('span')
              chip.className = 'mk-state'
              const enabledCount = state.components.filter((c) => c.enabled).length
              const total = state.components.length
              const partial = !state.enabled && enabledCount > 0
              chip.dataset.enabled = String(state.enabled)
              chip.dataset.partial = String(partial)
              chip.textContent = state.enabled
                ? '已启用'
                : partial ? `部分停用 (${enabledCount}/${total})` : '已停用'
              actions.append(chip)

              const toggle = actionButton(state.enabled ? '停用' : '启用', () => {
                const next = !state.enabled
                const detail = state.components
                  .map((c) => `${c.type === 'mcp' ? 'MCP' : c.type === 'skill' ? '技能' : '插件'} ${c.id}`)
                  .join('、')
                const message = next
                  ? `启用 ${entry.name}？\n将同时启用：${detail}`
                  : `停用 ${entry.name}？\n将同时停用：${detail}\n停用后模型将不再看到对应工具与技能。`
                if (!window.confirm(message)) return
                void runToggle(entry, next)
              })
              toggle.dataset.marketAction = state.enabled ? 'disable' : 'enable'
              actions.append(toggle)
            }

            const label = document.createElement('span')
            label.className = 'mk-installed'
            label.textContent = entry.updateAvailable
              ? `v${entry.installed.version}${entry.updateAvailable ? ' 可更新' : ''}`
              : `v${entry.installed.version}`
            actions.append(label)

            const remove = actionButton('卸载', () => {
              if (!window.confirm(`卸载 ${entry.name}？\n这会删除磁盘上的组件文件。`)) return
              void run('uninstall', entry)
            })
            remove.dataset.marketAction = 'uninstall'
            actions.append(remove)
          } else {
            const install = actionButton('安装', () => {
              void run('install', entry)
            })
            install.dataset.marketAction = 'install'
            actions.append(install)
          }

          card.append(main, actions)
          list.append(card)
        }
      }

      const run = async (operation: 'install' | 'uninstall', entry: MarketEntryView): Promise<void> => {
        if (busy) return
        busy = entry.id
        status.textContent = operation === 'install' ? `安装 ${entry.name}…` : `卸载 ${entry.name}…`
        refresh.disabled = true
        try {
          await invoke(operation, { id: entry.id })
          if (disposed) return
          status.textContent = operation === 'install'
            ? `${entry.name} 已安装，内核正在重新加载`
            : `${entry.name} 已卸载`
          await load(false)
        } catch (error) {
          if (disposed) return
          status.textContent = `${operation === 'install' ? '安装' : '卸载'}失败: `
            + (error instanceof Error ? error.message : String(error))
        } finally {
          busy = ''
          if (!disposed) refresh.disabled = false
        }
      }

      const runToggle = async (entry: MarketEntryView, enabled: boolean): Promise<void> => {
        if (busy) return
        busy = entry.id
        status.textContent = enabled ? `启用 ${entry.name}…` : `停用 ${entry.name}…`
        refresh.disabled = true
        try {
          await invoke('set-enabled', { id: entry.id, enabled })
          if (disposed) return
          status.textContent = enabled ? `${entry.name} 已启用` : `${entry.name} 已停用`
          await load(false)
        } catch (error) {
          if (disposed) return
          status.textContent = `操作失败: ${error instanceof Error ? error.message : String(error)}`
        } finally {
          busy = ''
          if (!disposed) refresh.disabled = false
        }
      }

      const load = async (notify = true): Promise<void> => {
        if (disposed) return
        if (notify) status.textContent = '正在读取市场清单…'
        try {
          entries = await invoke('catalog') as MarketEntryView[]
          if (disposed) return
          status.textContent = entries.length > 0 ? `共 ${entries.length} 个可用插件` : '市场清单为空'
          render()
        } catch (error) {
          if (disposed) return
          entries = []
          status.textContent = `读取市场失败: ${error instanceof Error ? error.message : String(error)}`
          render()
        }
      }

      refresh.addEventListener('click', () => {
        void load()
      })

      // 安装/卸载会重建内核，刷新一次即可反映最新状态。
      const offKernel = bridge.onKernelChange?.(() => {
        void load(false)
      })

      void load()

      return () => {
        disposed = true
        offKernel?.()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
