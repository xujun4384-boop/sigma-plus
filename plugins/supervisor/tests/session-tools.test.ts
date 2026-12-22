import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  SESSION_EVENT,
  createLogger,
  type LoopHooks,
  type SessionStore,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@sigma-plus/core'
import { SUPERVISOR_SYSTEM_PROMPT } from '../src/judge.ts'
import { SUPERVISOR_SESSION_TOOLS, SUPERVISOR_WAKEUP_SESSION_TOOLS } from '../src/session-tools.ts'
import { scanSessions } from '../src/scan.ts'
import { isSelfWorkspacePath } from '../src/self-guard.ts'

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

async function seedSession(
  home: string,
  workspace: string,
  sessionId: string,
  options: { inProgress?: boolean; parentSessionId?: string; reasoning?: string } = {},
): Promise<void> {
  const now = new Date().toISOString()
  const events: Array<Record<string, unknown>> = [
    {
      seq: 1,
      ts: now,
      sessionId,
      type: 'session/meta',
      data: {
        id: sessionId,
        cwd: workspace,
        model: 'mock-1',
        provider: 'mock',
        ...(options.parentSessionId ? { parentSessionId: options.parentSessionId } : {}),
      },
    },
    { seq: 2, ts: now, sessionId, type: 'message', data: { message: { role: 'user', content: '请整理报告' } } },
    {
      seq: 3,
      ts: now,
      sessionId,
      type: 'turn/start',
      data: { model: 'mock-1', provider: 'mock', ...(options.reasoning ? { reasoning: options.reasoning } : {}) },
    },
  ]
  if (!options.inProgress) {
    events.push({ seq: 4, ts: now, sessionId, type: 'turn/end', data: { reason: 'complete' } })
  }
  await mkdir(join(home, 'sessions'), { recursive: true })
  await writeFile(
    join(home, 'sessions', `${sessionId}.jsonl`),
    `${events.map((event) => JSON.stringify(event)).join('\n')}\n`,
    'utf8',
  )
}

