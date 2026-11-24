import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, promptBudget, success, type Agent } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

/** 一条工具结果：20000 个 ASCII 字符，估算约 5000 tokens。 */
const LONG_OUTPUT = 'x'.repeat(20000)

async function makeKernel(budget: Record<string, unknown>): Promise<{ kernel: Kernel; home: string }> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-budget-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: {
          // 窗口 3000、输出预留 1：提示侧预算 2999，刚好卡在长短两种工具结果之间。
          contextWindow: 3000,
          maxOutputTokens: 1,
          turns: [
            { toolCalls: [{ name: 'long_output' }] },
            { text: '完成' },
          ],
        },
      },
      {
        id: 'agent-loop',
        path: join(projectRoot, 'packages', 'agent-loop'),
        config: { maxIterations: 4, toolTimeoutMs: 5000 },
      },
      {
        id: 'context-budget',
        path: join(projectRoot, 'plugins', 'context-budget'),
        config: budget,
      },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  kernel.tools.register({
    name: 'long_output',
    description: '返回一段很长的文本',
    parameters: {},
    execute: () => success(LONG_OUTPUT),
  })
  return { kernel, home }
}

test('输出上限等于窗口时，提示预算不会被压成 0', () => {
  // 模型目录这么标的（Kimi 1M 窗口 / 1M 输出），直接相减会让任何请求都超窗。
  const budget = promptBudget({ provider: 'kimi-code', id: 'k3.1-pro', contextWindow: 1048576, maxOutputTokens: 1048576 })
  assert.equal(budget, Math.floor((1048576 - 2048) / 2))

  // 输出上限不超过窗口一半时保持原意：窗口 - 输出 - 安全余量。
  assert.equal(promptBudget({ provider: 'x', id: 'm', contextWindow: 128000, maxOutputTokens: 32000 }), 128000 - 32000 - 2048)
  assert.equal(promptBudget({ provider: 'x', id: 'm', contextWindow: 262144, maxOutputTokens: 1048576 }), Math.floor((262144 - 2048) / 2))
})

test('截断后请求落在预算内，循环正常跑完', async () => {
  const { kernel, home } = await makeKernel({ toolResultMaxChars: 100, reserveTokens: 0 })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '跑一下', cwd: home })

    assert.equal(result.stopReason, 'complete')
    assert.equal(result.text, '完成')
    // 会话日志保留完整工具结果：「模型可见 ⟺ 已记录」不被截断影响。
    const toolMessage = result.messages.find((message) => message.role === 'tool')
    assert.ok(toolMessage && toolMessage.role === 'tool')
    assert.equal(toolMessage.content.length, LONG_OUTPUT.length)
  } finally {
    await kernel.dispose()
  }
})

test('不截断时超出窗口，本轮以 CONTEXT_WINDOW_EXCEEDED 结束', async () => {
  const { kernel, home } = await makeKernel({ toolResultMaxChars: 0, reserveTokens: 0 })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '跑一下', cwd: home })

    assert.equal(result.stopReason, 'error')
    assert.equal(result.failure?.code, 'CONTEXT_WINDOW_EXCEEDED')
    assert.match(result.failure?.message ?? '', /超出可用预算/u)
  } finally {
    await kernel.dispose()
  }
})
