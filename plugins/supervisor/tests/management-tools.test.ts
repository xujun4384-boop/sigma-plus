import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  SESSION_EVENT,
  createLogger,
  type SessionStore,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@sigma-plus/core'

const repoRoot = process.cwd()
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

async function seedSession(home: string, workspace: string, sessionId: string, options: { inProgress?: boolean } = {}): Promise<void> {
  const now = new Date().toISOString()
  const events: Array<Record<string, unknown>> = [
    {
      seq: 1,
      ts: now,
      sessionId,
      type: 'session/meta',
      data: { id: sessionId, cwd: workspace, model: 'mock-1', provider: 'mock' },
    },
    { seq: 2, ts: now, sessionId, type: 'message', data: { message: { role: 'user', content: '请整理报告' } } },
    { seq: 3, ts: now, sessionId, type: 'turn/start', data: { model: 'mock-1', provider: 'mock' } },
  ]
  if (!options.inProgress) events.push({ seq: 4, ts: now, sessionId, type: 'turn/end', data: { reason: 'complete' } })
  await mkdir(join(home, 'sessions'), { recursive: true })
  await writeFile(join(home, 'sessions', `${sessionId}.jsonl`), `${events.map((event) => JSON.stringify(event)).join('\n')}\n`, 'utf8')
}

async function makeKernel(setup?: (home: string, workspace: string) => Promise<void>): Promise<{
  kernel: Kernel
  home: string
  workspace: string
}> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-supervisor-management-'))
  const workspace = await mkdtemp(join(tmpdir(), 'sigma-supervisor-management-ws-'))
  if (setup) await setup(home, workspace)
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'provider-mock', path: join(repoRoot, 'plugins', 'provider-mock'), config: { turns: [] } },
      { id: 'agent-loop', path: join(repoRoot, 'packages', 'agent-loop') },
      {
        id: 'supervisor',
        path: join(repoRoot, 'plugins', 'supervisor'),
        config: {
          enabled: true,
          dailyAt: '22:00',
          model: { provider: 'mock', model: 'mock-1' },
          report: { notifyChannels: true },
        },
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot: repoRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  return { kernel, home, workspace }
}

function toolByName(kernel: Kernel, name: string): ToolDefinition<Record<string, unknown>> {
  const tool = kernel.tools.get(name) as ToolDefinition<Record<string, unknown>> | undefined
  assert.ok(tool, `应注册工具 ${name}`)
  return tool
}

