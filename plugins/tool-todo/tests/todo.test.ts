import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type SessionStore,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolRegistry,
} from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

interface Todo {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
}

interface TodoSnapshot {
  todos: Todo[]
  counts: { pending: number; inProgress: number; completed: number }
}

async function makeKernel(home?: string): Promise<{ kernel: Kernel; home: string }> {
  const projectRoot = process.cwd()
  const homeDir = home ?? await mkdtemp(join(tmpdir(), 'sigma-todo-'))
  const profilePath = join(homeDir, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{ id: 'tool-todo', path: join(projectRoot, 'plugins', 'tool-todo') }],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir, logger: silent })
  await kernel.load()
  return { kernel, home: homeDir }
}

/** 用真实的会话日志作为工具事件落点；这样能验证“模型看到的⟺日志里有的”。 */
async function ensureSession(kernel: Kernel, sessionId: string): Promise<void> {
  const sessions = kernel.ctx.require<SessionStore>('session')
  await sessions.create({ id: sessionId, cwd: process.cwd() })
}

function execFor(kernel: Kernel, sessionId: string): ToolExecutionContext {
  const sessions = kernel.ctx.require<SessionStore>('session')
  return {
    sessionId,
    cwd: process.cwd(),
    signal: new AbortController().signal,
    logger: silent,
    progress: () => undefined,
    emit: async (type, data) => {
      const handle = await sessions.open(sessionId)
      return handle.append(type, data)
    },
  }
}

function todoTool(kernel: Kernel): ToolDefinition<{ todos: Todo[] }> {
  const tools = kernel.ctx.require<ToolRegistry>('tools')
  const tool = tools.get('todo_write')
  assert.ok(tool, 'todo_write 应已注册')
  return tool as unknown as ToolDefinition<{ todos: Todo[] }>
}

async function snapshot(kernel: Kernel, sessionId: string): Promise<TodoSnapshot> {
  return await kernel.rpc.invoke('tool-todo', 'snapshot', { sessionId }) as TodoSnapshot
}

test('todo_write 写入列表后可通过 RPC 读取', async () => {
  const { kernel } = await makeKernel()
  try {
    await ensureSession(kernel, 's1')
    const result = await todoTool(kernel).execute({
      todos: [
        { content: '读代码', status: 'completed' },
        { content: '写实现', status: 'in_progress' },
        { content: '跑测试', status: 'pending' },
      ],
    }, execFor(kernel, 's1'))
    assert.equal(result.ok, true)

    const view = await snapshot(kernel, 's1')
    assert.equal(view.todos.length, 3)
    assert.deepEqual(view.counts, { pending: 1, inProgress: 1, completed: 1 })
  } finally {
    await kernel.dispose()
  }
})

test('界面改状态会写回会话日志，且同一会话只有一个进行中', async () => {
  const { kernel } = await makeKernel()
  try {
    await ensureSession(kernel, 's1')
    await todoTool(kernel).execute({
      todos: [
        { content: 'A', status: 'in_progress' },
        { content: 'B', status: 'pending' },
      ],
    }, execFor(kernel, 's1'))

    const updated = await kernel.rpc.invoke('tool-todo', 'setStatus', {
      sessionId: 's1',
      content: 'B',
      status: 'in_progress',
    }) as TodoSnapshot
    assert.equal(updated.todos.find((todo) => todo.content === 'B')?.status, 'in_progress')
    assert.equal(updated.todos.find((todo) => todo.content === 'A')?.status, 'pending')

    const sessions = kernel.ctx.require<SessionStore>('session')
    const events = await sessions.read('s1')
    const writes = events.filter((event) => event.type === 'todo/write')
    assert.equal(writes.length, 2)
    assert.equal((writes.at(-1)?.data as { source?: string }).source, 'ui')
  } finally {
    await kernel.dispose()
  }
})

test('会话按 id 隔离，且重启后从日志恢复', async () => {
  const first = await makeKernel()
  try {
    await ensureSession(first.kernel, 's1')
    await ensureSession(first.kernel, 's2')
    await todoTool(first.kernel).execute({
      todos: [{ content: '重启后还在', status: 'pending' }],
    }, execFor(first.kernel, 's1'))
    await todoTool(first.kernel).execute({
      todos: [{ content: '别的会话', status: 'completed' }],
    }, execFor(first.kernel, 's2'))

    const second = await snapshot(first.kernel, 's2')
    assert.equal(second.todos[0]?.content, '别的会话')
  } finally {
    await first.kernel.dispose()
  }

  const restarted = await makeKernel(first.home)
  try {
    const view = await snapshot(restarted.kernel, 's1')
    assert.deepEqual(view.todos, [{ content: '重启后还在', status: 'pending' }])
    assert.deepEqual(view.counts, { pending: 1, inProgress: 0, completed: 0 })
  } finally {
    await restarted.kernel.dispose()
  }
})

test('改状态时拒绝未知任务与非法状态', async () => {
  const { kernel } = await makeKernel()
  try {
    await ensureSession(kernel, 's1')
    await todoTool(kernel).execute({
      todos: [{ content: 'A', status: 'pending' }],
    }, execFor(kernel, 's1'))

    await assert.rejects(
      kernel.rpc.invoke('tool-todo', 'setStatus', { sessionId: 's1', content: 'X', status: 'completed' }),
      /任务不存在/u,
    )
    await assert.rejects(
      kernel.rpc.invoke('tool-todo', 'setStatus', { sessionId: 's1', content: 'A', status: 'done' }),
      /不合法|非法/u,
    )
  } finally {
    await kernel.dispose()
  }
})
