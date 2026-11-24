import type {
  UiPluginAction,
  UiPluginDefinition,
  UiPluginDescriptor,
  UiPluginPanel,
} from '@sigma-plus/ui'

interface PanelEntry {
  plugin: UiPluginDescriptor
  panel: UiPluginPanel
}

const STYLE = `
.pp { display: flex; flex-direction: column; flex: 1; min-height: 0; gap: 8px; font-size: 12px; color: var(--text); }
.pp-head { display: flex; align-items: center; gap: 6px; }
.pp-select {
  flex: 1; min-width: 0;
  height: 26px; padding: 0 6px;
  background: var(--surface); color: var(--text);
  border: 1px solid var(--border); border-radius: 6px; font: inherit;
}
.pp-refresh {
  flex: none; height: 26px; padding: 0 8px;
  background: var(--surface); color: var(--text);
  border: 1px solid var(--border); border-radius: 6px;
  font: inherit; cursor: pointer;
}
.pp-refresh:hover { background: var(--surface-muted); }
.pp-status { flex: none; color: var(--text-muted); font-size: 11px; }
.pp-body { flex: 1; min-height: 0; overflow: auto; }
.pp-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.pp-action {
  height: 24px; padding: 0 10px;
  background: var(--surface); color: var(--text);
  border: 1px solid var(--border); border-radius: 12px;
  font: inherit; cursor: pointer;
}
.pp-action:hover { background: var(--surface-muted); }
.pp-table { width: 100%; border-collapse: collapse; }
.pp-table th, .pp-table td {
  padding: 4px 6px; text-align: left; vertical-align: top;
  border-bottom: 1px solid var(--border); font-weight: inherit;
}
.pp-table th { color: var(--text-muted); font-weight: 500; }
.pp-kv { display: grid; grid-template-columns: minmax(64px, 32%) 1fr; gap: 4px 8px; }
.pp-kv-key { color: var(--text-muted); }
.pp-kv-value { word-break: break-word; }
.pp-row { padding: 4px 0; border-bottom: 1px solid var(--border); word-break: break-word; }
.pp-pre { margin: 0; white-space: pre-wrap; word-break: break-word; font-size: 11px; font-family: ui-monospace, monospace; }
.pp-empty { color: var(--text-muted); padding: 8px 0; }
`

const isObject = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
)

/** 字段支持点号路径：`meta.status`；不存在时返回 undefined。 */
function pick(value: unknown, key: string): unknown {
  let current: unknown = value
  for (const part of key.split('.')) {
    if (!isObject(current)) return undefined
    current = current[part]
  }
  return current
}

function textOf(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function isEmpty(data: unknown): boolean {
  if (data === null || data === undefined) return true
  if (Array.isArray(data)) return data.length === 0
  if (isObject(data)) return Object.keys(data).length === 0
  return false
}

/** 占位符只替换宿主已知的上下文值，未知的保持原样，避免静默改坏参数。 */
function interpolate(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([a-zA-Z0-9_]+)\}/gu, (match, name: string) => vars[name] ?? match)
  }
  if (Array.isArray(value)) return value.map((item) => interpolate(item, vars))
  if (isObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, interpolate(item, vars)]))
  }
  return value
}