test('长期记忆管理工具支持新增、列出、修正与删除', async () => {
  const { kernel, home, workspace } = await makeKernel()
  try {
    const tool = toolByName(kernel, 'supervisor_memory')
    const added = await tool.execute({
      action: 'add',
      summary: '用户偏好把周报先输出成 PDF',
      workspace,
      category: 'other',
      severity: 'info',
      evidence: ['用户微信说明'],
      confidence: 'high',
    }, execFor(workspace))
    assert.equal(added.ok, true, String(added.content))
    const addedPayload = added.data as { ok?: boolean; entry?: { id?: string } }
    assert.equal(addedPayload.ok, true)
    const entryId = addedPayload.entry?.id ?? ''
    assert.ok(entryId.startsWith('mem-'))

    const listed = await tool.execute({ action: 'list', workspace }, execFor(workspace))
    assert.equal(listed.ok, true, String(listed.content))
    const listedPayload = listed.data as {
      ok?: boolean
      total?: number
      entries?: Array<{ id?: string; summary?: string; confidence?: string }>
    }
    assert.equal(listedPayload.total, 1)
    assert.equal(listedPayload.entries?.[0]?.id, entryId)
    assert.match(listedPayload.entries?.[0]?.summary ?? '', /PDF/u)

    const updated = await tool.execute({
      action: 'update',
      id: entryId,
      summary: '用户偏好把周报先输出成 PPT',
      confidence: 'medium',
    }, execFor(workspace))
    assert.equal(updated.ok, true, String(updated.content))
    const updatedPayload = updated.data as { ok?: boolean; entry?: { summary?: string; confidence?: string } }
    assert.equal(updatedPayload.entry?.summary, '用户偏好把周报先输出成 PPT')
    assert.equal(updatedPayload.entry?.confidence, 'medium')

    const deleted = await tool.execute({ action: 'delete', id: entryId }, execFor(workspace))
    assert.equal(deleted.ok, true, String(deleted.content))
    assert.equal((deleted.data as { ok?: boolean; remaining?: number }).remaining, 0)

    const afterDelete = await tool.execute({ action: 'list' }, execFor(workspace))
    assert.equal((afterDelete.data as { total?: number }).total, 0)
    const file = join(home, 'supervisor', 'memory', 'entries.jsonl')
    const raw = await readFile(file, 'utf8').catch(() => '')
    assert.equal(raw.trim(), '')
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('管家自身控制工具支持状态、暂停/恢复、调整巡检时刻与静默模式', async () => {
  const { kernel, home, workspace } = await makeKernel()
  try {
    const tool = toolByName(kernel, 'supervisor_self_control')
    const status = await tool.execute({ action: 'status' }, execFor(workspace))
    assert.equal(status.ok, true, String(status.content))
    const initial = status.data as { paused?: boolean; dailyAt?: string; notificationsEnabled?: boolean }
    assert.equal(initial.paused, false)
    assert.equal(initial.dailyAt, '22:00')
    assert.equal(initial.notificationsEnabled, true)

    const setDaily = await tool.execute({ action: 'set_daily_at', dailyAt: '23:15' }, execFor(workspace))
    assert.equal(setDaily.ok, true, String(setDaily.content))
    const updated = setDaily.data as { dailyAt?: string; nextRun?: string | null }
    assert.equal(updated.dailyAt, '23:15')
    const nextDate = new Date(updated.nextRun ?? '')
    assert.ok(Number.isFinite(nextDate.getTime()))
    assert.equal(nextDate.getHours(), 23)
    assert.equal(nextDate.getMinutes(), 15)

    const paused = await tool.execute({ action: 'pause' }, execFor(workspace))
    assert.equal(paused.ok, true, String(paused.content))
    assert.equal((paused.data as { paused?: boolean }).paused, true)
    const statusPaused = await kernel.rpc.invoke('supervisor', 'status', {}) as {
      paused?: boolean
      dailyAt?: string
      runtimeControls?: { paused?: boolean; dailyAt?: string }
    }
    assert.equal(statusPaused.paused, true)
    assert.equal(statusPaused.dailyAt, '23:15')
    assert.equal(statusPaused.runtimeControls?.paused, true)

    const resumed = await tool.execute({ action: 'resume' }, execFor(workspace))
    assert.equal(resumed.ok, true, String(resumed.content))
    assert.equal((resumed.data as { paused?: boolean }).paused, false)

    const muted = await tool.execute({ action: 'mute' }, execFor(workspace))
    assert.equal(muted.ok, true, String(muted.content))
    assert.equal((muted.data as { notificationsMuted?: boolean; notificationsEnabled?: boolean }).notificationsMuted, true)
    assert.equal((muted.data as { notificationsEnabled?: boolean }).notificationsEnabled, false)

    const unmuted = await tool.execute({ action: 'unmute' }, execFor(workspace))
    assert.equal(unmuted.ok, true, String(unmuted.content))
    assert.equal((unmuted.data as { notificationsEnabled?: boolean }).notificationsEnabled, true)

    const invalid = await tool.execute({ action: 'set_daily_at', dailyAt: '25:99' }, execFor(workspace))
    assert.equal(invalid.ok, false)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('会话状态查询与停止：读取活跃运行并通过 remote-access 取消', async () => {
  const { kernel, home, workspace } = await makeKernel(async (home, workspace) => {
    await seedSession(home, workspace, 'idle-session')
    await seedSession(home, workspace, 'running-session', { inProgress: true })
  })
  try {
    let runs = [{
      runId: 'run-live-1',
      sessionId: 'running-session',
      origin: 'desktop',
      startedAt: new Date().toISOString(),
      streamingText: '正在处理任务...',
    }]
    const cancelled: string[] = []
    const provider = kernel.ctx.child(
      'remote-access',
      ['rpc:remote-access:agent.active', 'rpc:remote-access:agent.cancel'],
      'remote-access',
    )
    kernel.rpc.register(provider, 'agent.active', { execute: () => runs })
    kernel.rpc.register(provider, 'agent.cancel', {
      execute: (payload) => {
        const runId = (payload as { runId?: string } | undefined)?.runId ?? ''
        cancelled.push(runId)
        const found = runs.some((run) => run.runId === runId)
        runs = runs.filter((run) => run.runId !== runId)
        return { cancelled: found }
      },
    })

    const statusTool = toolByName(kernel, 'supervisor_session_status')
    const running = await statusTool.execute({ sessionId: 'running-session' }, execFor(workspace))
    assert.equal(running.ok, true, String(running.content))
    const runningPayload = running.data as {
      status?: string
      activeRunTrackingAvailable?: boolean
      inProgress?: boolean
      activeRuns?: Array<{ runId?: string; streamingPreview?: string }>
    }
    assert.equal(runningPayload.status, 'running')
    assert.equal(runningPayload.activeRunTrackingAvailable, true)
    assert.equal(runningPayload.inProgress, true)
    assert.equal(runningPayload.activeRuns?.[0]?.runId, 'run-live-1')
    assert.match(runningPayload.activeRuns?.[0]?.streamingPreview ?? '', /正在处理任务/u)

    const idle = await statusTool.execute({ sessionId: 'idle-session' }, execFor(workspace))
    assert.equal((idle.data as { status?: string }).status, 'idle')

    const stopTool = toolByName(kernel, 'supervisor_session_stop')
    const stopped = await stopTool.execute({ sessionId: 'running-session', reason: '疑似卡死' }, execFor(workspace))
    assert.equal(stopped.ok, true, String(stopped.content))
    const stopPayload = stopped.data as {
      ok?: boolean
      status?: string
      cancelledRunIds?: string[]
      cancelledTracked?: boolean
    }
    assert.equal(stopPayload.ok, true)
    assert.equal(stopPayload.status, 'cancelled')
    assert.deepEqual(stopPayload.cancelledRunIds, ['run-live-1'])
    assert.equal(stopPayload.cancelledTracked, false)
    assert.deepEqual(cancelled, ['run-live-1'])

    const notRunning = await stopTool.execute({ sessionId: 'idle-session' }, execFor(workspace))
    assert.equal((notRunning.data as { status?: string }).status, 'not-running')

    // 日志显示回合未结束但无活跃 run 时，状态查询仍如实标记 running。
    const afterStop = await statusTool.execute({ sessionId: 'running-session' }, execFor(workspace))
    const afterPayload = afterStop.data as { status?: string; activeRuns?: unknown[] }
    assert.equal(afterPayload.activeRuns?.length, 0)
    assert.equal(afterPayload.status, 'running')

    // 确保会话事件可读（仅用于确认测试数据未污染会话）。
    const sessions = kernel.ctx.require<SessionStore>('session')
    const events = await sessions.read('running-session')
    assert.ok(events.some((event) => event.type === SESSION_EVENT.turnStart))
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  }
})
