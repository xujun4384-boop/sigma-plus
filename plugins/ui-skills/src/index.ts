import type { UiPluginDefinition } from '@sigma-plus/ui'

const PLUGIN = 'skill-filesystem'

/** skill-filesystem 的 list 操作返回形态：名称 + 来源 + 当前是否启用。 */
interface SkillEntry {
  name: string
  description: string
  whenToUse?: string
  path?: string
  baseDir?: string
  source?: string
  enabled: boolean
  /** 市场安装的技能由安装记录管理，删除走市场。 */
  managed?: boolean
}

const STYLE = `
.skills { display: flex; flex-direction: column; gap: 10px; }
.skills-status { margin: 0; font-size: 12px; color: var(--text-muted); }
.skills-head { display: flex; align-items: center; gap: 8px; }
.skills-head h3 { margin: 0; font-size: 12px; color: var(--text-muted); font-weight: 600; }
.skills-refresh {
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
.skills-refresh:hover { color: var(--brand-text); border-color: var(--brand); }
.skills-rows { display: flex; flex-direction: column; gap: 6px; }
.skill-row {
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-muted);
  padding: 8px 10px;
}
.skill-row[data-enabled="false"] { opacity: 0.72; }
.skill-row-head { display: flex; align-items: center; gap: 6px; }
.skill-name { font-weight: 600; color: var(--text); }
.skill-tag {
  margin-left: auto;
  font-size: 11px;
  color: var(--text-muted);
  border: 1px solid var(--border);
  border-radius: 999px;
  padding: 0 6px;
}
.skill-row[data-enabled="false"] .skill-tag { color: #e8463a; border-color: #e8463a; }
.skill-desc { margin: 3px 0 0; font-size: 12px; color: var(--text-muted); word-break: break-word; }
.skill-path { margin: 3px 0 0; font-size: 11px; color: var(--text-muted); word-break: break-all; }
.skill-actions { display: flex; gap: 6px; margin-top: 6px; }
.skill-actions button {
  height: 26px;
  padding: 0 10px;
  border-radius: 6px;
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.skill-actions button:hover:not(:disabled) { border-color: var(--brand); color: var(--brand-text); }
.skill-actions button:disabled { opacity: 0.55; cursor: default; }
.skills-hint { margin: 0; font-size: 12px; color: var(--text-muted); }
`

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 技能设置页：只做「看见与启停」。
 * 技能仍是磁盘上的 SKILL.md；安装/删除走市场，这里不复制文件。
 */
