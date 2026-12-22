import { SESSION_EVENT, errorMessage, failure, success, type Context, type SessionStore, type ToolExecutionContext, type ToolRegistry } from '@sigma-plus/core'
import type { PendingOperatorConfirmation } from './domain.ts'

/**
 * 管家与 App Operator 对话的入口。
 *
 * - supervisor_operator_send：代替用户发送消息并等待本轮回复；
 * - supervisor_operator_confirm：用户通过微信明确确认/拒绝后，由管家调用 app-runtime 的
 *   operator_confirm 并继续等待同一轮 Operator 结束；
 * - supervisor_operator_cancel：中止 App Operator 当前正在生成的回复（operator_cancel）。
 *
 * 工具本身不做关键词判断：是否允许执行完全由管家 LLM 根据用户回复语义决定，
 * 不确定时必须继续追问用户，不能猜测。
 */

export const SUPERVISOR_OPERATOR_TOOL = 'supervisor_operator_send'
export const SUPERVISOR_OPERATOR_CONFIRM_TOOL = 'supervisor_operator_confirm'
export const SUPERVISOR_OPERATOR_CANCEL_TOOL = 'supervisor_operator_cancel'

export interface AppOperatorService {
  list(): Array<{ id: string; name?: string; status?: string }>
  operatorOpen(appId: string): Promise<{ seq: number; sessionId: string; cwd?: string; running?: boolean; queued?: number }>
  operatorSend(appId: string, message: string): Promise<{ ok: true; seq: number; queued: number; runId: string }>
  operatorPoll(appId: string, after: number): Promise<{
    seq: number
    chunks: Array<Record<string, unknown>>
    running?: boolean
    queued?: number
    sessionId?: string
  }>
  operatorConfirm(appId: string, confirmationId: string, allow: boolean): { ok: boolean; error?: string } | Promise<{ ok: boolean; error?: string }>
  operatorCancel(appId: string): { cancelled: boolean } | Promise<{ cancelled: boolean }>
}

export interface OperatorToolHost {
  listPendingConfirmations(): PendingOperatorConfirmation[]
  getPendingConfirmation(confirmationId: string): PendingOperatorConfirmation | undefined
  addPendingConfirmation(entry: PendingOperatorConfirmation): Promise<void>
  removePendingConfirmation(confirmationId: string): Promise<void>
  isSelfWorkspace(workspace: string): boolean
}

interface OperatorChunk {
  kind?: unknown
  runId?: unknown
  channel?: unknown
  text?: unknown
  ok?: unknown
  error?: unknown
  message?: unknown
  phase?: unknown
  name?: unknown
  confirmationId?: unknown
  command?: unknown
  detail?: unknown
  arguments?: unknown
}

