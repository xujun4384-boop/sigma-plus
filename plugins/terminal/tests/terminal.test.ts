import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

interface TerminalSessionView {
  id: string
  command: string
  origin: string
  status: string
  exitCode: number | null
}

async function makeKernel(guardConfig: Record<string, unknown>): Promise<{ kernel: Kernel; root: string }> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-terminal-'))
  const root = await mkdtemp(join(tmpdir(), 'sigma-terminal-ws-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'workspace', path: join(projectRoot, 'plugins', 'workspace') },
      { id: 'tool-shell', path: join(projectRoot, 'plugins', 'tool-shell') },
      { id: 'shell-guard', path: join(projectRoot, 'plugins', 'shell-guard'), config: guardConfig },
      { id: 'terminal', path: join(projectRoot, 'plugins', 'terminal') },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  kernel.ctx.require<{ setRoot(root: string): void }>('workspace').setRoot(root)
  return { kernel, root }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitDone(kernel: Kernel, id: string): Promise<TerminalSessionView | undefined> {
  for (let index = 0; index < 60; index += 1) {
    const list = await kernel.rpc.invoke('terminal', 'list') as TerminalSessionView[]
    const session = list.find((item) => item.id === id)
    if (session && session.status !== 'running') return session
    await delay(100)
  }
  return undefined
}

test('用户命令进入终端视图，输出可回读', async () => {
  const { kernel, root } = await makeKernel({ preset: 'workspace' })
  try {
    const started = await kernel.rpc.invoke('terminal', 'run', {
      command: 'echo hello-terminal',
      cwd: root,
    }) as { ok: boolean; id?: string }
    assert.equal(started.ok, true)
    assert.ok(started.id)

    const session = await waitDone(kernel, started.id as string)
    assert.ok(session, '命令应在超时前结束')
    assert.equal(session?.origin, 'user')
    assert.equal(session?.status, 'done')

    const snapshot = await kernel.rpc.invoke('terminal', 'snapshot', { id: started.id }) as {
      output: string
      session: TerminalSessionView
    }
    assert.match(snapshot.output, /hello-terminal/u)
  } finally {
    await kernel.dispose()
  }
})

test('模型通过 shell 工具执行的命令同样进入终端视图', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-terminal-agent-'))
  const root = await mkdtemp(join(tmpdir(), 'sigma-terminal-agent-ws-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: {
          turns: [
            { toolCalls: [{ name: 'shell', arguments: { command: 'echo agent-echo', waitMs: 5000 } }] },
            { text: '完成' },
          ],
        },
      },
      { id: 'workspace', path: join(projectRoot, 'plugins', 'workspace') },
      { id: 'tool-shell', path: join(projectRoot, 'plugins', 'tool-shell') },
      { id: 'shell-guard', path: join(projectRoot, 'plugins', 'shell-guard'), config: { preset: 'workspace' } },
      { id: 'terminal', path: join(projectRoot, 'plugins', 'terminal') },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  kernel.ctx.require<{ setRoot(root: string): void }>('workspace').setRoot(root)

  try {
    const agent = kernel.ctx.require<{ run(options: Record<string, unknown>): Promise<{ stopReason: string }> }>('agent')
    const result = await agent.run({ prompt: '执行命令', cwd: root })
    assert.equal(result.stopReason, 'complete')

    const list = await kernel.rpc.invoke('terminal', 'list') as TerminalSessionView[]
    const session = list.find((item) => item.command.includes('agent-echo'))
    assert.ok(session, `终端里应出现模型命令: ${JSON.stringify(list)}`)
    assert.equal(session?.origin, 'agent')

    const snapshot = await kernel.rpc.invoke('terminal', 'snapshot', { id: session?.id }) as { output: string }
    assert.match(snapshot.output, /agent-echo/u)
  } finally {
    await kernel.dispose()
  }
})

test('越界目录在 approval=never 下被拒绝，且不会创建终端会话', async () => {
  const { kernel, root } = await makeKernel({ preset: 'workspace', approval: 'never' })
  try {
    const result = await kernel.rpc.invoke('terminal', 'run', {
      command: 'echo blocked',
      cwd: join(root, '..', 'outside'),
    }) as { ok: boolean; content: string }
    assert.equal(result.ok, false)
    assert.match(result.content, /拒绝/u)

    const list = await kernel.rpc.invoke('terminal', 'list') as TerminalSessionView[]
    assert.equal(list.length, 0)
  } finally {
    await kernel.dispose()
  }
})

test('clear 只清理已结束的会话', async () => {
  const { kernel, root } = await makeKernel({ preset: 'workspace' })
  try {
    const started = await kernel.rpc.invoke('terminal', 'run', {
      command: 'echo done',
      cwd: root,
    }) as { id: string }
    await waitDone(kernel, started.id)
    await kernel.rpc.invoke('terminal', 'clear')
    const list = await kernel.rpc.invoke('terminal', 'list') as TerminalSessionView[]
    assert.equal(list.length, 0)
  } finally {
    await kernel.dispose()
  }
})
