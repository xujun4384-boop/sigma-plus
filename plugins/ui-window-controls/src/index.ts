import type { UiPluginDefinition } from '@sigma-plus/ui'

const STYLE = `
.wc { display: flex; align-items: center; gap: 2px; }
.wc-button {
  width: 34px;
  height: 26px;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
  padding: 0;
}
.wc-button:hover { background: rgba(127, 127, 127, 0.18); color: var(--text); }
.wc-button[data-window-control="close"]:hover { background: #e81123; color: #ffffff; }
.wc-button svg { display: block; }
`

const ICONS = {
  minimize: '<path d="M3 8h10" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
  maximize: '<rect x="3.5" y="3.5" width="9" height="9" rx="1" stroke="currentColor" stroke-width="1.2"/>',
  restore: '<rect x="3.5" y="5.5" width="7" height="7" rx="1" stroke="currentColor" stroke-width="1.2"/>'
    + '<path d="M6 5.5V4.2c0-.4.3-.7.7-.7h5.1c.4 0 .7.3.7.7v5.1c0 .4-.3.7-.7.7H10.5" stroke="currentColor" stroke-width="1.2"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/>',
} as const

function icon(name: keyof typeof ICONS): string {
  return `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">${ICONS[name]}</svg>`
}

const plugin: UiPluginDefinition = {
  id: 'ui-window-controls',
  name: '窗口控制',
  contributions: [{
    id: 'window-controls.topbar',
    slot: 'topbar.right',
    order: 10,
    chrome: 'none',
    render(mount, context) {
      const control = context.bridge?.windowControl
      // 浏览器预览没有窗口，直接不渲染。
      if (!control) return

      const removeStyle = context.addStyle(STYLE)
      const root = document.createElement('div')
      root.className = 'wc'

      const make = (name: 'minimize' | 'maximize' | 'close', label: string): HTMLButtonElement => {
        const button = document.createElement('button')
        button.type = 'button'
        button.className = 'wc-button'
        button.dataset.windowControl = name
        button.title = label
        button.setAttribute('aria-label', label)
        button.innerHTML = icon(name === 'maximize' ? 'maximize' : name)
        root.append(button)
        return button
      }

      const minimize = make('minimize', '最小化')
      const maximize = make('maximize', '最大化')
      const close = make('close', '关闭')

      let maximized = false
      const applyState = (value: boolean): void => {
        maximized = value
        maximize.innerHTML = icon(value ? 'restore' : 'maximize')
        maximize.title = value ? '还原' : '最大化'
        maximize.setAttribute('aria-label', maximize.title)
      }

      minimize.addEventListener('click', () => {
        void control.minimize()
      })
      maximize.addEventListener('click', () => {
        void control.toggleMaximize().then(applyState)
      })
      close.addEventListener('click', () => {
        void control.close()
      })

      const off = control.onMaximizeChange(applyState)
      void control.isMaximized().then(applyState)

      mount.append(root)

      return () => {
        off()
        removeStyle()
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