const plugin: UiPluginDefinition = {
  id: 'ui-plugin-panels',
  name: '插件面板',
  contributions: [{
    // 宿主当前只给文件栏提供了多面板标签容器；其它槽位的声明先统一收在这里。
    id: 'plugin-panels.files',
    slot: 'files',
    order: 70,
    title: '插件',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge

      const root = document.createElement('div')
      root.className = 'pp'
      const head = document.createElement('div')
      head.className = 'pp-head'
      const select = document.createElement('select')
      select.className = 'pp-select'
      select.title = '插件界面'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.className = 'pp-refresh'
      refresh.textContent = '刷新'
      const status = document.createElement('span')
      status.className = 'pp-status'
      head.append(select, refresh, status)
      const body = document.createElement('div')
      body.className = 'pp-body'
      const actions = document.createElement('div')
      actions.className = 'pp-actions'
      root.append(head, body, actions)
      mount.append(root)

      let entries: PanelEntry[] = []
      let current: PanelEntry | null = null
      let sessionId: string | null = null
      let disposed = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let seq = 0

      const keyOf = (entry: PanelEntry): string => `${entry.plugin.id}/${entry.panel.id}`

      const empty = (text: string): void => {
        const node = document.createElement('div')
        node.className = 'pp-empty'
        node.textContent = text
        body.replaceChildren(node)
      }

      const paramsOf = (params: Record<string, unknown> | undefined): Record<string, unknown> => (
        interpolate(params ?? {}, { sessionId: sessionId ?? '' }) as Record<string, unknown>
      )

      const cell = (value: unknown): HTMLTableCellElement => {
        const node = document.createElement('td')
        node.textContent = textOf(value)
        return node
      }

      const columnsOf = (panel: UiPluginPanel, items: unknown[]): string[] => {
        if (panel.fields && panel.fields.length > 0) return panel.fields
        const first = items.find((item) => isObject(item))
        return isObject(first) ? Object.keys(first) : []
      }

      const renderView = (panel: UiPluginPanel, data: unknown): void => {
        const view = panel.view ?? 'json'
        if (isEmpty(data)) {
          empty(panel.emptyText ?? '暂无数据')
          return
        }

        if (view === 'json') {
          const pre = document.createElement('pre')
          pre.className = 'pp-pre'
          pre.textContent = JSON.stringify(data, null, 2)
          body.replaceChildren(pre)
          return
        }

        if (view === 'table' && Array.isArray(data)) {
          const fields = columnsOf(panel, data)
          if (fields.length === 0) {
            renderView({ ...panel, view: 'list' }, data)
            return
          }
          const table = document.createElement('table')
          table.className = 'pp-table'
          const thead = document.createElement('thead')
          const headRow = document.createElement('tr')
          for (const field of fields) {
            const th = document.createElement('th')
            th.textContent = field
            headRow.append(th)
          }
          thead.append(headRow)
          const tbody = document.createElement('tbody')
          for (const item of data) {
            const row = document.createElement('tr')
            for (const field of fields) row.append(cell(pick(item, field)))
            tbody.append(row)
          }
          table.append(thead, tbody)
          body.replaceChildren(table)
          return
        }

        if (view === 'list' && Array.isArray(data)) {
          const fields = panel.fields ?? []
          const list = document.createElement('div')
          for (const item of data) {
            const row = document.createElement('div')
            row.className = 'pp-row'
            row.textContent = fields.length > 0
              ? fields.map((field) => textOf(pick(item, field))).filter(Boolean).join(' · ')
              : textOf(item)
            list.append(row)
          }
          body.replaceChildren(list)
          return
        }

        if (view === 'log' && Array.isArray(data)) {
          const pre = document.createElement('pre')
          pre.className = 'pp-pre'
          pre.textContent = data.map((item) => textOf(item)).join('\n')
          body.replaceChildren(pre)
          return
        }

        // keyvalue，以及对象形态的其它视图。
        if (isObject(data)) {
          const keys = panel.fields && panel.fields.length > 0 ? panel.fields : Object.keys(data)
          const grid = document.createElement('div')
          grid.className = 'pp-kv'
          for (const key of keys) {
            const label = document.createElement('div')
            label.className = 'pp-kv-key'
            label.textContent = key
            const value = document.createElement('div')
            value.className = 'pp-kv-value'
            value.textContent = textOf(pick(data, key))
            grid.append(label, value)
          }
          body.replaceChildren(grid)
          return
        }

        const pre = document.createElement('pre')
        pre.className = 'pp-pre'
        pre.textContent = textOf(data)
        body.replaceChildren(pre)
      }

      const schedule = (entry: PanelEntry): void => {
        if (timer !== undefined) clearTimeout(timer)
        timer = undefined
        const pollMs = entry.panel.source.pollMs ?? 0
        if (disposed || pollMs <= 0) return
        timer = setTimeout(() => {
          if (!disposed && current === entry) void load(entry)
        }, Math.max(500, pollMs))
      }

      const load = async (entry: PanelEntry): Promise<void> => {
        if (!bridge) {
          empty('未连接宿主，无法读取插件数据')
          return
        }
        const token = ++seq
        status.textContent = '加载中…'
        try {
          const data = await bridge.invokePlugin(
            entry.plugin.id,
            entry.panel.source.operation,
            paramsOf(entry.panel.source.params),
          )
          if (disposed || token !== seq || current !== entry) return
          status.textContent = ''
          renderView(entry.panel, data)
        } catch (error) {
          if (disposed || token !== seq) return
          status.textContent = ''
          empty(`读取失败：${error instanceof Error ? error.message : String(error)}`)
        }
        if (!disposed && token === seq) schedule(entry)
      }

      const runAction = async (entry: PanelEntry, action: UiPluginAction): Promise<void> => {
        if (!bridge) return
        if (action.confirm && !window.confirm(`${action.label}？`)) return
        status.textContent = '执行中…'
        try {
          await bridge.invokePlugin(entry.plugin.id, action.operation, paramsOf(action.params))
          if (disposed) return
          status.textContent = '已执行'
          void load(entry)
        } catch (error) {
          if (disposed) return
          status.textContent = ''
          empty(`执行失败：${error instanceof Error ? error.message : String(error)}`)
        }
      }

      const renderActions = (entry: PanelEntry | null): void => {
        actions.replaceChildren()
        for (const action of entry?.plugin.ui?.actions ?? []) {
          const button = document.createElement('button')
          button.type = 'button'
          button.className = 'pp-action'
          button.textContent = action.label
          button.title = action.operation
          button.addEventListener('click', () => {
            if (entry) void runAction(entry, action)
          })
          actions.append(button)
        }
      }

      const selectEntry = (entry: PanelEntry): void => {
        current = entry
        renderActions(entry)
        void load(entry)
      }

      const rebuild = async (): Promise<void> => {
        let list: UiPluginDescriptor[] = []
        try {
          list = await context.plugins.list()
        } catch {
          list = []
        }
        if (disposed) return

        entries = list
          .filter((item) => item.enabled !== false && (item.ui?.panels.length ?? 0) > 0)
          .flatMap((item) => (item.ui?.panels ?? []).map((panel) => ({ plugin: item, panel })))

        const previous = current === null ? '' : keyOf(current)
        select.replaceChildren()
        if (entries.length === 0) {
          current = null
          select.disabled = true
          renderActions(null)
          empty('已安装的插件都没有声明界面。插件在 plugin.json 里写 ui（面板与操作）后会自动出现在这里。')
          return
        }

        select.disabled = false
        for (const entry of entries) {
          const option = document.createElement('option')
          option.value = keyOf(entry)
          const title = entry.plugin.ui?.title ?? entry.plugin.name ?? entry.plugin.id
          option.textContent = `${title} · ${entry.panel.title}`
          select.append(option)
        }

        const next = entries.find((entry) => keyOf(entry) === previous) ?? entries[0]
        if (!next) return
        select.value = keyOf(next)
        selectEntry(next)
      }

      select.addEventListener('change', () => {
        const entry = entries.find((item) => keyOf(item) === select.value)
        if (entry) selectEntry(entry)
      })
      refresh.addEventListener('click', () => {
        if (current) void load(current)
      })

      const offOpened = context.events.on('session/opened', (payload) => {
        const id = (payload as { id?: unknown } | undefined)?.id
        if (typeof id !== 'string' || id === sessionId) return
        sessionId = id
        if (current) void load(current)
      })
      const offOpen = context.events.on('session/open', (payload) => {
        const id = (payload as { id?: unknown } | undefined)?.id
        if (typeof id !== 'string' || id === sessionId) return
        sessionId = id
        if (current) void load(current)
      })
      // 切换工作区会开始新会话，面板参数里的 `${sessionId}` 随之失效。
      const offWorkspace = context.events.on('workspace/changed', () => {
        sessionId = null
        if (current) void load(current)
      })
      const offPlugins = context.plugins.onChange(() => {
        void rebuild()
      })
      // 市场安装/卸载或内核启停插件后，清单与操作都会变，重新拉一遍。
      const offKernel = bridge?.onKernelChange?.(() => {
        void rebuild()
      })

      void rebuild()

      return () => {
        disposed = true
        if (timer !== undefined) clearTimeout(timer)
        offOpened()
        offOpen()
        offWorkspace()
        offPlugins()
        offKernel?.()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
