import { createRequire } from 'node:module'
import type { Agent, Context, SessionEvent, SessionStore } from '@sigma-plus/core'

/**
 * 任务完成通知：装饰 agent.run，在 turn/end 时让宿主弹系统通知。
 *
 * 与具体来源无关——桌面、手机、定时任务都跑同一个 agent.run；
 * 非 Electron 宿主（CLI / Web）没有系统通知能力，插件安静退出。
 */

export const inject = ['agent', 'session']

/** 正文最多这么多字，避免长提示词把通知撑成两行以上。 */
const MAX_BODY = 60

/** 只用到 Electron 的几个 API，按结构描述，避免插件依赖 electron 类型包。 */
export interface DesktopWindow {
  isDestroyed(): boolean
  isFocused(): boolean
  isMinimized(): boolean
  restore(): void
  show(): void
  focus(): void
}

export interface DesktopNotification {
  on(event: 'click', listener: () => void): void
  show(): void
}

export interface ElectronApi {
  Notification: {
    new (options: { title: string; body: string }): DesktopNotification
    isSupported(): boolean
  }
  BrowserWindow: {
    getAllWindows(): DesktopWindow[]
  }
}

const require = createRequire(import.meta.url)

/** Electron 主进程里 require('electron') 返回运行时 API；其它 Node 环境返回可执行文件路径。 */
function loadElectron(): ElectronApi | undefined {
  const versions = process.versions as Record<string, string | undefined>
  if (!versions.electron) return undefined
  try {
    const api = require('electron') as Partial<ElectronApi> | undefined
    return api?.Notification && api.BrowserWindow ? api as ElectronApi : undefined
  } catch {
    return undefined
  }
}

export function apply(ctx: Context): void {
  const electron = loadElectron()
  if (!electron || !electron.Notification.isSupported()) {
    ctx.logger.info('宿主没有系统通知能力，任务完成提醒不启用')
    return
  }
  attach(ctx, electron)
}

/** 把「运行结束 → 通知」挂到 agent.run；宿主能力由调用方传入，其它宿主可以换成别家实现。 */
export function attach(ctx: Context, electron: ElectronApi): void {
  const agent = ctx.require<Agent>('agent')
  const sessions = ctx.require<SessionStore>('session')
  const original = agent.run

  const wrapper: Agent['run'] = (options) => {
    // 子代理的子会话不提醒：一次任务会连带跑好几个，弹出来全是噪音。
    const child = options.delegated === true || typeof options.parentSessionId === 'string'
    return original.call(agent, {
      ...options,
      onEvent: (event: SessionEvent) => {
        options.onEvent?.(event)
        if (child || event.type !== 'turn/end') return
        const reason = (event.data as { reason?: unknown } | undefined)?.reason
        // 取消与超步数不需要回来看；完成和失败才值得提醒。
        if (reason !== 'complete' && reason !== 'error') return
        void notifyFinished(electron, sessions, {
          sessionId: event.sessionId ?? options.sessionId,
          prompt: options.prompt,
          failed: reason === 'error',
        })
      },
    })
  }

  try {
    agent.run = wrapper
  } catch (error) {
    ctx.logger.warn('无法装饰 agent.run，任务完成提醒不启用', error)
    return
  }

  ctx.effect(() => () => {
    // 只撤销自己这一层：其它插件（如远程桥接）可能又包了一层。
    if (agent.run !== wrapper) return
    try {
      agent.run = original
    } catch (error) {
      ctx.logger.warn('恢复 agent.run 失败', error)
    }
  })
}

interface NotifyInput {
  sessionId?: string
  prompt: string
  failed: boolean
}

async function notifyFinished(
  electron: ElectronApi,
  sessions: SessionStore,
  input: NotifyInput,
): Promise<void> {
  const body = await sessionTitle(sessions, input.sessionId) || summarize(input.prompt)
  const win = electron.BrowserWindow.getAllWindows().find((item) => !item.isDestroyed())
  if (!win) return
  // 用户正盯着窗口看时不打断；最小化或被别的窗口盖住才弹。
  if (win.isFocused() && !win.isMinimized()) return

  const notification = new electron.Notification({
    title: input.failed ? 'Sigma Plus · 任务失败' : 'Sigma Plus · 任务完成',
    body,
  })
  notification.on('click', () => {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  })
  notification.show()
}

/** 会话标题取首条用户消息（注入的上下文消息不算）。 */
async function sessionTitle(sessions: SessionStore, sessionId: string | undefined): Promise<string> {
  if (!sessionId) return ''
  const events = await sessions.read(sessionId).catch(() => [] as SessionEvent[])
  for (const event of events) {
    if (event.type !== 'message') continue
    const message = (event.data as {
      message?: { role?: unknown; content?: unknown; source?: unknown }
    } | undefined)?.message
    if (message?.role !== 'user' || message.source != null) continue
    if (typeof message.content !== 'string') continue
    const title = flatten(message.content)
    if (title) return title
  }
  return ''
}

/** 没有可用标题时退回本次提示词。 */
function summarize(prompt: string): string {
  return flatten(prompt) || '点此回到窗口查看结果'
}

/** 压成一行并截断，通知里放不下换行与长文本。 */
function flatten(text: string): string {
  const flat = typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim() : ''
  if (!flat) return ''
  return flat.length > MAX_BODY ? `${flat.slice(0, MAX_BODY)}…` : flat
}
