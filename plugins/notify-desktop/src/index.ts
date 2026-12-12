import { createRequire } from 'node:module'
import {
  contentText,
  type Agent,
  type Context,
  type LlmContentBlock,
  type SessionEvent,
  type SessionStore,
} from '@sigma-plus/core'

/**
 * 任务完成通知：装饰 agent.run，在 turn/end 时让宿主弹系统通知。
 *
 * 与具体来源无关——桌面、手机、定时任务都跑同一个 agent.run；
 * 非 Electron 宿主（CLI / Web）没有系统通知能力，插件安静退出。
 */

export const inject = ['agent', 'session']

/** 正文最多这么多字，避免长提示词把通知撑成两行以上。 */
const MAX_BODY = 60
/** 标题里的会话名最多这么多字。 */
const MAX_TITLE = 30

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
        void notifyFinished(ctx, electron, sessions, {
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
  ctx: Context,
  electron: ElectronApi,
  sessions: SessionStore,
  input: NotifyInput,
): Promise<void> {
  const summary = await sessionSummary(sessions, input.sessionId)
  const sessionName = clip(summary.title || summarize(input.prompt), MAX_TITLE)
  // 并行时会同时结束多个会话：标题带会话名，正文给该会话自己的收尾信息。
  const title = `${sessionName} · ${input.failed ? '任务失败' : '任务完成'}`
  const body = input.failed
    ? clip(summary.error || '运行失败，点击查看原因', MAX_BODY)
    : clip(summary.lastAssistant || '点击查看结果', MAX_BODY)
  const win = electron.BrowserWindow.getAllWindows().find((item) => !item.isDestroyed())
  if (!win) return
  // 用户正盯着窗口看时不打断；最小化或被别的窗口盖住才弹。
  if (win.isFocused() && !win.isMinimized()) return

  const notification = new electron.Notification({ title, body })
  notification.on('click', () => {
    if (win.isDestroyed()) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
    // 让界面直接打开这条会话，而不是让用户自己去列表里找。
    if (input.sessionId) ctx.events.emit('notify/open-session', { sessionId: input.sessionId })
  })
  notification.show()
}

interface SessionSummary {
  /** 首条用户消息（注入的上下文消息不算）。 */
  title: string
  /** 最后一条助手回复的纯文本。 */
  lastAssistant: string
  /** 最后一条错误信息。 */
  error: string
}

/** 一次读完会话日志，取标题、最后回复与错误，避免通知里三次读盘。 */
async function sessionSummary(sessions: SessionStore, sessionId: string | undefined): Promise<SessionSummary> {
  const empty: SessionSummary = { title: '', lastAssistant: '', error: '' }
  if (!sessionId) return empty
  const events = await sessions.read(sessionId).catch(() => [] as SessionEvent[])
  const summary = { ...empty }
  for (const event of events) {
    if (event.type === 'error') {
      const message = (event.data as { message?: unknown } | undefined)?.message
      if (typeof message === 'string' && message.trim()) summary.error = flatten(message)
      continue
    }
    if (event.type !== 'message') continue
    const message = (event.data as {
      message?: { role?: unknown; content?: unknown; source?: unknown }
    } | undefined)?.message
    if (message?.role === 'user' && message.source == null && typeof message.content === 'string') {
      if (!summary.title) summary.title = flatten(message.content)
      continue
    }
    if (message?.role !== 'assistant') continue
    const text = typeof message.content === 'string'
      ? message.content
      : Array.isArray(message.content)
        ? contentText(message.content as LlmContentBlock[])
        : ''
    const flat = flatten(text, Number.POSITIVE_INFINITY)
    if (flat) summary.lastAssistant = flat
  }
  return summary
}

/** 没有可用标题时退回本次提示词。 */
function summarize(prompt: string): string {
  return flatten(prompt) || '未命名会话'
}

/** 压成一行并截断，通知里放不下换行与长文本。 */
function flatten(text: string, max = MAX_BODY): string {
  const flat = typeof text === 'string' ? text.replace(/\s+/gu, ' ').trim() : ''
  if (!flat) return ''
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}