async function makeKernel(
  turns: Array<Record<string, unknown>>,
  setup?: (home: string, workspace: string) => Promise<void>,
): Promise<{ kernel: Kernel; home: string; workspace: string }> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-supervisor-session-'))
  const workspace = await mkdtemp(join(tmpdir(), 'sigma-supervisor-session-ws-'))
  if (setup) await setup(home, workspace)
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'provider-mock', path: join(repoRoot, 'plugins', 'provider-mock'), config: { turns } },
      { id: 'agent-loop', path: join(repoRoot, 'packages', 'agent-loop') },
      { id: 'tool-ask-user', path: join(repoRoot, 'plugins', 'tool-ask-user') },
      {
        id: 'supervisor',
        path: join(repoRoot, 'plugins', 'supervisor'),
        config: {
          enabled: true,
          dailyAt: '22:00',
          model: { provider: 'mock', model: 'mock-1', reasoning: 'low' },
          report: { notifyChannels: false },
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

test('管家可向已有普通会话发送消息续跑，沿用原路由并标记为 [管家]', async () => {
  const { kernel, home, workspace } = await makeKernel([{ text: '已完成续跑任务' }], async (home, workspace) => {
    await seedSession(home, workspace, 'target-session', { reasoning: 'low' })
  })
  try {
    const tool = toolByName(kernel, 'supervisor_session_send')
    const result = await tool.execute({
      sessionId: 'target-session',
      message: '请继续把剩余部分完成',
      timeoutMs: 5000,
    }, execFor(workspace))
    assert.equal(result.ok, true, String(result.content))
    const payload = result.data as {
      ok?: boolean
      status?: string
      reply?: string
      route?: { provider?: string; model?: string; reasoning?: string }
    }
    assert.equal(payload.ok, true)
    assert.equal(payload.status, 'completed')
    assert.match(payload.reply ?? '', /已完成续跑任务/u)
    assert.deepEqual(payload.route, { provider: 'mock', model: 'mock-1', reasoning: 'low' })

    const sessions = kernel.ctx.require<SessionStore>('session')
    const events = await sessions.read('target-session')
    const userTexts = events
      .filter((event) => event.type === SESSION_EVENT.message)
      .map((event) => (event.data as { message?: { role?: string; content?: unknown } }).message)
      .filter((message) => message?.role === 'user')
      .map((message) => (typeof message?.content === 'string' ? message.content : ''))
    assert.ok(userTexts.some((text) => text.startsWith('[管家] 请继续把剩余部分完成')))
    const turnStarts = events.filter((event) => event.type === SESSION_EVENT.turnStart)
    const lastTurn = turnStarts[turnStarts.length - 1]?.data as { provider?: string; model?: string; reasoning?: string }
    assert.equal(lastTurn?.provider, 'mock')
    assert.equal(lastTurn?.model, 'mock-1')
    assert.equal(lastTurn?.reasoning, 'low')

    // 管家发送的消息按宿主注入处理，不计入工作区用户对话轮数 / recentUserMessages。
    const scan = await scanSessions(sessions, {
      topWorkspaces: 5,
      usageWindowDays: 1,
      historyWindowDays: 7,
      sessionIds: [],
      excludeSessionId: 'supervisor',
      lookbackHours: 24,
      maxSessions: 20,
    })
    const fact = scan.facts.find((item) => item.sessionId === 'target-session')
    assert.ok(fact)
    assert.ok(!(fact.recentUserMessages ?? []).some((text) => text.includes('[管家]')))
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('目标会话等待提问时返回 awaiting-question，用户确认后才回答并继续等待结果', async () => {
  const { kernel, home, workspace } = await makeKernel([
    {
      toolCalls: [{
        name: 'ask_user_question',
        arguments: {
          questions: [{
            id: 'q1',
            question: '要生成哪种格式？',
            options: [{ label: 'PPT' }, { label: 'PDF' }],
          }],
        },
      }],
    },
    { text: '好的，按 PPT 生成完成' },
  ], async (home, workspace) => {
    await seedSession(home, workspace, 'target-session')
  })
  try {
    const sendTool = toolByName(kernel, 'supervisor_session_send')
    const answerTool = toolByName(kernel, 'supervisor_session_answer_question')
    const sent = await sendTool.execute({
      sessionId: 'target-session',
      message: '请生成汇报材料',
      timeoutMs: 5000,
    }, execFor(workspace))
    assert.equal(sent.ok, true, String(sent.content))
    const sentPayload = sent.data as {
      status?: string
      pending?: Array<{ kind?: string; requestId?: string; questions?: Array<{ id?: string; question?: string }> }>
    }
    assert.equal(sentPayload.status, 'awaiting-question')
    assert.equal(sentPayload.pending?.length, 1)
    assert.equal(sentPayload.pending?.[0]?.kind, 'question')
    const requestId = sentPayload.pending?.[0]?.requestId
    assert.ok(requestId)
    assert.match(sentPayload.pending?.[0]?.questions?.[0]?.question ?? '', /哪种格式/u)

    const state = JSON.parse(await readFile(join(home, 'supervisor', 'state.json'), 'utf8')) as {
      pendingSessionConfirmations?: Array<{ kind?: string; requestId?: string }>
    }
    assert.equal(state.pendingSessionConfirmations?.length, 1)
    assert.equal(state.pendingSessionConfirmations?.[0]?.requestId, requestId)
    const status = await kernel.rpc.invoke('supervisor', 'status', {}) as {
      pendingSessionConfirmations?: unknown[]
    }
    assert.equal(status.pendingSessionConfirmations?.length, 1)

    // 不存在的提问请求不能被回答。
    const unrecorded = await answerTool.execute({
      sessionId: 'target-session',
      requestId: 'missing-request',
      answers: [{ id: 'q1', selected: ['PPT'] }],
    }, execFor(workspace))
    const unrecordedPayload = unrecorded.data as { ok?: boolean; status?: string }
    assert.equal(unrecordedPayload.ok, false)
    assert.equal(unrecordedPayload.status, 'not-pending')

    const answered = await answerTool.execute({
      sessionId: 'target-session',
      requestId,
      answers: [{ id: 'q1', selected: ['PPT'] }],
      timeoutMs: 5000,
    }, execFor(workspace))
    assert.equal(answered.ok, true, String(answered.content))
    const answeredPayload = answered.data as { ok?: boolean; status?: string; reply?: string; answered?: boolean }
    assert.equal(answeredPayload.answered, true)
    assert.equal(answeredPayload.status, 'completed')
    assert.match(answeredPayload.reply ?? '', /按 PPT 生成完成/u)

    const stateAfter = JSON.parse(await readFile(join(home, 'supervisor', 'state.json'), 'utf8')) as {
      pendingSessionConfirmations?: unknown[]
    }
    assert.equal(stateAfter.pendingSessionConfirmations?.length ?? 0, 0)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('会话运行中返回 busy，隐藏/子代理会话不可操作', async () => {
  const { kernel, home, workspace } = await makeKernel([{ text: '不应使用' }], async (home, workspace) => {
    await seedSession(home, workspace, 'busy-session', { inProgress: true })
    await seedSession(home, workspace, 'child-session', { parentSessionId: 'parent-session' })
  })
  try {
    const sendTool = toolByName(kernel, 'supervisor_session_send')

    const before = (await kernel.ctx.require<SessionStore>('session').read('busy-session')).length
    const busy = await sendTool.execute({
      sessionId: 'busy-session',
      message: '继续',
      timeoutMs: 2000,
    }, execFor(workspace))
    const busyPayload = busy.data as { ok?: boolean; status?: string }
    assert.equal(busyPayload.ok, false)
    assert.equal(busyPayload.status, 'busy')
    const after = (await kernel.ctx.require<SessionStore>('session').read('busy-session')).length
    assert.equal(after, before)

    const child = await sendTool.execute({
      sessionId: 'child-session',
      message: '继续',
      timeoutMs: 2000,
    }, execFor(workspace))
    assert.equal(child.ok, false)
    assert.match(String(child.content), /隐藏会话|子代理/u)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('审批需先查看登记，用户确认后才结算并清理待确认', async () => {
  const { kernel, home, workspace } = await makeKernel([{ text: 'ok' }], async (home, workspace) => {
    await seedSession(home, workspace, 'target-session')
  })
  try {
    const pendingTool = toolByName(kernel, 'supervisor_session_pending')
    const approvalTool = toolByName(kernel, 'supervisor_session_approval')
    const approvalPromise = kernel.approval.request({
      title: '执行命令需要批准',
      detail: 'rm -rf tmp',
      reason: '工作区外命令',
      sessionId: 'target-session',
      timeoutMs: 30_000,
    })
    const pendingApprovalId = kernel.approval.pending().find((request) => request.sessionId === 'target-session')?.id
    assert.ok(pendingApprovalId)

    // 审批真实存在但尚未上报登记时，不能直接确认。
    const noRecord = await approvalTool.execute({
      sessionId: 'target-session',
      requestId: pendingApprovalId,
      allow: true,
    }, execFor(workspace))
    const noRecordPayload = noRecord.data as { ok?: boolean; status?: string }
    assert.equal(noRecordPayload.ok, false)
    assert.equal(noRecordPayload.status, 'confirmation-failed')

    const listed = await pendingTool.execute({ sessionId: 'target-session' }, execFor(workspace))
    assert.equal(listed.ok, true, String(listed.content))
    const listedPayload = listed.data as {
      pending?: Array<{ kind?: string; requestId?: string; approval?: { title?: string; reason?: string } }>
    }
    assert.equal(listedPayload.pending?.length, 1)
    assert.equal(listedPayload.pending?.[0]?.kind, 'approval')
    assert.equal(listedPayload.pending?.[0]?.approval?.title, '执行命令需要批准')
    const requestId = listedPayload.pending?.[0]?.requestId
    assert.ok(requestId)
    assert.equal(requestId, pendingApprovalId)

    const statusBefore = await kernel.rpc.invoke('supervisor', 'status', {}) as {
      pendingSessionConfirmations?: unknown[]
    }
    assert.equal(statusBefore.pendingSessionConfirmations?.length, 1)

    const approved = await approvalTool.execute({
      sessionId: 'target-session',
      requestId,
      allow: true,
    }, execFor(workspace))
    assert.equal(approved.ok, true, String(approved.content))
    const approvedPayload = approved.data as { ok?: boolean; status?: string; allowed?: boolean }
    assert.equal(approvedPayload.ok, true)
    assert.equal(approvedPayload.status, 'settled')
    assert.equal(approvedPayload.allowed, true)
    assert.equal(await approvalPromise, 'allowed-once')

    const statusAfter = await kernel.rpc.invoke('supervisor', 'status', {}) as {
      pendingSessionConfirmations?: unknown[]
    }
    assert.equal(statusAfter.pendingSessionConfirmations?.length ?? 0, 0)

    // 用户在界面自己处理掉审批后，管家状态里的待确认项也应自动清理。
    const second = kernel.approval.request({
      title: '界面直接确认的审批',
      sessionId: 'target-session',
      timeoutMs: 30_000,
    })
    const secondId = kernel.approval.pending().find((request) => request.sessionId === 'target-session')?.id
    assert.ok(secondId)
    await pendingTool.execute({ sessionId: 'target-session' }, execFor(workspace))
    const statusListed = await kernel.rpc.invoke('supervisor', 'status', {}) as {
      pendingSessionConfirmations?: unknown[]
    }
    assert.equal(statusListed.pendingSessionConfirmations?.length, 1)
    kernel.approval.settle(secondId, 'rejected')
    assert.equal(await second, 'rejected')
    const statusPruned = await kernel.rpc.invoke('supervisor', 'status', {}) as {
      pendingSessionConfirmations?: unknown[]
    }
    assert.equal(statusPruned.pendingSessionConfirmations?.length ?? 0, 0)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('提示词区分日常只读巡检与自主唤醒会话控制，且唤醒不开放代答/代审批', () => {
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('只读'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('wakeReason'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_session_send'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_session_pending'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_session_stop'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_session_status'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_operator_cancel'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_memory'))
  assert.ok(!SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_session_answer_question'))
  assert.ok(!SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_session_approval'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('本体目录'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_wakeup_cancel'))
  assert.deepEqual([...SUPERVISOR_SESSION_TOOLS], [
    'supervisor_session_send',
    'supervisor_session_pending',
    'supervisor_session_answer_question',
    'supervisor_session_approval',
    'supervisor_session_stop',
    'supervisor_session_status',
  ])
  assert.deepEqual([...SUPERVISOR_WAKEUP_SESSION_TOOLS], [
    'supervisor_session_send',
    'supervisor_session_pending',
    'supervisor_session_stop',
  ])
})

test('本体目录保护：拒绝控制本体目录及带自身标签目录的会话与定时任务投递', async () => {
  let taggedDir = ''
  const { kernel, home, workspace } = await makeKernel([{ text: '不应被调用' }], async (home, workspace) => {
    taggedDir = await mkdtemp(join(tmpdir(), 'sigma-self-tagged-'))
    await writeFile(join(taggedDir, '.sigma-plus-self.json'), '{}\n', 'utf8')
    await seedSession(home, taggedDir, 'tagged-session')
    await seedSession(home, repoRoot, 'self-root-session')
    await seedSession(home, workspace, 'normal-session')
  })
  try {
    assert.equal(isSelfWorkspacePath(taggedDir, join(tmpdir(), 'unrelated-root')), true)
    assert.equal(isSelfWorkspacePath(workspace, repoRoot), false)

    const sendTool = toolByName(kernel, 'supervisor_session_send')
    const tagged = await sendTool.execute({ sessionId: 'tagged-session', message: '继续', timeoutMs: 1000 }, execFor(workspace))
    assert.equal(tagged.ok, false)
    assert.match(String(tagged.content), /本体目录/u)
    const selfRoot = await sendTool.execute({ sessionId: 'self-root-session', message: '继续', timeoutMs: 1000 }, execFor(workspace))
    assert.equal(selfRoot.ok, false)
    assert.match(String(selfRoot.content), /本体目录/u)

    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    const baseCall = {
      sessionId: 'supervisor',
      cwd: home,
      turn: 0,
      callId: 'call-1',
      logger: silent,
    }
    const future = new Date(Date.now() + 3600_000).toISOString()
    const sessionTarget = await hooks.checkToolCall({
      ...baseCall,
      name: 'schedule_create',
      arguments: {
        title: '本体任务',
        prompt: '继续改本体',
        kind: 'at',
        at: future,
        target_kind: 'session',
        session_id: 'self-root-session',
      },
    })
    assert.ok(sessionTarget)
    assert.match(sessionTarget.reason, /本体目录/u)

    const newTarget = await hooks.checkToolCall({
      ...baseCall,
      name: 'schedule_create',
      arguments: {
        title: '本体新会话',
        prompt: '继续改本体',
        kind: 'at',
        at: future,
        target_kind: 'new_once',
        cwd: taggedDir,
      },
    })
    assert.ok(newTarget)
    assert.match(newTarget.reason, /本体目录/u)

    const normalTarget = await hooks.checkToolCall({
      ...baseCall,
      name: 'schedule_create',
      arguments: {
        title: '普通任务',
        prompt: '继续普通任务',
        kind: 'at',
        at: future,
        target_kind: 'new_once',
        cwd: workspace,
      },
    })
    assert.equal(normalTarget, undefined)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    if (taggedDir) await rm(taggedDir, { recursive: true, force: true }).catch(() => undefined)
  }
})
