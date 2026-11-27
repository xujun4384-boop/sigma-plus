import { createRequire } from 'node:module'
import type {
  Agent,
  Context,
  JsonSchema,
  PluginRpcRegistry,
  SessionEvent,
  ToolParameter,
  ToolRegistry,
} from '@sigma-plus/core'
import { failure, success } from '@sigma-plus/core'

/**
 * 应用热重启：模型通过 `app_restart` 工具、界面通过 `restart` RPC 让应用自动重开。
 *
 * 插件只决定「什么时候重启」，真正重开由宿主能力完成（Electron 的 relaunch）：
 * - 模型触发：等本轮回复结束再重启，避免用户看不到最后一段话；
 * - 界面触发：立即重启；
 * - 非 Electron 宿主没有重启能力，工具直接返回可读错误。
 */

export interface AppRestartConfig {
  /** 模型触发时是否等本轮回复结束再重启。 */
  waitForTurnEnd?: boolean
  /** 重新打开前的缓冲，留给会话日志与界面把结果写完。 */
  graceMs?: number
  /** 等待本轮结束的上限；超时就直接重启，避免永远等不到。 */
  maxWaitMs?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    waitForTurnEnd: {
      type: 'boolean',
      default: true,
      title: '等本轮回复结束再重启',
      description: '模型调用 app_restart 后先把话说完再重开；关闭则表示收到请求立刻重启',
    },
    graceMs: {
      type: 'integer',
      default: 500,
      minimum: 0,
      maximum: 10000,
      title: '重启前缓冲（毫秒）',
      description: '给会话日志与界面留出收尾时间，一般不需要改',
    },
    maxWaitMs: {
      type: 'integer',
      default: 60000,
      minimum: 1000,
      title: '等待本轮结束的上限（毫秒）',
      description: '本轮迟迟不结束时，到这个时间也会直接重启',
    },
  },
}

/** 宿主提供的最小重启能力；非 Electron 宿主为 undefined。 */
export interface RestartHost {
  relaunch(): void
  quit(): void
  /** 退出被拦住时的兜底强退。 */
  exit?(): void
}

const require = createRequire(import.meta.url)

/** Electron 主进程里 require('electron') 返回运行时 API；其它 Node 环境没有 app。 */
export function loadRestartHost(): RestartHost | undefined {
  const versions = process.versions as Record<string, string | undefined>
  if (!versions.electron) return undefined
  try {
    const electron = require('electron') as {
      app?: { relaunch(): void; quit(): void; exit(code?: number): void }
    } | undefined
    const app = electron?.app
    if (!app?.relaunch || !app?.quit) return undefined
    return {
      relaunch: () => app.relaunch(),
      quit: () => app.quit(),
      ...(typeof app.exit === 'function' ? { exit: () => app.exit(0) } : {}),
    }
  } catch {
    return undefined
  }
}

/** 退出流程卡住时的兜底强退等待时间。 */
const FORCE_EXIT_MS = 4000

/**
 * 到点后先请求重开，再走正常退出流程（让 before-quit 里的内核清理执行）；
 * 退出被拦住时兜底强退，保证重启一定发生。
 */
export function scheduleRestart(
  host: RestartHost,
  graceMs: number,
  logger?: { warn(message: string, error?: unknown): void },
  forceExitMs = FORCE_EXIT_MS,
): void {
  const timer = setTimeout(() => {
    try {
      host.relaunch()
    } catch (error) {
      logger?.warn('请求重新打开应用失败', error)
    }
    try {
      host.quit()
    } catch (error) {
      logger?.warn('退出应用失败', error)
    }
    const force = setTimeout(() => {
      try {
        host.exit?.()
      } catch {
        // 进程已经退出时再调用不会生效，忽略即可。
      }
    }, Math.max(0, forceExitMs))
    force.unref?.()
  }, Math.max(0, graceMs))
  timer.unref?.()
}

export const inject = ['tools', 'rpc', 'agent']

export function apply(ctx: Context, config: AppRestartConfig): void {
  attach(ctx, config, loadRestartHost())
}

