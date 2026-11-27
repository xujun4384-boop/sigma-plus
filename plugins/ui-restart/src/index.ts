import type { UiPluginDefinition } from '@sigma-plus/ui'

/**
 * 设置页「应用」：人工重启入口。重启动作本身由内核插件 `app-restart` 完成，
 * 这里只做二次确认与调用，不持有任何平台相关逻辑。
 */

const STYLE = `
.ar { display:flex; flex-direction:column; gap:12px; font-size:13px; }
.ar-desc { margin:0; color:var(--text-muted); line-height:1.7; }
.ar-list { margin:0; padding-left:18px; color:var(--text-muted); line-height:1.8; }
.ar-actions { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
.ar-btn {
  border:1px solid var(--border); border-radius:8px; background:var(--surface);
  color:var(--text); font:inherit; padding:6px 16px; cursor:pointer;
}
.ar-btn:hover:not(:disabled) { border-color:var(--brand); color:var(--brand-text); }
.ar-btn.danger { background:#e8463a; border-color:#e8463a; color:#fff; }
.ar-btn:disabled { opacity:.55; cursor:default; }
.ar-note { color:var(--text-muted); }
.ar-note.error { color:#ef5350; }
`

const plugin: UiPluginDefinition = {
  id: 'ui-restart',
  name: '应用重启',
  settingsPages: [{
    id: 'app-restart',
    title: '应用',
    order: 90,
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)

      const root = document.createElement('div')
      root.className = 'ar'

      const desc = document.createElement('p')
      desc.className = 'ar-desc'
      desc.textContent = '重启会让新安装的插件、修改后的配置与界面改动生效。'
        + '会话、待办与定时任务都不会丢失；桌面窗口会自动重开，手机端会自动重连。'

      const points = document.createElement('ul')
      points.className = 'ar-list'
      for (const text of [
        '正在运行的一轮任务会被中断',
        '模型也可以在对话里直接调用 app_restart（含手机端）',
        '只有桌面端支持重启，Web 预览与纯内核宿主会返回可操作错误',
      ]) {
        const item = document.createElement('li')
        item.textContent = text
        points.append(item)
      }

      const actions = document.createElement('div')
      actions.className = 'ar-actions'
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ar-btn'
      button.textContent = '重启应用'
      const note = document.createElement('span')
      note.className = 'ar-note'
      actions.append(button, note)

      let confirming = false
      let confirmTimer: number | undefined

      const resetConfirm = (): void => {
        confirming = false
        if (confirmTimer !== undefined) window.clearTimeout(confirmTimer)
        confirmTimer = undefined
        button.classList.remove('danger')
        button.textContent = '重启应用'
      }

      button.addEventListener('click', () => {
        // 重启会中断任务，要求二次确认；5 秒不点就恢复原样，避免误触后一直挂着。
        if (!confirming) {
          confirming = true
          button.classList.add('danger')
          button.textContent = '确认重启'
          note.classList.remove('error')
          note.textContent = '再点一次确认，5 秒后自动取消'
          confirmTimer = window.setTimeout(resetConfirm, 5000)
          return
        }
        resetConfirm()
        button.disabled = true
        note.classList.remove('error')
        note.textContent = '正在重启…'
        void (async () => {
          try {
            if (!context.bridge?.invokePlugin) throw new Error('当前宿主不支持插件调用')
            await context.bridge.invokePlugin('app-restart', 'restart', { reason: '设置页手动重启' })
          } catch (error) {
            button.disabled = false
            note.classList.add('error')
            note.textContent = error instanceof Error ? error.message : String(error)
          }
        })()
      })

      root.append(desc, points, actions)
      mount.append(root)

      return () => {
        if (confirmTimer !== undefined) window.clearTimeout(confirmTimer)
        removeStyle()
        root.remove()
      }
    },
  }],
}

export default plugin