interface WaitOutcome {
  status: 'completed' | 'error' | 'requires-confirmation' | 'timeout'
  reply: string
  errorText?: string
  confirmation?: Record<string, unknown>
  toolCalls: Array<{ name: string; ok?: boolean }>
  afterSeq: number
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function clampTimeout(value: unknown, fallback = 120_000): number {
  const requested = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.max(1_000, Math.min(600_000, requested))
}

async function waitForRun(
  service: AppOperatorService,
  appId: string,
  runId: string,
  afterSeq: number,
  timeoutMs: number,
  exec: ToolExecutionContext | undefined,
): Promise<WaitOutcome> {
  let after = afterSeq
  let status: WaitOutcome['status'] = 'timeout'
  let reply = ''
  let errorText: string | undefined
  let confirmation: Record<string, unknown> | undefined
  const toolCalls: Array<{ name: string; ok?: boolean }> = []
  const deadline = Date.now() + timeoutMs

  while (Date.now() < deadline) {
    if (exec?.signal.aborted) throw new Error('等待 Operator 回复已取消')
    const poll = await service.operatorPoll(appId, after)
    after = poll.seq
    let finished = false
    for (const raw of poll.chunks) {
      const chunk = raw as OperatorChunk
      if (chunk.runId !== runId) continue
      if (chunk.kind === 'delta' && chunk.channel === 'text' && typeof chunk.text === 'string') {
        reply += chunk.text
        continue
      }
      if (chunk.kind === 'tool' && chunk.phase === 'start' && typeof chunk.name === 'string') {
        toolCalls.push({ name: chunk.name })
        continue
      }
      if (chunk.kind === 'tool' && chunk.phase === 'result' && typeof chunk.name === 'string') {
        for (let index = toolCalls.length - 1; index >= 0; index -= 1) {
          const entry = toolCalls[index]
          if (entry && entry.name === chunk.name && entry.ok === undefined) {
            entry.ok = chunk.ok === true
            break
          }
        }
        continue
      }
      if (chunk.kind === 'confirm' && typeof chunk.confirmationId === 'string') {
        status = 'requires-confirmation'
        confirmation = {
          confirmationId: chunk.confirmationId,
          ...(typeof chunk.command === 'string' ? { command: chunk.command } : {}),
          ...(typeof chunk.detail === 'string' ? { detail: chunk.detail } : {}),
          ...(chunk.arguments === undefined ? {} : { arguments: chunk.arguments }),
        }
        finished = true
        break
      }
      if (chunk.kind === 'error' && typeof chunk.message === 'string') {
        errorText = chunk.message
        continue
      }
      if (chunk.kind === 'run-end') {
        status = chunk.ok === true ? 'completed' : 'error'
        if (typeof chunk.text === 'string' && chunk.text.trim()) reply = chunk.text
        if (typeof chunk.error === 'string' && chunk.error) errorText = chunk.error
        finished = true
        break
      }
    }
    if (finished) break
    await sleep(Math.min(250, Math.max(50, deadline - Date.now())))
  }

  return { status, reply, ...(errorText ? { errorText } : {}), ...(confirmation ? { confirmation } : {}), toolCalls, afterSeq: after }
}

export function registerSupervisorOperatorTools(ctx: Context, tools: ToolRegistry, host: OperatorToolHost): void {
  const sessions = ctx.get<SessionStore>('session')

  async function appSessionWorkspace(appId: string): Promise<string | undefined> {
    if (!sessions) return undefined
    const events = await sessions.read(`app-${appId}`).catch(() => [])
    const meta = events.find((event) => event.type === SESSION_EVENT.meta)?.data as { cwd?: unknown } | undefined
    return typeof meta?.cwd === 'string' && meta.cwd.trim() ? meta.cwd : undefined
  }

  async function assertAppNotSelfWorkspace(appId: string, cwdHint?: string): Promise<void> {
    const cwd = cwdHint?.trim() || await appSessionWorkspace(appId)
    if (cwd && host.isSelfWorkspace(cwd)) {
      throw new Error(`App Operator 位于 Sigma Plus 本体目录（受保护），管家不能对本体目录进行任何控制：${cwd}`)
    }
  }

  ctx.effect(() => tools.register<{ appId: string; message: string; timeoutMs?: number }>({
    name: SUPERVISOR_OPERATOR_TOOL,
    description: '代替用户向指定 App 的 Operator（应用专属会话 LLM）发送一条消息，并等待其本轮回复。用于让 Operator 执行、继续或检查 App 任务；不会直接调用 App 命令。若 Operator 请求确认危险命令，会返回 requires-confirmation（待用户在微信确认后，再由管家调用 supervisor_operator_confirm）。发送前可用 app_list 查看 App id、app_operator_history 查看真实对话。',
    parameters: {
      appId: { type: 'string', required: true, description: 'App id（可先用 app_list 查看）' },
      message: { type: 'string', required: true, description: '以用户身份发给 Operator 的消息；写清目标与验收要求' },
      timeoutMs: { type: 'integer', description: '等待本轮回复的最长毫秒数，默认 120000，最大 600000' },
    },
    async execute(args: { appId?: string; message?: string; timeoutMs?: number }, exec?: ToolExecutionContext) {
      try {
        const appId = typeof args?.appId === 'string' ? args.appId.trim() : ''
        const message = typeof args?.message === 'string' ? args.message.trim() : ''
        if (!appId) throw new Error('缺少 appId')
        if (!message) throw new Error('缺少 message')
        const service = ctx.get<AppOperatorService>('apps')
        if (!service) throw new Error('应用运行时（app-runtime）未启用，无法与 App Operator 对话')
        const app = service.list().find((item) => item.id === appId)
        if (!app) throw new Error(`未找到 App：${appId}（可先用 app_list 查看可用 App）`)
        const timeoutMs = clampTimeout(args.timeoutMs)

        const opened = await service.operatorOpen(appId)
        await assertAppNotSelfWorkspace(appId, opened.cwd)
        const sent = await service.operatorSend(appId, message)
        const outcome = await waitForRun(service, appId, sent.runId, opened.seq, timeoutMs, exec)

        if (outcome.status === 'requires-confirmation' && typeof outcome.confirmation?.confirmationId === 'string') {
          await host.addPendingConfirmation({
            confirmationId: outcome.confirmation.confirmationId,
            appId,
            ...(app.name ? { appName: app.name } : {}),
            runId: sent.runId,
            ...(typeof outcome.confirmation.command === 'string' ? { command: outcome.confirmation.command } : {}),
            ...(typeof outcome.confirmation.detail === 'string' ? { detail: outcome.confirmation.detail } : {}),
            ...(outcome.confirmation.arguments === undefined ? {} : { arguments: outcome.confirmation.arguments }),
            afterSeq: outcome.afterSeq,
            createdAt: new Date().toISOString(),
          })
        }

        const truncated = outcome.reply.length > 4000
        const payload = {
          ok: outcome.status === 'completed',
          status: outcome.status,
          appId,
          ...(app.name ? { appName: app.name } : {}),
          ...(typeof app.status === 'string' ? { appStatus: app.status } : {}),
          operatorSessionId: `app-${appId}`,
          runId: sent.runId,
          reply: truncated ? clip(outcome.reply, 4000) : outcome.reply,
          ...(truncated ? { replyTruncated: true } : {}),
          ...(outcome.errorText ? { error: outcome.errorText } : {}),
          ...(outcome.confirmation ? { confirmation: outcome.confirmation } : {}),
          ...(outcome.toolCalls.length > 0 ? { toolCalls: outcome.toolCalls } : {}),
          ...(outcome.status === 'requires-confirmation'
            ? { note: 'Operator 正在等待用户确认危险命令；必须先向用户说明命令与参数并询问是否允许，不得自行决定。' }
            : {}),
          ...(outcome.status === 'timeout'
            ? { note: '等待超时；Operator 可能仍在运行或排队，请稍后用 app_operator_history 或 supervisor_inspect 查看后续状态。' }
            : {}),
        }
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{ appId: string; confirmationId: string; allow: boolean; timeoutMs?: number }>({
    name: SUPERVISOR_OPERATOR_CONFIRM_TOOL,
    description: '在用户通过微信明确表示允许或拒绝后，确认/拒绝 App Operator 等待中的危险命令确认请求（app-runtime operator_confirm），并等待该轮 Operator 结束返回结果。只有在用户明确回答“允许/拒绝”的语义后才能调用；回答含糊或未回答时必须先追问用户，不得猜测。',
    parameters: {
      appId: { type: 'string', required: true, description: 'App id' },
      confirmationId: { type: 'string', required: true, description: '待确认请求 id（来自 supervisor_operator_send 的 confirmation.confirmationId）' },
      allow: { type: 'boolean', required: true, description: 'true=用户明确允许执行；false=用户明确拒绝执行' },
      timeoutMs: { type: 'integer', description: '确认后等待本轮 Operator 结束的最长毫秒数，默认 120000，最大 600000' },
    },
    async execute(
      args: { appId?: string; confirmationId?: string; allow?: boolean; timeoutMs?: number },
      exec?: ToolExecutionContext,
    ) {
      try {
        const appId = typeof args?.appId === 'string' ? args.appId.trim() : ''
        const confirmationId = typeof args?.confirmationId === 'string' ? args.confirmationId.trim() : ''
        const allow = args?.allow
        if (!appId) throw new Error('缺少 appId')
        if (!confirmationId) throw new Error('缺少 confirmationId')
        if (typeof allow !== 'boolean') throw new Error('缺少 allow（true 或 false）')
        const service = ctx.get<AppOperatorService>('apps')
        if (!service) throw new Error('应用运行时（app-runtime）未启用，无法确认 Operator 请求')
        const pending = host.getPendingConfirmation(confirmationId)
        if (!pending) {
          const payload = { ok: false, status: 'confirmation-failed', appId, confirmationId, error: '没有找到待确认记录：可能已处理、已过期或尚未上报给用户' }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        if (pending.appId !== appId) {
          throw new Error(`确认请求 ${confirmationId} 属于 App ${pending.appId}，与传入的 ${appId} 不一致`)
        }
        const timeoutMs = clampTimeout(args.timeoutMs)
        await assertAppNotSelfWorkspace(appId)
        const confirmed = await service.operatorConfirm(appId, confirmationId, allow)
        if (!confirmed.ok) {
          await host.removePendingConfirmation(confirmationId)
          const payload = {
            ok: false,
            status: 'confirmation-failed',
            appId,
            confirmationId,
            allowed: allow,
            error: confirmed.error ?? '确认请求不存在或已过期',
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        await host.removePendingConfirmation(confirmationId)
        if (!pending.runId) {
          const payload = { ok: true, status: 'confirmed', appId, confirmationId, allowed: allow }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        const outcome = await waitForRun(service, appId, pending.runId, pending.afterSeq ?? 0, timeoutMs, exec)
        const truncated = outcome.reply.length > 4000
        const payload = {
          ok: outcome.status === 'completed',
          status: outcome.status,
          allowed: allow,
          appId,
          ...(pending.appName ? { appName: pending.appName } : {}),
          operatorSessionId: `app-${appId}`,
          confirmationId,
          runId: pending.runId,
          reply: truncated ? clip(outcome.reply, 4000) : outcome.reply,
          ...(truncated ? { replyTruncated: true } : {}),
          ...(outcome.errorText ? { error: outcome.errorText } : {}),
          ...(outcome.confirmation ? { confirmation: outcome.confirmation } : {}),
          ...(outcome.toolCalls.length > 0 ? { toolCalls: outcome.toolCalls } : {}),
          ...(outcome.status === 'requires-confirmation'
            ? { note: 'Operator 又发起了新的确认请求，仍需交给用户确认。' }
            : {}),
          ...(outcome.status === 'timeout'
            ? { note: '等待超时；Operator 可能仍在继续运行，请稍后用 app_operator_history 或 supervisor_inspect 查看后续状态。' }
            : {}),
        }
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => tools.register<{ appId: string; reason?: string }>({
    name: SUPERVISOR_OPERATOR_CANCEL_TOOL,
    description: '中止指定 App 的 Operator 当前正在生成的回复（调用 app-runtime operator_cancel；排队中的消息不受影响，不会删除 Operator 会话）。用于用户明确要求停止 Operator，或确认 Operator 跑偏/卡死/陷入无意义循环需要止损时；正常执行中的任务不要仅因耗时较长就随意中止。目标 App 的 Operator 会话位于 Sigma Plus 本体目录时拒绝。',
    parameters: {
      appId: { type: 'string', required: true, description: 'App id（可先用 app_list 查看）' },
      reason: { type: 'string', description: '可选：中止原因（写入日志便于审计）' },
    },
    async execute(args) {
      try {
        const appId = typeof args?.appId === 'string' ? args.appId.trim() : ''
        if (!appId) throw new Error('缺少 appId')
        const service = ctx.get<AppOperatorService>('apps')
        if (!service) throw new Error('应用运行时（app-runtime）未启用，无法中止 App Operator')
        const app = service.list().find((item) => item.id === appId)
        if (!app) throw new Error(`未找到 App：${appId}（可先用 app_list 查看可用 App）`)
        await assertAppNotSelfWorkspace(appId)
        const result = await service.operatorCancel(appId)
        if (!result?.cancelled) {
          const payload = {
            ok: false,
            status: 'not-running',
            appId,
            ...(app.name ? { appName: app.name } : {}),
            operatorSessionId: `app-${appId}`,
            error: 'Operator 当前没有正在生成的回复，无需中止',
          }
          return success(JSON.stringify(payload, null, 2), payload)
        }
        // 中止后等待中的危险命令确认已失效，清理对应的待用户确认记录。
        for (const pending of host.listPendingConfirmations().filter((item) => item.appId === appId)) {
          await host.removePendingConfirmation(pending.confirmationId)
        }
        ctx.logger.info(`管家中止了 App ${appId} 的 Operator 当前回复${typeof args?.reason === 'string' && args.reason.trim() ? `（原因：${clip(args.reason.trim(), 300)}）` : ''}`)
        const payload = {
          ok: true,
          status: 'cancelled',
          appId,
          ...(app.name ? { appName: app.name } : {}),
          operatorSessionId: `app-${appId}`,
          note: '已发送中止信号；排队中的消息不受影响。请稍后用 app_operator_history 或 app_get 确认实际状态，不要假定已全部停止。',
        }
        return success(JSON.stringify(payload, null, 2), payload)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))
}
