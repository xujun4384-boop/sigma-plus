import type { UiPluginDefinition } from '@sigma-plus/ui'

/**
 * 输入区附件入口：按钮与菜单归本插件，文件类型、附件状态与发送格式归 ui-chat。
 * 因此不同输入区实现只要提供 addFiles 契约，本插件不需要跟着改。
 */

const STYLE = `
.at-chrome { display: none; }
.at-root { position: relative; display: flex; flex: none; }
.at-button {
  width: 28px; height: 28px; padding: 0; border: 1px solid var(--border);
  border-radius: 8px; background: var(--surface-muted); color: var(--text-muted);
  display: inline-flex; align-items: center; justify-content: center; cursor: pointer;
  transition: color .15s ease, border-color .15s ease, background .15s ease;
}
.at-button:hover, .at-button[aria-expanded="true"] { color: var(--text); border-color: var(--brand); }
.at-button:disabled { opacity: .5; cursor: wait; }
.at-menu {
  position: absolute; z-index: 50; bottom: 36px; left: 0; width: 190px;
  padding: 6px; border: 1px solid var(--border); border-radius: 12px;
  background: var(--surface); box-shadow: 0 12px 36px rgb(0 0 0 / .24);
}
.at-menu[hidden] { display: none; }
.at-option {
  width: 100%; display: flex; align-items: center; gap: 10px; padding: 9px 10px;
  border: 0; border-radius: 8px; background: transparent; color: var(--text);
  font: inherit; text-align: left; cursor: pointer;
}
.at-option:hover { background: var(--surface-muted); }
.at-option svg { flex: none; color: var(--text-muted); }
.at-option-copy { display: flex; flex-direction: column; gap: 2px; }
.at-option-copy small { color: var(--text-muted); font-size: 11px; }
`

const PLUS_ICON = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>'
const FILE_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/></svg>'
const IMAGE_ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg>'

interface ComposerHandle {
  container?: HTMLElement
  addFiles?: (files: Array<File | string>) => void
  focus?: () => void
}

const plugin: UiPluginDefinition = {
  id: 'ui-attachment',
  name: '附件上传',
  contributions: [{
    id: 'attachment.chrome',
    slot: 'topbar',
    order: 210,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      mount.classList.add('at-chrome')
      mount.replaceChildren()

      const root = document.createElement('div')
      root.className = 'at-root'
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'at-button'
      button.innerHTML = PLUS_ICON
      button.title = '添加附件'
      button.setAttribute('aria-label', '添加附件')
      button.setAttribute('aria-haspopup', 'menu')
      button.setAttribute('aria-expanded', 'false')

      const menu = document.createElement('div')
      menu.className = 'at-menu'
      menu.hidden = true
      menu.setAttribute('role', 'menu')
      const input = document.createElement('input')
      input.type = 'file'
      input.hidden = true
      let composer: ComposerHandle | undefined
      let busy = false

      const close = (): void => {
        menu.hidden = true
        button.setAttribute('aria-expanded', 'false')
      }

      const add = (files: Array<File | string>): void => {
        if (files.length === 0) return
        composer?.addFiles?.(files)
        composer?.focus?.()
      }

      const selectLocalFiles = async (): Promise<void> => {
        if (busy) return
        if (!context.bridge?.selectFiles) {
          button.title = '当前宿主不支持本地文件选择器，请拖入文件'
          return
        }
        busy = true
        button.disabled = true
        try {
          add(await context.bridge.selectFiles())
        } catch (error) {
          button.title = error instanceof Error ? error.message : '选择文件失败'
        } finally {
          busy = false
          button.disabled = false
        }
      }

      const option = (
        label: string,
        description: string,
        icon: string,
        action: () => void,
      ): HTMLButtonElement => {
        const item = document.createElement('button')
        item.type = 'button'
        item.className = 'at-option'
        item.setAttribute('role', 'menuitem')
        const body = document.createElement('span')
        body.className = 'at-option-copy'
        const title = document.createElement('span')
        title.textContent = label
        const hint = document.createElement('small')
        hint.textContent = description
        body.append(title, hint)
        item.innerHTML = icon
        item.append(body)
        item.addEventListener('click', () => {
          close()
          action()
        })
        return item
      }

      menu.append(
        option('上传文件', '文档、表格、PDF、压缩包等', FILE_ICON, () => {
          void selectLocalFiles()
        }),
        option('添加图片', '图片会随消息一起发给模型', IMAGE_ICON, () => {
          input.accept = 'image/png,image/jpeg,image/webp,image/gif'
          input.multiple = true
          input.click()
        }),
      )
      root.append(button, menu, input)

      button.addEventListener('click', () => {
        menu.hidden = !menu.hidden
        button.setAttribute('aria-expanded', String(!menu.hidden))
      })
      input.addEventListener('change', () => {
        add(Array.from(input.files ?? []))
        input.value = ''
      })

      const onOutside = (event: MouseEvent): void => {
        if (!root.contains(event.target as Node)) close()
      }
      const onEscape = (event: KeyboardEvent): void => {
        if (event.key !== 'Escape') return
        close()
        button.focus()
      }
      document.addEventListener('mousedown', onOutside)
      document.addEventListener('keydown', onEscape)

      const attach = (handle: ComposerHandle): void => {
        composer = handle
        if (handle.container) handle.container.prepend(root)
      }
      const offReady = context.events.on<ComposerHandle>('chat/composer/ready', (payload) => {
        if (payload?.container) attach(payload)
      })
      const offClosed = context.events.on('chat/composer/closed', () => {
        close()
        composer = undefined
        root.remove()
      })
      // 插件可能后于输入区加载：主动探测，而不是要求加载顺序固定。
      context.events.emit('chat/composer/probe', {})

      return () => {
        offReady()
        offClosed()
        document.removeEventListener('mousedown', onOutside)
        document.removeEventListener('keydown', onEscape)
        close()
        root.remove()
        removeStyle()
        mount.classList.remove('at-chrome')
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
