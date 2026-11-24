import type { UiPluginDefinition } from '@sigma-plus/ui'

const STYLE = `
.pm { display: flex; flex-direction: column; gap: 10px; }
.pm-path { font-size: 12px; color: var(--text-muted); word-break: break-all; }
.pm-status { margin: 0; color: var(--text); }
.pm-detail { margin: 0; font-size: 12px; color: var(--text-muted); }
.pm-actions { display: flex; gap: 8px; }
.pm-actions button {
  height: 28px;
  padding: 0 12px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text);
  font: inherit;
  cursor: pointer;
}
.pm-actions button:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.pm-actions button:disabled { opacity: .55; cursor: default; }
.pm-hint { margin: 0; font-size: 12px; color: var(--text-muted); }
`

interface ToolLikeResult {
  ok?: boolean
  content?: string
}

/**
 * 项目记忆设置页：由用户决定是否扫描当前文件夹。
 * 扫描动作走内核的 project_scan 工具；本页只做状态展示与触发，不自动扫描。
 */
const plugin: UiPluginDefinition = {
  id: 'ui-project-memory',
  name: '项目记忆',
  settingsPages: [{
    id: 'project-memory',
    title: '项目记忆',
    order: 30,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      let disposed = false

      const root = document.createElement('div')
      root.className = 'pm'
      const pathLine = document.createElement('p')
      pathLine.className = 'pm-path'
      const status = document.createElement('p')
      status.className = 'pm-status'
      const detail = document.createElement('p')
      detail.className = 'pm-detail'
      const actions = document.createElement('div')
      actions.className = 'pm-actions'
      const scan = document.createElement('button')
      scan.type = 'button'
      scan.textContent = '扫描文件夹'
      actions.append(scan)
      const hint = document.createElement('p')
      hint.className = 'pm-hint'
      hint.textContent = '扫描只读取目录结构（跳过 node_modules、.git 等），大文件夹请自行决定是否执行。'
      root.append(pathLine, status, detail, actions, hint)
      mount.append(root)

      const bridge = context.bridge
      if (!bridge?.readFile || !bridge.invokeTool) {
        status.textContent = '浏览器预览模式：未连接内核'
        scan.disabled = true
        return () => {
          disposed = true
          removeStyle()
          mount.replaceChildren()
        }
      }

      const basename = (value: string): string => {
        const parts = value.split(/[\\/]/u).filter(Boolean)
        return parts[parts.length - 1] ?? value
      }

      const load = async (): Promise<void> => {
        try {
          const workspace = await bridge.workspace?.get()
          if (workspace?.path) {
            pathLine.textContent = `当前文件夹：${workspace.path}`
            pathLine.title = workspace.path
          }
          const file = await bridge.readFile?.('.sigma2.0/memory/project_overview.md')
          if (disposed) return
          if (!file) {
            status.textContent = '还没有项目地图'
            detail.textContent = `扫描后会写入 .sigma2.0/memory/project_overview.md。`
            scan.textContent = '扫描文件夹'
            return
          }
          const lines = file.content.split('\n')
          const scanned = lines.find((line) => line.startsWith('> 最后扫描:'))?.replace(/^>\s*/u, '')
          const count = lines.find((line) => line.startsWith('> 文件/目录总数:'))?.replace(/^>\s*/u, '')
          status.textContent = `已建立项目地图${workspace?.path ? `（${basename(workspace.path)}）` : ''}`
          detail.textContent = [scanned, count].filter(Boolean).join(' · ')
          scan.textContent = '重新扫描'
        } catch {
          if (disposed) return
          status.textContent = '还没有项目地图'
          detail.textContent = '扫描后会写入 .sigma2.0/memory/project_overview.md。'
          scan.textContent = '扫描文件夹'
        }
      }

      const runScan = async (): Promise<void> => {
        scan.disabled = true
        status.textContent = '扫描中…'
        detail.textContent = '正在遍历目录，请稍候'
        try {
          const result = await bridge.invokeTool('project_scan', { force: true }) as ToolLikeResult | undefined
          if (result?.ok === false) throw new Error(result.content ?? '扫描失败')
          await load()
        } catch (error) {
          if (disposed) return
          status.textContent = `扫描失败: ${error instanceof Error ? error.message : String(error)}`
          detail.textContent = ''
        } finally {
          if (!disposed) scan.disabled = false
        }
      }

      scan.addEventListener('click', () => {
        void runScan()
      })

      const offWorkspace = context.events.on('workspace/changed', () => {
        void load()
      })

      void load()

      return () => {
        disposed = true
        offWorkspace()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
