import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, SESSION_EVENT, createLogger, type SessionStore, type ToolDefinition, type ToolExecutionContext } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

function execFor(cwd: string): ToolExecutionContext {
  return {
    sessionId: 'supervisor-test',
    cwd,
    signal: new AbortController().signal,
    logger: silent,
    progress: () => undefined,
    emit: async (type, data) => ({
      seq: 0,
      ts: new Date().toISOString(),
      sessionId: 'supervisor-test',
      type,
      data,
    }),
  }
}

test('管家可以通过 supervisor_operator_send 代替用户让 App Operator 会话 LLM 运行', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-supervisor-operator-'))
  const appsDir = await mkdtemp(join(tmpdir(), 'sigma-supervisor-operator-apps-'))
  const appDir = join(appsDir, 'demo-app')
  const previousAppsDir = process.env.SIGMA_APPS_DIR
  await mkdir(appDir, { recursive: true })
  await writeFile(join(appDir, 'app.json'), JSON.stringify({
    id: 'demo-app',
    name: 'Demo App',
    version: '0.1.0',
    runtime: 'node',
    entry: 'index.mjs',
    session: { system: '你是 Demo App 的 Operator。', tools: [], provider: 'mock', model: 'mock-1' },
  }), 'utf8')
  await writeFile(join(appDir, 'index.mjs'), '', 'utf8')
  process.env.SIGMA_APPS_DIR = appsDir

  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: { turns: [{ text: 'Operator 已收到并检查了当前状态' }] },
      },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
      { id: 'app-runtime', path: join(projectRoot, 'plugins', 'app-runtime') },
      {
        id: 'supervisor',
        path: join(projectRoot, 'plugins', 'supervisor'),
        config: {
          enabled: true,
          dailyAt: '22:00',
          model: { provider: 'mock', model: 'mock-1' },
          report: { notifyChannels: false },
        },
      },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    const tool = kernel.tools.get('supervisor_operator_send') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(tool, '应注册 supervisor_operator_send')

    const result = await tool.execute({
      appId: 'demo-app',
      message: '请检查当前状态并告诉我是否可以继续',
      timeoutMs: 10_000,
    }, execFor(appDir))
    assert.equal(result.ok, true, String(result.content))
    const payload = result.data as { ok?: boolean; status?: string; reply?: string; appId?: string }
    assert.equal(payload.ok, true)
    assert.equal(payload.status, 'completed')
    assert.equal(payload.appId, 'demo-app')
    assert.match(payload.reply ?? '', /Operator 已收到并检查了当前状态/u)

    const sessions = kernel.ctx.require<SessionStore>('session')
    const events = await sessions.read('app-demo-app')
    const texts = events
      .filter((event) => event.type === SESSION_EVENT.message)
      .flatMap((event) => {
        const message = (event.data as { message?: { role?: string; content?: unknown } }).message
        if (!message) return []
        if (typeof message.content === 'string') return [{ role: message.role, text: message.content }]
        if (!Array.isArray(message.content)) return []
        return [{
          role: message.role,
          text: message.content
            .filter((block): block is { type: 'text'; text: string } => (
              block !== null && typeof block === 'object'
              && (block as { type?: unknown }).type === 'text'
              && typeof (block as { text?: unknown }).text === 'string'
            ))
            .map((block) => block.text)
            .join('\n'),
        }]
      })
    assert.ok(texts.some((item) => item.role === 'user' && item.text.includes('请检查当前状态并告诉我是否可以继续')))
    assert.ok(texts.some((item) => item.role === 'assistant' && item.text.includes('Operator 已收到并检查了当前状态')))

    const unknown = await tool.execute({ appId: 'missing-app', message: '在吗' }, execFor(appDir))
    assert.equal(unknown.ok, false)
    assert.match(String(unknown.content), /未找到 App/u)
  } finally {
    if (previousAppsDir === undefined) delete process.env.SIGMA_APPS_DIR
    else process.env.SIGMA_APPS_DIR = previousAppsDir
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(appsDir, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('Operator 请求确认时管家先记录待确认，用户明确决定后再调用确认工具', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-supervisor-operator-confirm-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'provider-mock', path: join(projectRoot, 'plugins', 'provider-mock'), config: { turns: [{ text: 'ok' }] } },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
      {
        id: 'supervisor',
        path: join(projectRoot, 'plugins', 'supervisor'),
        config: { enabled: true, dailyAt: '22:00', model: { provider: 'mock', model: 'mock-1' }, report: { notifyChannels: false } },
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    let phase: 'confirm' | 'after' = 'confirm'
    let confirmedAllow: boolean | undefined
    let confirmedId: string | undefined
    const fakeApps = {
      list: () => [{ id: 'demo-app', name: 'Demo App', status: 'stopped' }],
      operatorOpen: async () => ({ seq: 0, sessionId: 'app-demo-app' }),
      operatorSend: async () => ({ ok: true as const, seq: 1, queued: 1, runId: 'run-confirm-1' }),
      operatorPoll: async (_appId: string, after: number) => {
        if (phase === 'confirm') {
          if (after < 3) {
            return {
              seq: 3,
              chunks: [
                { seq: 1, kind: 'user', runId: 'run-confirm-1', text: '请启动任务' },
                { seq: 2, kind: 'run-start', runId: 'run-confirm-1' },
                {
                  seq: 3,
                  kind: 'confirm',
                  runId: 'run-confirm-1',
                  confirmationId: 'cf-1',
                  command: 'start',
                  detail: '启动拓客任务',
                  arguments: { source: 'csv' },
                },
              ],
              running: true,
              queued: 0,
              sessionId: 'app-demo-app',
            }
          }
          return { seq: after, chunks: [], running: true, queued: 0, sessionId: 'app-demo-app' }
        }
        if (after < 4) {
          return {
            seq: 4,
            chunks: [{ seq: 4, kind: 'run-end', runId: 'run-confirm-1', ok: true, text: confirmedAllow ? 'Operator 已执行任务' : 'Operator 已取消任务' }],
            running: false,
            queued: 0,
            sessionId: 'app-demo-app',
          }
        }
        return { seq: after, chunks: [], running: false, queued: 0, sessionId: 'app-demo-app' }
      },
      operatorConfirm: async (_appId: string, confirmationId: string, allow: boolean) => {
        confirmedId = confirmationId
        confirmedAllow = allow
        phase = 'after'
        return { ok: true }
      },
      operatorCancel: async () => ({ cancelled: true }),
    }
    kernel.ctx.provide('apps', fakeApps)

    const sendTool = kernel.tools.get('supervisor_operator_send') as ToolDefinition<Record<string, unknown>>
    const confirmTool = kernel.tools.get('supervisor_operator_confirm') as ToolDefinition<Record<string, unknown>>
    const cancelTool = kernel.tools.get('supervisor_operator_cancel') as ToolDefinition<Record<string, unknown>>
    assert.ok(sendTool && confirmTool && cancelTool)

    const sent = await sendTool.execute({ appId: 'demo-app', message: '请启动任务', timeoutMs: 5000 }, execFor(home))
    assert.equal(sent.ok, true, String(sent.content))
    const sentPayload = sent.data as { status?: string; confirmation?: { confirmationId?: string; command?: string } }
    assert.equal(sentPayload.status, 'requires-confirmation')
    assert.equal(sentPayload.confirmation?.confirmationId, 'cf-1')
    assert.equal(sentPayload.confirmation?.command, 'start')

    const stateAfterSend = JSON.parse(await readFile(join(home, 'supervisor', 'state.json'), 'utf8')) as {
      pendingOperatorConfirmations?: Array<{ confirmationId?: string; appId?: string }>
    }
    assert.equal(stateAfterSend.pendingOperatorConfirmations?.length, 1)
    assert.equal(stateAfterSend.pendingOperatorConfirmations?.[0]?.confirmationId, 'cf-1')

    const status = await kernel.rpc.invoke('supervisor', 'status', {}) as {
      pendingOperatorConfirmations?: Array<{ confirmationId?: string }>
    }
    assert.equal(status.pendingOperatorConfirmations?.length, 1)

    const confirmed = await confirmTool.execute({
      appId: 'demo-app',
      confirmationId: 'cf-1',
      allow: true,
      timeoutMs: 5000,
    }, execFor(home))
    assert.equal(confirmed.ok, true, String(confirmed.content))
    const confirmedPayload = confirmed.data as { status?: string; allowed?: boolean; reply?: string }
    assert.equal(confirmedPayload.status, 'completed')
    assert.equal(confirmedPayload.allowed, true)
    assert.equal(confirmedPayload.reply, 'Operator 已执行任务')
    assert.equal(confirmedId, 'cf-1')
    assert.equal(confirmedAllow, true)

    const stateAfterConfirm = JSON.parse(await readFile(join(home, 'supervisor', 'state.json'), 'utf8')) as {
      pendingOperatorConfirmations?: unknown[]
    }
    assert.equal(stateAfterConfirm.pendingOperatorConfirmations?.length ?? 0, 0)

    const cancelled = await cancelTool.execute({ appId: 'demo-app', reason: '测试中止' }, execFor(home))
    assert.equal(cancelled.ok, true, String(cancelled.content))
    assert.equal((cancelled.data as { status?: string }).status, 'cancelled')
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})
