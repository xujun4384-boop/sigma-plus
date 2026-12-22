import assert from 'node:assert/strict'
import test from 'node:test'
import { LlmRouter, createLogger, type LlmMessage } from '@sigma-plus/core'
import { createCompactionHook } from '../src/index.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

function fakeRouter(reply: string): LlmRouter {
  const router = new LlmRouter()
  router.register({
    id: 'fake',
    name: 'Fake',
    defaultModel: () => 'fake-1',
    listModels: () => [{ provider: 'fake', id: 'fake-1', contextWindow: 1000 }],
    resolveModel: (model: string) => ({ provider: 'fake', id: model || 'fake-1', contextWindow: 1000 }),
    async *stream() {
      yield { type: 'text' as const, text: reply }
      yield { type: 'finish' as const, reason: 'stop' as const }
    },
  })
  return router
}

function longHistory(count: number): LlmMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    role: 'user' as const,
    content: `第 ${index} 条 ${'x'.repeat(100)}`,
  }))
}

function context(messages: LlmMessage[]) {
  return {
    sessionId: 's',
    cwd: process.cwd(),
    turn: 0,
    messages,
    tools: [],
    model: { provider: 'fake', id: 'fake-1', contextWindow: 1000 },
    provider: 'fake',
    logger: silent,
  }
}

test('超出阈值时折叠历史并给出摘要与保留条数', async () => {
  const hook = createCompactionHook(fakeRouter('摘要正文'), {
    reserveTokens: 0,
    thresholdRatio: 0.5,
    retainRatio: 0.1,
  })
  const messages = longHistory(30)

  const result = await hook.compact(context(messages))

  assert.ok(result !== undefined)
  assert.ok(result.summary.startsWith('摘要正文'), '摘要应以模型输出开头')
  assert.match(result.summary, /【上下文锚点（确定性生成）】/u)
  assert.ok(result.keepCount >= 1)
  assert.ok(result.keepCount < messages.length)
})

test('没超阈值时不压缩', async () => {
  const hook = createCompactionHook(fakeRouter('不该被调用'), {
    reserveTokens: 0,
    thresholdRatio: 0.8,
  })

  const result = await hook.compact(context([{ role: 'user', content: '你好' }]))

  assert.equal(result, undefined)
})

test('摘要调用失败时返回空，不影响本轮', async () => {
  const router = new LlmRouter()
  router.register({
    id: 'broken',
    name: 'Broken',
    defaultModel: () => 'broken-1',
    listModels: () => [{ provider: 'broken', id: 'broken-1', contextWindow: 1000 }],
    resolveModel: (model: string) => ({ provider: 'broken', id: model || 'broken-1', contextWindow: 1000 }),
    async *stream() {
      throw new Error('摘要服务不可用')
    },
  })
  const hook = createCompactionHook(router, { reserveTokens: 0, thresholdRatio: 0.5 })

  const result = await hook.compact({
    ...context(longHistory(30)),
    provider: 'broken',
    model: { provider: 'broken', id: 'broken-1', contextWindow: 1000 },
  })

  assert.equal(result, undefined)
})
