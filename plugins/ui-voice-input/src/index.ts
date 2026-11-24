import type { UiPluginDefinition } from '@sigma-plus/ui'

/**
 * 语音输入按钮：挂在聊天输入区的扩展位里，调用 `voice-input` 的稳定 RPC。
 *
 * 平台相关的识别后端（本地模型、云端、系统识别……）各自是独立插件；
 * 这个界面插件不区分平台，换后端不需要改它。
 *
 * 录音期间按 `poll` 轮询实时快照，把已确认文本和临时结果直接写进输入框；
 * 后端首次下载模型时显示准备进度。
 */

const STYLE = `
.vi-chrome { display: none; }
.vi-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface-muted);
  color: var(--text-muted);
  cursor: pointer;
  transition: color .15s ease, border-color .15s ease, background .15s ease;
}
.vi-btn:hover { color: var(--text); border-color: var(--brand); }
.vi-btn.is-active {
  color: #e8463a;
  border-color: #e8463a;
  background: color-mix(in srgb, #e8463a 12%, transparent);
  animation: vi-pulse 1.1s ease-in-out infinite;
}
.vi-btn.is-preparing {
  color: var(--brand);
  border-color: var(--brand);
  background: color-mix(in srgb, var(--brand) 12%, transparent);
  animation: vi-pulse 1.6s ease-in-out infinite;
}
.vi-btn.is-error { color: #e8463a; border-color: #e8463a; }
@keyframes vi-pulse { 0%, 100% { opacity: .55 } 50% { opacity: 1 } }
`

const MIC_ICON = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
  + ' stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'
  + '<rect x="9" y="3" width="6" height="11" rx="3"/>'
  + '<path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/></svg>'
const STOP_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'
  + '<rect x="6" y="6" width="12" height="12" rx="2"/></svg>'

type Phase = 'idle' | 'preparing' | 'recording' | 'stopping'

interface ComposerHandle {
  container?: HTMLElement
  getText?: () => string
  setText?: (text: string) => void
  setPlaceholder?: (text: string | null) => void
  focus?: () => void
}

interface PollResult {
  recording?: unknown
  preparing?: unknown
  progress?: unknown
  preview?: unknown
  error?: unknown
}

interface StopResult {
  text?: unknown
}

function readText(result: unknown): string {
  if (typeof result !== 'object' || result === null) return ''
  const text = (result as StopResult).text
  return typeof text === 'string' ? text : ''
}

function joinText(base: string, text: string): string {
  const head = base.replace(/\s+$/u, '')
  if (!text) return head
  return head ? `${head} ${text}` : text
}

