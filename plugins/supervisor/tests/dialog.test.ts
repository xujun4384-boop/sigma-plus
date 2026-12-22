import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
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
import {
  SUPERVISOR_DIALOG_SESSION_ID,
  type SupervisorChannel,
  type SupervisorChannelRegistry,
  type SupervisorInboundHandler,
} from '../src/index.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

function execFor(cwd: string): ToolExecutionContext {
  return {
    sessionId: 'supervisor-dialog-test',
    cwd,
    signal: new AbortController().signal,
    logger: silent,
    progress: () => undefined,
    emit: async (type, data) => ({
      seq: 0,
      ts: new Date().toISOString(),
      sessionId: 'supervisor-dialog-test',
      type,
      data,
    }),
  }
}

async function makeKernel(
  turns: Array<{ text?: string }>,
  model: { provider: string; model: string } = { provider: 'mock', model: 'mock-1' },
): Promise<{ kernel: Kernel; home: string }> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-supervisor-dialog-'))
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
          model,
          report: { notifyChannels: false },
        },
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  return { kernel, home }
}

function attachChannel(kernel: Kernel): { handler: SupervisorInboundHandler | undefined; dispose(): void } {
  const channels = kernel.ctx.require<SupervisorChannelRegistry>('supervisor-channels')
  const state: { handler: SupervisorInboundHandler | undefined; dispose(): void } = {
    handler: undefined,
    dispose: () => undefined,
  }
  const channel: SupervisorChannel = {
    id: 'test-channel',
    async send() {},
    onInbound(handler) {
      state.handler = handler
      return {
        dispose() {
          if (state.handler === handler) state.handler = undefined
        },
      }
    },
  }
  const registration = channels.register(channel)
  state.dispose = () => registration.dispose()
  return state
}

test('通道入站消息使用隐藏对话会话连续回复', async () => {
  const { kernel, home } = await makeKernel([
    { text: '你好，我是管家' },
    { text: '这是第二轮回复' },
  ])
  const channel = attachChannel(kernel)
  try {
    assert.ok(channel.handler, '通道应收到管家注册的入站处理器')
    const first = await channel.handler({ text: '你好，今天怎么样？', fromUserId: 'user-a' })
    assert.equal(first, '你好，我是管家\n\n——\n下次唤醒：暂无安排')
    const second = await channel.handler({ text: '再说说', fromUserId: 'user-a' })
    assert.equal(second, '这是第二轮回复\n\n——\n下次唤醒：暂无安排')

    const sessions = kernel.ctx.require<SessionStore>('session')
    const events = await sessions.read(SUPERVISOR_DIALOG_SESSION_ID)
    assert.ok(events.length > 0)
    const meta = events.find((event) => event.type === SESSION_EVENT.meta)?.data as { parentSessionId?: string } | undefined
    assert.equal(meta?.parentSessionId, 'supervisor-hidden')
    const prompts = events
      .filter((event) => event.type === SESSION_EVENT.message)
      .map((event) => (event.data as { message?: { role?: string; content?: string } }).message)
      .flatMap((message) => (message?.role === 'user' && typeof message.content === 'string' ? [message.content] : []))
    const system = events
      .filter((event) => event.type === SESSION_EVENT.message)
      .map((event) => (event.data as { message?: { role?: string; content?: string } }).message)
      .find((message) => message?.role === 'system')?.content ?? ''
    assert.ok(system.includes('没有面向用户的定时提醒'))
    assert.ok(system.includes('supervisor_inspect'))
    assert.ok(system.includes('supervisor_workspace_read'))
    assert.ok(system.includes('supervisor_operator_confirm'))
    assert.ok(system.includes('不得猜测或提前点确认'))
    assert.ok(system.includes('supervisor_wakeup'))
    assert.ok(system.includes('supervisor_wakeup_cancel'))
    assert.ok(system.includes('每轮微信回复末尾'))
    assert.ok(system.includes('本体目录'))
    assert.ok(system.includes('supervisor_usage'))
    assert.ok(system.includes('supervisor_session_send'))
    assert.ok(system.includes('supervisor_session_answer_question'))
    assert.ok(system.includes('supervisor_session_approval'))
    assert.ok(system.includes('supervisor_session_stop'))
    assert.ok(system.includes('supervisor_session_status'))
    assert.ok(system.includes('supervisor_operator_cancel'))
    assert.ok(system.includes('supervisor_memory'))
    assert.ok(system.includes('supervisor_self_control'))
    assert.ok(system.includes('pendingSessionConfirmations'))
    assert.ok(system.includes('app_start'))
    assert.ok(system.includes('诚实与无幻觉守则'))
    assert.ok(system.includes('不要猜'))
    assert.ok(!system.includes('schedule_create'))
    assert.ok(prompts.some((text) => text.includes('你好，今天怎么样？')))
    assert.ok(prompts.some((text) => text.includes('再说说')))
    assert.ok(prompts.some((text) => text.includes('"knownWorkspaces"')))
    assert.ok(kernel.tools.get('supervisor_inspect'), '对话按需查看工具应已注册')
  } finally {
    channel.dispose()
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('微信回复末尾附带最早待执行唤醒时间与原因', async () => {
  const { kernel, home } = await makeKernel([{ text: '好的，已记录' }])
  const channel = attachChannel(kernel)
  try {
    assert.ok(channel.handler)
    const wakeTool = kernel.tools.get('supervisor_wakeup') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(wakeTool, '应注册 supervisor_wakeup 工具')
    const at = new Date(Date.now() + 2 * 3600_000).toISOString()
    const scheduled = await wakeTool.execute({ at, reason: '跟进 App Operator 任务' }, execFor(home))
    assert.equal(scheduled.ok, true, String(scheduled.content))

    const reply = await channel.handler({ text: '帮我跟进一下', fromUserId: 'user-a' })
    assert.equal(typeof reply, 'string')
    assert.match(reply as string, /^好的，已记录\n\n——\n下次唤醒：/u)
    assert.match(reply as string, /跟进 App Operator 任务/u)
    assert.match(reply as string, /约 .*后/u)
    assert.doesNotMatch(reply as string, /暂无安排/u)
  } finally {
    channel.dispose()
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('模型不可用时入站消息返回错误文本且不降级', async () => {
  const { kernel, home } = await makeKernel([{ text: '不会用到' }], { provider: 'missing-provider', model: 'none' })
  const channel = attachChannel(kernel)
  try {
    assert.ok(channel.handler)
    const reply = await channel.handler({ text: '在吗', fromUserId: 'user-a' })
    assert.equal(typeof reply, 'string')
    assert.match(reply as string, /管家暂时无法回复/u)
    assert.match(reply as string, /missing-provider/u)
    assert.match(reply as string, /下次唤醒：暂无安排/u)
    const status = await kernel.rpc.invoke('supervisor', 'status', {}) as {
      activity?: unknown
      lastFailure?: { kind?: string; message?: string }
    }
    assert.equal(status.activity ?? null, null)
    assert.equal(status.lastFailure?.kind, 'dialog')
    assert.match(status.lastFailure?.message ?? '', /missing-provider/u)
  } finally {
    channel.dispose()
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})
