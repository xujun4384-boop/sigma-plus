import type { UiPluginDefinition } from '@sigma-plus/ui'

const STYLE = `
.tools-page { display: flex; flex-direction: column; gap: 10px; }
.tools-status { font-size: 12px; color: var(--text-muted); }
.tools-list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 6px; }
.tools-item {
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-muted);
}
.tools-name { font-weight: 600; color: var(--text); }
.tools-desc { margin-top: 2px; font-size: 12px; color: var(--text-muted); word-break: break-word; }
`

/**
 * 内核工具页：通过宿主桥读取内核已注册的工具。
 * 它同时是「插件贡献设置页」这条契约的示例（不在主界面占位）。
 */
const plugin: UiPluginDefinition = {
  id: 'ui-tools',
  name: '内核工具',
  settingsPages: [{
    id: 'tools',
    title: '内核工具',
    order: 10,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      let disposed = false

      const root = document.createElement('div')
      root.className = 'tools-page'
      const status = document.createElement('p')
      status.className = 'tools-status'
      const list = document.createElement('ul')
      list.className = 'tools-list'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.className = 'ui-button'
      refresh.textContent = '刷新工具'
      root.append(status, list, refresh)
      mount.append(root)

      const load = async (): Promise<void> => {
        const bridge = context.bridge
        if (!bridge) {
          status.textContent = '浏览器预览模式：未连接内核'
          list.replaceChildren()
          return
        }
        status.textContent = '读取中…'
        try {
          const tools = await bridge.listTools()
          if (disposed) return
          list.replaceChildren()
          for (const tool of tools) {
            const item = document.createElement('li')
            item.className = 'tools-item'
            const name = document.createElement('div')
            name.className = 'tools-name'
            name.textContent = tool.name
            const desc = document.createElement('div')
            desc.className = 'tools-desc'
            desc.textContent = tool.description
            item.append(name, desc)
            list.append(item)
          }
          status.textContent = `${tools.length} 个内核工具`
        } catch (error) {
          if (disposed) return
          status.textContent = `读取失败: ${error instanceof Error ? error.message : String(error)}`
        }
      }

      refresh.addEventListener('click', () => {
        void load()
      })
      void load()

      return () => {
        disposed = true
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