const plugin: UiPluginDefinition = {
  id: 'ui-voice-input',
  name: '语音输入按钮',
  contributions: [{
    // 没有独立面板：只订阅输入区事件，把按钮挂进聊天输入栏。
    id: 'voice-input.chrome',
    slot: 'topbar',
    order: 220,
    chrome: 'none',
    render(mount, context) {
      const removeStyle = context.addStyle(STYLE)
      mount.classList.add('vi-chrome')
      mount.replaceChildren()

      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'vi-btn'
      button.title = '语音输入'
      button.innerHTML = MIC_ICON

      let composer: ComposerHandle | undefined
      let phase: Phase = 'idle'
      let baseText = ''
      let previewText = ''
      let pollTimer: number | undefined
      let polling = false
      let attempt = 0

      const paint = (): void => {
        button.classList.toggle('is-active', phase === 'recording')
        button.classList.toggle('is-preparing', phase === 'preparing')
        button.innerHTML = phase === 'recording' || phase === 'stopping' ? STOP_ICON : MIC_ICON
        if (phase === 'idle') button.title = '语音输入'
        else if (phase === 'preparing') button.title = '正在准备语音模型…'
        else if (phase === 'recording') button.title = '停止并保留识别结果'
        else button.title = '正在结束录音…'
      }

      const showError = (message: string): void => {
        button.title = message
        button.classList.add('is-error')
        window.setTimeout(() => button.classList.remove('is-error'), 2600)
      }

      const invoke = async (operation: string): Promise<unknown> => {
        if (!context.bridge?.invokePlugin) throw new Error('宿主未提供插件调用接口')
        return context.bridge.invokePlugin('voice-input', operation)
      }

      const writePreview = (text: string): void => {
        composer?.setText?.(joinText(baseText, text))
      }

      const reset = (restore: boolean): void => {
        stopPolling()
        phase = 'idle'
        previewText = ''
        composer?.setPlaceholder?.(null)
        if (restore) composer?.setText?.(baseText)
        paint()
      }

      const poll = async (): Promise<void> => {
        if (polling) return
        polling = true
        try {
          const result = await invoke('poll') as PollResult | undefined
          if (typeof result?.error === 'string' && result.error) {
            showError(result.error)
            reset(true)
            return
          }
          if (result?.preparing === true) {
            phase = 'preparing'
            const progress = typeof result.progress === 'number' ? Math.round(result.progress) : 0
            const label = progress > 0 ? `正在准备语音模型 ${progress}%…` : '正在准备语音模型…'
            button.title = label
            composer?.setPlaceholder?.(label)
            if (!button.classList.contains('is-preparing')) paint()
            return
          }
          composer?.setPlaceholder?.(null)
          if (result?.recording === true && phase !== 'stopping') {
            phase = 'recording'
            paint()
          }
          const preview = typeof result?.preview === 'string' ? result.preview : ''
          if (preview !== previewText) {
            previewText = preview
            writePreview(preview)
          }
        } catch {
          // 轮询失败不打断录音，下一拍继续。
        } finally {
          polling = false
        }
      }

      const stopPolling = (): void => {
        if (pollTimer !== undefined) window.clearInterval(pollTimer)
        pollTimer = undefined
      }

      const startPolling = (): void => {
        stopPolling()
        pollTimer = window.setInterval(() => {
          void poll()
        }, 220)
      }

      const begin = (): void => {
        attempt += 1
        const current = attempt
        baseText = composer?.getText?.() ?? ''
        previewText = ''
        phase = 'preparing'
        paint()
        startPolling()
        composer?.focus?.()
        void invoke('start').catch((error: unknown) => {
          if (current !== attempt) return
          const message = error instanceof Error ? error.message : String(error)
          if (message.includes('已取消')) return
          showError(message)
          reset(true)
        })
      }

      const finish = async (): Promise<void> => {
        phase = 'stopping'
        paint()
        stopPolling()
        composer?.setPlaceholder?.(null)
        try {
          const result = await invoke('stop')
          const text = readText(result) || previewText
          previewText = ''
          composer?.setText?.(joinText(baseText, text))
          composer?.focus?.()
          if (!text) showError('没有识别到内容，请再试一次')
        } catch (error) {
          showError(error instanceof Error ? error.message : String(error))
          reset(true)
          return
        }
        phase = 'idle'
        paint()
      }

      const abort = async (): Promise<void> => {
        attempt += 1
        stopPolling()
        try {
          await invoke('cancel')
        } catch {
          // 取消失败时也回到空闲状态。
        }
        reset(true)
      }

      const toggle = (): void => {
        if (phase === 'idle') {
          begin()
          return
        }
        if (phase === 'preparing') {
          void abort()
          return
        }
        if (phase === 'recording') {
          void finish()
        }
      }

      button.addEventListener('click', toggle)

      const attach = (handle: ComposerHandle): void => {
        composer = handle
        if (handle.container) handle.container.append(button)
      }

      const offReady = context.events.on<ComposerHandle>('chat/composer/ready', (payload) => {
        if (payload?.container) attach(payload)
      })
      const offClosed = context.events.on('chat/composer/closed', () => {
        stopPolling()
        if (phase !== 'idle') void invoke('cancel').catch(() => undefined)
        phase = 'idle'
        paint()
        composer = undefined
        button.remove()
      })

      // 本插件可能晚于聊天区挂载：主动探一次，拿回同一个输入区句柄。
      context.events.emit('chat/composer/probe', {})

      return () => {
        offReady()
        offClosed()
        stopPolling()
        if (phase !== 'idle') void invoke('cancel').catch(() => undefined)
        button.remove()
        removeStyle()
        mount.classList.remove('vi-chrome')
        mount.replaceChildren()
      }
    },
  }],
}

export default plugin
