import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type SessionStore, type ToolDefinition, type ToolExecutionContext } from '@sigma-plus/core'
import { scanSessions } from '../src/scan.ts'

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

async function makeKernelWithWorkspace(turns: Array<{ text?: string }> = [{ text: 'ok' }]): Promise<{
  kernel: Kernel
  home: string
  workspace: string
  outside: string
}> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-supervisor-ws-'))
  const workspace = await mkdtemp(join(tmpdir(), 'sigma-supervisor-target-'))
  const outside = await mkdtemp(join(tmpdir(), 'sigma-supervisor-outside-'))
  await writeFile(join(workspace, 'hello.txt'), 'line one\nneedle line\nline three\n', 'utf8')
  await writeFile(join(workspace, '.env'), 'SECRET_VALUE=1\n', 'utf8')
  await mkdir(join(workspace, 'src'), { recursive: true })
  await writeFile(join(workspace, 'src', 'demo.ts'), 'export const needle = 42\n', 'utf8')

  const now = new Date().toISOString()
  const sessionId = 'seed-session'
  const events = [
    { seq: 1, ts: now, sessionId, type: 'session/meta', data: { id: sessionId, cwd: workspace, model: 'mock-1', provider: 'mock' } },
    { seq: 2, ts: now, sessionId, type: 'turn/start', data: { turn: 1 } },
    { seq: 3, ts: now, sessionId, type: 'message', data: { message: { role: 'user', content: '把结果写到 out.txt' } } },
    { seq: 4, ts: now, sessionId, type: 'tool/start', data: { callId: 'call-1', name: 'read', arguments: { file_path: 'C:\\secret\\a.txt', apiKey: 'secret-key' } } },
    { seq: 5, ts: now, sessionId, type: 'tool/result', data: { callId: 'call-1', name: 'read', ok: false, content: 'ENOENT: 文件不存在' } },
    { seq: 6, ts: now, sessionId, type: 'tool/start', data: { callId: 'call-2', name: 'write', arguments: { file_path: join(workspace, 'out.txt'), content: 'ok' } } },
    { seq: 7, ts: now, sessionId, type: 'tool/result', data: { callId: 'call-2', name: 'write', ok: true, content: '已写入 out.txt' } },
    { seq: 8, ts: now, sessionId, type: 'turn/end', data: { turn: 1, reason: 'complete' } },
  ]
  await mkdir(join(home, 'sessions'), { recursive: true })
  await writeFile(join(home, 'sessions', `${sessionId}.jsonl`), `${events.map((event) => JSON.stringify(event)).join('\n')}\n`, 'utf8')

  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'provider-mock', path: join(projectRoot, 'plugins', 'provider-mock'), config: { turns } },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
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
  return { kernel, home, workspace, outside }
}

