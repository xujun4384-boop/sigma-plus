import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, httpFailure, promptBudget, success, trimHistoryImages, type Agent, type LlmMessage } from '@sigma-plus/core'
import { createBudgetHook } from '../src/index.ts'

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

function imageMessage(index: number, count = 1): LlmMessage {
  return {
    role: 'user',
    content: `[工具 read 返回的 ${count} 张图片]`,
    images: Array.from({ length: count }, (_, offset) => ({
      mediaType: 'image/png',
      ref: `image-${index}-${offset}.png`,
    })),
  }
}

test('历史图片按数量裁剪：保留最新，旧图换成可重读占位', () => {
  const messages: LlmMessage[] = [
    { role: 'user', content: '开始' },
    ...Array.from({ length: 13 }, (_, index) => imageMessage(index + 1)),
    { role: 'assistant', content: [{ type: 'text', text: '继续' }] },
  ]
  const trimmed = trimHistoryImages(messages, { requestImageMaxCount: 8 })

  assert.equal(trimmed.dropped, 5)
  const kept = trimmed.messages.flatMap(message => (
    message.role === 'user' && message.images ? message.images : []
  ))
  assert.equal(kept.length, 8)
  assert.deepEqual(kept.map(image => image.ref), [
    'image-6-0.png', 'image-7-0.png', 'image-8-0.png', 'image-9-0.png',
    'image-10-0.png', 'image-11-0.png', 'image-12-0.png', 'image-13-0.png',
  ])
  const dropped = trimmed.messages[1]
  assert.ok(dropped && dropped.role === 'user')
  assert.equal(dropped.images, undefined)
  assert.match(dropped.content, /已省略/u)
  // 无图消息保持原样，输入不被修改。
  assert.equal(trimmed.messages[0]?.content, '开始')
  assert.equal(messages[1]?.role === 'user' && messages[1].images?.length, 1)
})

test('单条消息多图时只保留最新的若干张', () => {
  const messages: LlmMessage[] = [imageMessage(1, 5)]
  const trimmed = trimHistoryImages(messages, { requestImageMaxCount: 2 })
  assert.equal(trimmed.dropped, 3)
  const kept = trimmed.messages[0]
  assert.ok(kept && kept.role === 'user')
  assert.deepEqual(kept.images?.map(image => image.ref), ['image-1-3.png', 'image-1-4.png'])
})

test('预算钩子在请求前裁剪图片，不写回会话', async () => {
  const hook = createBudgetHook({ requestImageMaxCount: 3 })
  const messages = Array.from({ length: 6 }, (_, index) => imageMessage(index + 1))
  const patch = await hook.project({
    sessionId: 's', provider: 'p', model: { provider: 'p', id: 'm' }, messages, tools: [], logger: silent,
  })
  assert.ok(patch && patch.messages)
  const kept = patch.messages.flatMap((message: LlmMessage) => (
    message.role === 'user' && message.images ? message.images : []
  ))
  assert.equal(kept.length, 3)
  assert.equal(messages.length, 6)
})

test('413 给出可操作的体积过大提示', () => {
  const failure = httpFailure(413, '{"error":{"message":"Failed to buffer the request body: length limit exceeded"}}')
  assert.equal(failure.code, 'INVALID_REQUEST')
  assert.match(failure.message, /请求体积过大/u)
  assert.match(failure.message, /图片/u)
})
