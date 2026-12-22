import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'
import { Kernel, SESSION_EVENT, createLogger, type AgentRunResult, type SessionStore } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

interface TerminalView {
  id: string
  sessionId: string
  command: string
  origin: string
  status: string
  background: boolean
}

async function makeKernel(turns: unknown[]): Promise<{ kernel: Kernel; root: string }> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-shell-wake-'))
  const root = await mkdtemp(join(tmpdir(), 'sigma-shell-wake-ws-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'provider-mock', path: join(projectRoot, 'plugins', 'provider-mock'), config: { turns } },
      { id: 'workspace', path: join(projectRoot, 'plugins', 'workspace') },
      { id: 'tool-shell', path: join(projectRoot, 'plugins', 'tool-shell') },
      { id: 'shell-guard', path: join(projectRoot, 'plugins', 'shell-guard'), config: { preset: 'workspace' } },
      { id: 'terminal', path: join(projectRoot, 'plugins', 'terminal') },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
      {
        id: 'shell-wake',
        path: join(projectRoot, 'plugins', 'shell-wake'),
        config: { enabled: true, debounceMs: 100 },
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  kernel.ctx.require<{ setRoot(root: string): void }>('workspace').setRoot(root)
  return { kernel, root }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(100)
  }
  throw new Error('等待条件超时')
}

function shellCommand(source: string): string {
  const run = `"${process.execPath}" -e "${source}"`
  return process.platform === 'win32' ? `& ${run}` : run
}

async function sessionTexts(events: Awaited<ReturnType<SessionStore['read']>>): Promise<string[]> {
  const texts: string[] = []
  for (const event of events) {
    if (event.type !== SESSION_EVENT.message) continue
    const message = (event.data as { message?: { role?: string; content?: unknown } } | undefined)?.message
    if (!message || message.role !== 'user') continue
    if (typeof message.content === 'string') texts.push(message.content)
  }
  return texts
}

test('后台进程自然结束后自动唤醒空闲会话', async () => {
  const { kernel, root } = await makeKernel([
    {
      toolCalls: [{
        name: 'shell',
        arguments: {
          command: shellCommand("setTimeout(function () { console.log('late-wake') }, 700)"),
          waitMs: 100,
        },
      }],
    },
    { text: '后台任务已启动' },
    { text: '已处理后台完成事件' },
  ])
  try {
    const sessions = kernel.ctx.require<SessionStore>('session')
    const agent = kernel.ctx.require<{ run(options: Record<string, unknown>): Promise<AgentRunResult> }>('agent')
    const result = await agent.run({ prompt: '启动后台任务', cwd: root })
    assert.equal(result.stopReason, 'complete')

    await waitFor(async () => {
      const events = await sessions.read(result.sessionId)
      const ends = events.filter((event) => event.type === SESSION_EVENT.turnEnd)
      const lastAssistant = [...events].reverse().find((event) => {
        const message = (event.data as { message?: { role?: string; content?: unknown } } | undefined)?.message
        return event.type === SESSION_EVENT.message && message?.role === 'assistant'
      })
      const text = lastAssistant
        ? JSON.stringify(lastAssistant.data)
        : ''
      return ends.length >= 2 && text.includes('已处理后台完成事件')
    })

    const events = await sessions.read(result.sessionId)
    const starts = events.filter((event) => event.type === SESSION_EVENT.turnStart)
    assert.ok(starts.length >= 2, '后台进程结束后应开启新一轮模型回合')
    const texts = await sessionTexts(events)
    assert.ok(texts.some((text) => text.includes('[后台命令已结束]')), '唤醒提示应以宿主回执前缀开头')
    assert.ok(texts.some((text) => text.includes('late-wake')), '自然结束的完整输出应由 shell-completion 回执补充')
  } finally {
    await kernel.dispose()
  }
})

test('用户终止后台进程后自动唤醒空闲会话并告知终止原因', async () => {
  const { kernel, root } = await makeKernel([
    {
      toolCalls: [{
        name: 'shell',
        arguments: {
          command: shellCommand("setTimeout(function () {}, 15000)"),
          waitMs: 100,
        },
      }],
    },
    { text: '长时间任务运行中' },
    { text: '已处理用户终止事件' },
  ])
  try {
    const sessions = kernel.ctx.require<SessionStore>('session')
    const agent = kernel.ctx.require<{ run(options: Record<string, unknown>): Promise<AgentRunResult> }>('agent')
    const result = await agent.run({ prompt: '启动长时间后台任务', cwd: root })
    assert.equal(result.stopReason, 'complete')

    let proc: TerminalView | undefined
    await waitFor(async () => {
      const list = await kernel.rpc.invoke('terminal', 'list') as TerminalView[]
      proc = list.find((item) => item.origin === 'agent' && item.status === 'running' && item.background)
      return proc !== undefined
    })
    assert.ok(proc)
    await kernel.rpc.invoke('terminal', 'kill', { id: proc.id, sessionId: proc.sessionId })

    await waitFor(async () => {
      const events = await sessions.read(result.sessionId)
      const ends = events.filter((event) => event.type === SESSION_EVENT.turnEnd)
      const lastAssistant = [...events].reverse().find((event) => {
        const message = (event.data as { message?: { role?: string; content?: unknown } } | undefined)?.message
        return event.type === SESSION_EVENT.message && message?.role === 'assistant'
      })
      const text = lastAssistant ? JSON.stringify(lastAssistant.data) : ''
      return ends.length >= 2 && text.includes('已处理用户终止事件')
    })

    const events = await sessions.read(result.sessionId)
    const texts = await sessionTexts(events)
    assert.ok(texts.some((text) => text.includes('被用户终止')), '终止事件唤醒时应告知模型进程被用户终止')
  } finally {
    await kernel.dispose()
  }
})

test('用户中止会话后，后台进程结束不会再次唤醒会话', async () => {
  const { kernel, root } = await makeKernel([
    {
      toolCalls: [{
        name: 'shell',
        arguments: {
          command: shellCommand("setTimeout(function () {}, 15000)"),
          waitMs: 100,
        },
      }],
    },
    { text: '长时间任务运行中' },
    { text: '不应被调用' },
  ])
  try {
    const sessions = kernel.ctx.require<SessionStore>('session')
    const agent = kernel.ctx.require<{ run(options: Record<string, unknown>): Promise<AgentRunResult> }>('agent')
    const result = await agent.run({ prompt: '启动长时间后台任务', cwd: root })
    assert.equal(result.stopReason, 'complete')

    let proc: TerminalView | undefined
    await waitFor(async () => {
      const list = await kernel.rpc.invoke('terminal', 'list') as TerminalView[]
      proc = list.find((item) => item.origin === 'agent' && item.status === 'running' && item.background)
      return proc !== undefined
    })
    assert.ok(proc)

    // 模拟用户在会话中点击停止：最后一轮以 aborted 结束，同时后台进程被终止。
    const handle = await sessions.open(result.sessionId)
    await handle.append(SESSION_EVENT.turnStart, { turn: 99 })
    await handle.append(SESSION_EVENT.turnEnd, { reason: 'aborted', turn: 99 })
    const beforeKill = (await sessions.read(result.sessionId)).filter((event) => event.type === SESSION_EVENT.turnStart).length
    await kernel.rpc.invoke('terminal', 'kill', { id: proc.id, sessionId: proc.sessionId })

    await delay(600)
    const events = await sessions.read(result.sessionId)
    const starts = events.filter((event) => event.type === SESSION_EVENT.turnStart)
    assert.equal(starts.length, beforeKill, '用户中止后不应再自动开启新一轮')
    const texts = await sessionTexts(events)
    assert.ok(!texts.some((text) => text.includes('[后台命令已结束]')), '用户中止后不应注入自动唤醒提示')
  } finally {
    await kernel.dispose()
  }
})

test('用户直接在终端面板执行的命令不会触发自动唤醒', async () => {
  const { kernel, root } = await makeKernel([{ text: '不应被调用' }])
  try {
    const sessions = kernel.ctx.require<SessionStore>('session')
    const started = await kernel.rpc.invoke('terminal', 'run', {
      command: 'echo user-command',
      cwd: root,
    }) as { ok: boolean; id?: string }
    assert.equal(started.ok, true)
    await waitFor(async () => {
      const list = await kernel.rpc.invoke('terminal', 'list') as TerminalView[]
      const item = list.find((entry) => entry.id === started.id)
      return item !== undefined && item.status !== 'running'
    })
    await delay(500)
    assert.equal((await sessions.list()).length, 0)
  } finally {
    await kernel.dispose()
  }
})