const plugin: UiPluginDefinition = {
  id: 'ui-skills',
  name: '技能',
  settingsPages: [{
    id: 'skills',
    title: '技能',
    order: 25,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      const bridge = context.bridge
      let disposed = false
      let currentCwd = ''

      const root = document.createElement('div')
      root.className = 'skills'
      const status = document.createElement('p')
      status.className = 'skills-status'

      const head = document.createElement('div')
      head.className = 'skills-head'
      const title = document.createElement('h3')
      title.textContent = '已发现的技能'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.className = 'skills-refresh'
      refresh.textContent = '刷新'
      head.append(title, refresh)

      const rows = document.createElement('div')
      rows.className = 'skills-rows'

      const hint = document.createElement('p')
      hint.className = 'skills-hint'
      hint.textContent = '技能开关只控制说明文本：停用后模型看不到，skill 工具也会拒绝加载；'
        + '技能依赖的 MCP 工具请到 MCP 页单独启停。市场安装的技能请在市场卸载；'
        + '项目或外部目录里的技能可以直接移除（会删除磁盘文件）。'

      root.append(status, head, rows, hint)
      mount.append(root)

      const renderEmpty = (text: string): void => {
        const empty = document.createElement('p')
        empty.className = 'skill-desc'
        empty.textContent = text
        rows.append(empty)
      }

      const setEnabled = async (entry: SkillEntry, enabled: boolean, button: HTMLButtonElement): Promise<void> => {
        if (!bridge) return
        button.disabled = true
        try {
          await bridge.invokePlugin(PLUGIN, 'set-enabled', { name: entry.name, enabled })
          if (disposed) return
          status.textContent = `${enabled ? '已启用' : '已停用'}：${entry.name}`
          await load()
        } catch (error) {
          button.disabled = false
          if (!disposed) status.textContent = `更新失败: ${messageOf(error)}`
        }
      }

      const removeSkill = async (entry: SkillEntry, button: HTMLButtonElement): Promise<void> => {
        if (!bridge) return
        const location = entry.baseDir ?? entry.path ?? ''
        if (!window.confirm(`删除技能 ${entry.name}？\n${location}\n这会删除磁盘文件。`)) return
        button.disabled = true
        try {
          await bridge.invokePlugin(PLUGIN, 'remove', currentCwd
            ? { name: entry.name, cwd: currentCwd }
            : { name: entry.name })
          if (disposed) return
          status.textContent = `已删除：${entry.name}`
          await load()
        } catch (error) {
          button.disabled = false
          if (!disposed) status.textContent = `删除失败: ${messageOf(error)}`
        }
      }

      const render = (entries: SkillEntry[]): void => {
        rows.replaceChildren()
        if (entries.length === 0) {
          renderEmpty('还没有发现技能：可以从市场安装，或把 SKILL.md 放进技能目录。')
          return
        }
        for (const entry of entries) {
          const enabled = entry.enabled !== false
          const row = document.createElement('div')
          row.className = 'skill-row'
          row.dataset.skill = entry.name
          row.dataset.enabled = String(enabled)

          const rowHead = document.createElement('div')
          rowHead.className = 'skill-row-head'
          const name = document.createElement('span')
          name.className = 'skill-name'
          name.textContent = entry.name
          const tag = document.createElement('span')
          tag.className = 'skill-tag'
          tag.textContent = enabled ? '已启用' : '已停用'
          rowHead.append(name, tag)

          const description = document.createElement('p')
          description.className = 'skill-desc'
          description.textContent = entry.description
          row.append(rowHead, description)

          const location = entry.baseDir ?? entry.path
          if (location) {
            const path = document.createElement('p')
            path.className = 'skill-path'
            path.textContent = entry.managed ? `${location}（市场安装）` : location
            path.title = entry.path ?? location
            row.append(path)
          }

          const actions = document.createElement('div')
          actions.className = 'skill-actions'
          const toggle = document.createElement('button')
          toggle.type = 'button'
          toggle.textContent = enabled ? '停用' : '启用'
          toggle.dataset.action = enabled ? 'disable' : 'enable'
          toggle.addEventListener('click', () => {
            void setEnabled(entry, !enabled, toggle)
          })
          actions.append(toggle)
          if (!entry.managed) {
            const remove = document.createElement('button')
            remove.type = 'button'
            remove.textContent = '移除'
            remove.dataset.action = 'remove'
            remove.addEventListener('click', () => {
              void removeSkill(entry, remove)
            })
            actions.append(remove)
          }
          row.append(actions)

          rows.append(row)
        }
      }

      const load = async (): Promise<void> => {
        if (!bridge) {
          status.textContent = '浏览器预览模式：未连接内核'
          return
        }
        try {
          let cwd = ''
          try {
            cwd = (await bridge.workspace?.get())?.path ?? ''
          } catch {
            cwd = ''
          }
          currentCwd = cwd
          const entries = await bridge.invokePlugin(PLUGIN, 'list', cwd ? { cwd } : {}) as SkillEntry[]
          if (disposed) return
          render(entries)
          const enabled = entries.filter((entry) => entry.enabled !== false).length
          status.textContent = entries.length === 0
            ? '没有发现技能'
            : `共 ${entries.length} 个技能，已启用 ${enabled} 个`
        } catch (error) {
          if (!disposed) status.textContent = `读取失败: ${messageOf(error)}`
        }
      }

      refresh.addEventListener('click', () => {
        void load()
      })
      const offKernel = bridge?.onKernelChange?.(() => {
        void load()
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
