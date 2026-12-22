import type { UiContext } from './slots.ts'

/** 当前聊天区打开的会话：null 表示空白新会话，undefined 表示初始值尚未确定。 */
export type ActiveSessionId = string | null | undefined

export interface ActiveSessionTracker {
  get(): ActiveSessionId
  /** 请求是否属于当前会话；未带会话 id 的宿主级请求（全局弹窗）始终算匹配。 */
  matches(sessionId: string | undefined): boolean
  onChange(listener: (sessionId: string | null) => void): () => void
  dispose(): void
}

/**
 * 跟踪当前聊天区打开的会话，供会话级浮层（提问 / 审批）判断是否应该显示。
 *
 * 初始值取宿主记住的最后会话，之后跟随 ui-chat 发出的 session/opened 与
 * workspace/changed 更新；收到过实时事件后，迟到的初始值不再覆盖当前状态。
 */
export function trackActiveSession(context: UiContext): ActiveSessionTracker {
  let current: ActiveSessionId = undefined
  let sawEvent = false
  let disposed = false
  const listeners = new Set<(sessionId: string | null) => void>()

  const normalize = (id: unknown): string | null => (
    typeof id === 'string' && id.trim() !== '' ? id : null
  )

  const notify = (sessionId: string | null): void => {
    for (const listener of [...listeners]) {
      try {
        listener(sessionId)
      } catch {
        // 单个监听者失败不影响其它订阅者。
      }
    }
  }

  const set = (next: string | null): void => {
    if (disposed || current === next) return
    current = next
    notify(next)
  }

  const offOpened = context.events.on<{ id?: unknown }>('session/opened', (payload) => {
    sawEvent = true
    set(normalize(payload?.id))
  })
  const offWorkspace = context.events.on('workspace/changed', () => {
    sawEvent = true
    set(null)
  })

  let initial: Promise<string | null> | undefined
  try {
    initial = context.bridge?.getLastSessionId?.()
  } catch {
    initial = undefined
  }
  if (initial) {
    void initial.then((id) => {
      if (disposed || sawEvent) return
      set(normalize(id))
    }).catch(() => {
      if (disposed || sawEvent) return
      set(null)
    })
  } else {
    set(null)
  }

  return {
    get: () => current,
    matches(sessionId) {
      if (current === undefined) return false
      if (sessionId === undefined || sessionId === '') return true
      return current === sessionId
    },
    onChange(listener) {
      listeners.add(listener)
      if (current !== undefined) {
        try {
          listener(current)
        } catch {
          // 同上。
        }
      }
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      disposed = true
      offOpened()
      offWorkspace()
      listeners.clear()
    },
  }
}
