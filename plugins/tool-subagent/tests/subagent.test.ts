import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type LoopHooks,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@sigma-plus/core'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

interface KernelOptions {
  turns: unknown[]
  subagent?: Record<string, unknown>
}

async function makeKernel(options: KernelOptions): Promise<Kernel> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-subagent-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(process.cwd(), 'plugins', 'provider-mock'),
        config: { turns: options.turns },
      },
      {
        id: 'agent-loop',
        path: join(process.cwd(), 'packages', 'agent-loop'),
        config: { maxIterations: 2 },
      },
      {
        id: 'tool-subagent',
        path: join(process.cwd(), 'plugins', 'tool-subagent'),
        ...(options.subagent ? { config: options.subagent } : {}),
      },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({
    projectRoot: process.cwd(),
    profilePath,
    homeDir: home,
    logger,
  })
  await kernel.load()
  return kernel
}

function subagentTool(kernel: Kernel): ToolDefinition<Record<string, unknown>> {
  const tool = kernel.tools.get('subagent')
  assert.ok(tool, '应注册 subagent 工具')
  return tool as unknown as ToolDefinition<Record<string, unknown>>
}

function execFor(
  cwd: string,
  extras: Partial<ToolExecutionContext> = {},
): ToolExecutionContext {
  return {
    sessionId: 'parent',
    cwd,
    signal: new AbortController().signal,
    logger,
    callId: 'call-1',
    progress: () => undefined,
    emit: () => Promise.reject(new Error('测试不应写会话事件')),
    ...extras,
  }
}

test('批量任务在独立会话里执行，结果汇总回父级', async () => {
  const kernel = await makeKernel({
    turns: [{ text: '子任务结果' }],
    subagent: { maxConcurrent: 1 },
  })

  try {
    const cwd = await mkdtemp(join(tmpdir(), 'sigma-subagent-cwd-'))
    const result = await subagentTool(kernel).execute(
      { tasks: [{ prompt: '统计 src 下的文件数' }, { prompt: '检查依赖' }] },
      execFor(cwd),
    )

    assert.equal(result.ok, true)
    assert.match(result.content, /2\/2 成功/u)
    assert.match(result.content, /任务 1/u)
    assert.match(result.content, /任务 2/u)

    const data = result.data as { subagentBatch?: Array<{ sessionId?: string }> } | undefined
    assert.equal(data?.subagentBatch?.length, 2)
    for (const item of data?.subagentBatch ?? []) {
      assert.ok(item.sessionId, '应返回子会话 id')
      const events = await kernel.sessions.read(item.sessionId as string)
      assert.ok(events.length > 0, '子会话应有独立日志')
      assert.notEqual(item.sessionId, 'parent')
    }
  } finally {
    await kernel.dispose()
  }
})

test('父级已取消时子任务不会正常完成', async () => {
  const kernel = await makeKernel({ turns: [{ text: '不该执行' }] })

  try {
    const cwd = await mkdtemp(join(tmpdir(), 'sigma-subagent-cwd-'))
    const controller = new AbortController()
    controller.abort()

    const result = await subagentTool(kernel).execute(
      { tasks: [{ prompt: '做点什么' }] },
      execFor(cwd, { signal: controller.signal }),
    )

    assert.equal(result.ok, true)
    assert.match(result.content, /aborted|取消/u)
  } finally {
    await kernel.dispose()
  }
})

test('空 tasks 被拒绝', async () => {
  const kernel = await makeKernel({ turns: [{ text: '不该执行' }] })

  try {
    const cwd = await mkdtemp(join(tmpdir(), 'sigma-subagent-cwd-'))
    const result = await subagentTool(kernel).execute({ tasks: [] }, execFor(cwd))

    assert.equal(result.ok, false)
    assert.match(result.content, /tasks 不能为空/u)
  } finally {
    await kernel.dispose()
  }
})

test('超过委派深度上限时直接拒绝', async () => {
  const kernel = await makeKernel({ turns: [{ text: '不该执行' }], subagent: { maxDepth: 1 } })

  try {
    const cwd = await mkdtemp(join(tmpdir(), 'sigma-subagent-cwd-'))
    const result = await subagentTool(kernel).execute(
      { tasks: [{ prompt: '再委派一层' }] },
      execFor(cwd, { depth: 1 }),
    )

    assert.equal(result.ok, false)
    assert.match(result.content, /委派深度/u)
  } finally {
    await kernel.dispose()
  }
})

test('async 模式下父级收尾会等待子任务结果', async () => {
  const kernel = await makeKernel({
    turns: [{ text: '后台结果' }],
    subagent: { mode: 'async' },
  })

  try {
    const cwd = await mkdtemp(join(tmpdir(), 'sigma-subagent-cwd-'))
    const result = await subagentTool(kernel).execute(
      { tasks: [{ prompt: '后台跑一个任务', label: '后台任务' }] },
      execFor(cwd),
    )
    assert.equal(result.ok, true)
    assert.match(result.content, /后台子任务/u)

    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    const injected = await hooks.applyBeforeFinish?.({
      sessionId: 'parent',
      cwd,
      turn: 1,
      messages: [],
      logger,
    })
    assert.ok(injected && injected.length > 0, '收尾时应注入子任务结果')
    assert.match(String(injected[0]?.content), /后台结果|后台任务/u)
    assert.deepEqual(injected[0]?.source, { kind: 'subagent-results' })
  } finally {
    await kernel.dispose()
  }
})