test('会话事实采集工具调用轨迹并脱敏参数', async () => {
  const { kernel, home, workspace, outside } = await makeKernelWithWorkspace()
  try {
    const sessions = kernel.ctx.require<SessionStore>('session')
    const scan = await scanSessions(sessions, {
      topWorkspaces: 5,
      usageWindowDays: 1,
      historyWindowDays: 7,
      sessionIds: [],
      excludeSessionId: 'supervisor',
      lookbackHours: 24,
      maxSessions: 20,
    })
    const fact = scan.facts.find((item) => item.sessionId === 'seed-session')
    assert.ok(fact, '应采集到种子会话')
    assert.equal(fact.toolActivity?.total, 2)
    assert.equal(fact.toolActivity?.failed, 1)
    const recent = fact.toolActivity?.recent ?? []
    assert.equal(recent.length, 2)
    assert.equal(recent[0]?.name, 'read')
    assert.equal(recent[0]?.ok, false)
    assert.match(recent[0]?.args ?? '', /\[redacted\]/u)
    assert.equal(recent[1]?.name, 'write')
    assert.equal(recent[1]?.ok, true)
    assert.equal(fact.toolActivity?.failures?.[0]?.seq, 5)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    await rm(outside, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('管家只读工作区工具可列目录、读文件、grep，并拒绝越界与敏感文件', async () => {
  const { kernel, home, workspace, outside } = await makeKernelWithWorkspace()
  try {
    const list = kernel.tools.get('supervisor_workspace_list') as ToolDefinition<Record<string, unknown>> | undefined
    const read = kernel.tools.get('supervisor_workspace_read') as ToolDefinition<Record<string, unknown>> | undefined
    const grep = kernel.tools.get('supervisor_workspace_grep') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(list && read && grep)

    const listed = await list.execute({ workspace }, execFor(workspace))
    assert.equal(listed.ok, true)
    assert.match(String(listed.content), /hello\.txt/u)
    assert.match(String(listed.content), /src/u)

    const content = await read.execute({ workspace, path: 'hello.txt' }, execFor(workspace))
    assert.equal(content.ok, true)
    assert.match(String(content.content), /needle line/u)
    assert.match(String(content.content), /2: needle line/u)

    const matches = await grep.execute({ workspace, pattern: 'needle' }, execFor(workspace))
    assert.equal(matches.ok, true)
    assert.match(String(matches.content), /hello\.txt:2/u)
    assert.match(String(matches.content), /src\/demo\.ts:1/u)

    const sensitive = await read.execute({ workspace, path: '.env' }, execFor(workspace))
    assert.equal(sensitive.ok, false)
    assert.match(String(sensitive.content), /敏感文件/u)

    const escaped = await read.execute({ workspace, path: '../outside.txt' }, execFor(workspace))
    assert.equal(escaped.ok, false)

    const notAllowed = await list.execute({ workspace: outside }, execFor(outside))
    assert.equal(notAllowed.ok, false)
    assert.match(String(notAllowed.content), /不在管家可见范围/u)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    await rm(outside, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('巡检丢弃没有 evidence 的判定与记忆提案', async () => {
  const output = JSON.stringify({
    findings: [
      { sessionId: 'seed-session', severity: 'warn', category: 'unfinished', summary: '有证据的问题', evidence: ['seq 5 write ok=false'], confidence: 'high' },
      { sessionId: 'seed-session', severity: 'error', category: 'unfinished', summary: '没有证据的猜测', evidence: [], confidence: 'low' },
    ],
    uncertain: [],
    workspaces: [],
    summary: '测试',
    wakeUps: [],
    memoryProposals: [
      { op: 'add', kind: 'session-fact', workspace: 'ignored', category: 'other', severity: 'warn', summary: '无证据记忆', evidence: [], confidence: 'low' },
    ],
  })
  const { kernel, home, workspace, outside } = await makeKernelWithWorkspace([{ text: output }])
  try {
    const record = await kernel.rpc.invoke('supervisor', 'run', {}) as { ok: boolean; findings: number }
    assert.equal(record.ok, true)
    assert.equal(record.findings, 1)
    const memoryText = await readFile(join(home, 'supervisor', 'memory', 'entries.jsonl'), 'utf8').catch(() => '')
    assert.ok(!memoryText.includes('无证据记忆'))
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    await rm(outside, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('管家可给自己安排未来唤醒（用于 Operator 任务后续复核）', async () => {
  const { kernel, home, workspace, outside } = await makeKernelWithWorkspace()
  try {
    const wakeup = kernel.tools.get('supervisor_wakeup') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(wakeup)
    const result = await wakeup.execute({
      afterSeconds: 120,
      reason: '复核 App Operator 异步任务进展',
      sessionId: 'app-demo-app',
    }, execFor(workspace))
    assert.equal(result.ok, true, String(result.content))
    const state = JSON.parse(await readFile(join(home, 'supervisor', 'state.json'), 'utf8')) as {
      pendingWakeUps?: Array<{ sessionId?: string; reason?: string; at?: string }>
    }
    assert.equal(state.pendingWakeUps?.length, 1)
    assert.equal(state.pendingWakeUps?.[0]?.sessionId, 'app-demo-app')
    assert.match(state.pendingWakeUps?.[0]?.reason ?? '', /Operator/u)

    const tooSoon = await wakeup.execute({ afterSeconds: 5, reason: '太近' }, execFor(workspace))
    assert.equal(tooSoon.ok, false)
    assert.match(String(tooSoon.content), /60 秒/u)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    await rm(outside, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('管家可以按 id/sessionId/all 取消自己安排的待执行唤醒', async () => {
  const { kernel, home, workspace, outside } = await makeKernelWithWorkspace()
  try {
    const wakeup = kernel.tools.get('supervisor_wakeup') as ToolDefinition<Record<string, unknown>> | undefined
    const cancel = kernel.tools.get('supervisor_wakeup_cancel') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(wakeup && cancel)

    const first = await wakeup.execute({ afterSeconds: 120, reason: '复核 A', sessionId: 'app-a' }, execFor(workspace))
    const second = await wakeup.execute({ afterSeconds: 300, reason: '复核 B', sessionId: 'app-b' }, execFor(workspace))
    assert.equal(first.ok, true, String(first.content))
    assert.equal(second.ok, true, String(second.content))
    const firstId = (first.data as { scheduled?: { id?: string } }).scheduled?.id
    assert.ok(firstId)

    const byId = await cancel.execute({ id: firstId }, execFor(workspace))
    assert.equal(byId.ok, true, String(byId.content))
    const byIdPayload = byId.data as {
      cancelled?: Array<{ id?: string }>
      remaining?: Array<{ sessionId?: string }>
    }
    assert.equal(byIdPayload.cancelled?.length, 1)
    assert.equal(byIdPayload.cancelled?.[0]?.id, firstId)
    assert.equal(byIdPayload.remaining?.length, 1)
    assert.equal(byIdPayload.remaining?.[0]?.sessionId, 'app-b')
    const stateAfterId = JSON.parse(await readFile(join(home, 'supervisor', 'state.json'), 'utf8')) as {
      pendingWakeUps?: Array<{ sessionId?: string }>
    }
    assert.equal(stateAfterId.pendingWakeUps?.length, 1)
    assert.equal(stateAfterId.pendingWakeUps?.[0]?.sessionId, 'app-b')

    const bySession = await cancel.execute({ sessionId: 'app-b' }, execFor(workspace))
    assert.equal(bySession.ok, true, String(bySession.content))
    assert.equal((bySession.data as { remaining?: unknown[] }).remaining?.length ?? 0, 0)

    const none = await cancel.execute({ sessionId: 'app-b' }, execFor(workspace))
    assert.equal(none.ok, false)
    const empty = await cancel.execute({}, execFor(workspace))
    assert.equal(empty.ok, false)

    // 再创建两条后 all=true 全部取消。
    await wakeup.execute({ afterSeconds: 120, reason: '复核 C', sessionId: 'app-c' }, execFor(workspace))
    await wakeup.execute({ afterSeconds: 300, reason: '复核 D', sessionId: 'app-d' }, execFor(workspace))
    const cancelAll = await cancel.execute({ all: true }, execFor(workspace))
    assert.equal(cancelAll.ok, true, String(cancelAll.content))
    assert.equal((cancelAll.data as { remaining?: unknown[] }).remaining?.length ?? 0, 0)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    await rm(outside, { recursive: true, force: true }).catch(() => undefined)
  }
})