/** 拆出宿主能力便于测试：真实宿主来自 Electron，测试里换成记录调用的假宿主。 */
export function attach(ctx: Context, config: AppRestartConfig, host: RestartHost | undefined): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const agent = ctx.get<Agent>('agent')
  const waitForTurnEnd = config.waitForTurnEnd !== false
  const graceMs = normalizeMs(config.graceMs, 500, 0, 10000)
  const maxWaitMs = normalizeMs(config.maxWaitMs, 60000, 1000)

  let pendingReason: string | undefined
  let fallback: NodeJS.Timeout | undefined

  const clearPending = (): void => {
    if (fallback) clearTimeout(fallback)
    fallback = undefined
    pendingReason = undefined
  }

  const restart = (reason: string): void => {
    if (!host) throw new Error('当前宿主不支持应用重启（仅桌面端可用）')
    clearPending()
    ctx.logger.info(`应用将在 ${graceMs}ms 后重启${reason ? `：${reason}` : ''}`)
    scheduleRestart(host, graceMs, ctx.logger)
  }

  const finishPending = (): void => {
    if (pendingReason === undefined) return
    try {
      restart(pendingReason)
    } catch (error) {
      ctx.logger.warn('安排重启失败', error)
    }
  }

  ctx.effect(() => tools.register<{ reason?: string }>({
    name: 'app_restart',
    description: '热重启 Sigma Plus 应用：让新安装的插件、修改后的配置与界面改动生效，也能让异常状态恢复。'
      + '会话记录、待办与定时任务都不会丢失，手机端会在重开后自动重连。'
      + '模型调用时，本轮回复结束后才会真正重启：先把要交代的话说完，调用之后不要再安排需要重启后才能执行的操作。',
    parameters: {
      reason: { type: 'string', description: '重启原因，会写进日志便于排查；可以留空' },
    } satisfies Record<string, ToolParameter>,
    execute(args, exec) {
      if (!host) return failure('当前宿主不支持应用重启（仅桌面端可用）')
      if (exec.delegated) return failure('子代理不能重启应用，请由发起任务的主代理执行')
      const reason = typeof args.reason === 'string' ? args.reason.trim() : ''
      if (!waitForTurnEnd) {
        restart(reason)
        return success('正在重启应用…')
      }
      pendingReason = reason
      if (fallback) clearTimeout(fallback)
      fallback = setTimeout(() => {
        ctx.logger.warn('等待本轮结束超时，直接重启')
        finishPending()
      }, maxWaitMs)
      fallback.unref?.()
      return success('已安排重启：本轮回复结束后自动重开，手机端会自动重连；直接告诉用户正在重启即可，不必再调用其它工具。')
    },
  }))

  ctx.effect(() => rpc.register<{ reason?: string }, { ok: true }>(ctx, 'restart', {
    description: '立即重启应用（设置页与界面按钮使用）',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { reason: { type: 'string', description: '重启原因' } },
    },
    execute(payload) {
      restart(typeof payload?.reason === 'string' ? payload.reason.trim() : '界面请求')
      return { ok: true }
    },
  }))

  // 没有 agent 服务时只能靠 maxWaitMs 兜底；通常是有的。
  if (!agent) {
    ctx.logger.warn('没有 agent 服务，模型触发的重启会等到超时才执行')
    return
  }

  const original = agent.run
  const wrapper: Agent['run'] = (options) => original.call(agent, {
    ...options,
    onEvent: (event: SessionEvent) => {
      options.onEvent?.(event)
      if (pendingReason === undefined) return
      // 子代理的轮次结束不触发重启，避免打断父级任务。
      if (options.delegated === true || typeof options.parentSessionId === 'string') return
      if (event.type !== 'turn/end') return
      finishPending()
    },
  })

  try {
    agent.run = wrapper
  } catch (error) {
    ctx.logger.warn('无法装饰 agent.run，模型重启会等到超时才执行', error)
    return
  }

  ctx.effect(() => () => {
    // 只撤销自己这一层：其它插件（如通知、远程桥接）可能又包了一层。
    if (agent.run !== wrapper) return
    agent.run = original
  })
}

function normalizeMs(value: unknown, fallback: number, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const number = typeof value === 'number' && Number.isFinite(value) ? value : fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}
