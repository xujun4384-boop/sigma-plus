import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LoopHookError,
  LoopHookRegistry,
  createLogger,
  type RequestProjectionInput,
  type StepContext,
} from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

function makeInput(): RequestProjectionInput {
  return {
    sessionId: 's1',
    provider: 'mock',
    model: { provider: 'mock', id: 'm1' },
    messages: [{ role: 'user', content: '你好' }],
    tools: [{ name: 'ping', description: '测试工具', parameters: {} }],
    logger: silent,
  }
}

test('请求投影钩子按 order 依次执行，后一个看到前一个的改动', async () => {
  const hooks = new LoopHookRegistry()
  const seen: number[] = []

  hooks.projectRequest({
    name: 'last',
    order: 10,
    project(input) {
      seen.push(input.messages.length)
      return { messages: [...input.messages, { role: 'system', content: '后' }] }
    },
  })
  hooks.projectRequest({
    name: 'first',
    order: -10,
    project(input) {
      seen.push(input.messages.length)
      return { messages: [...input.messages, { role: 'system', content: '前' }] }
    },
  })

  const result = await hooks.applyRequestProjection(makeInput())

  assert.deepEqual(seen, [1, 2])
  assert.equal(result.messages.length, 3)
  assert.deepEqual(
    result.messages.slice(1).map((message) => (message.role === 'system' ? message.content : '')),
    ['前', '后'],
  )
})

test('order 相同的钩子按注册顺序执行', async () => {
  const hooks = new LoopHookRegistry()
  const order: string[] = []
  for (const name of ['a', 'b', 'c']) {
    hooks.projectRequest({ name, project: () => void order.push(name) })
  }

  await hooks.applyRequestProjection(makeInput())

  assert.deepEqual(order, ['a', 'b', 'c'])
})

test('钩子给出 reject 后短路，后续钩子不再执行', async () => {
  const hooks = new LoopHookRegistry()
  let reached = false

  hooks.projectRequest({
    name: 'deny',
    order: 0,
    project: () => ({ reject: { code: 'INVALID_REQUEST', message: '不允许' } }),
  })
  hooks.projectRequest({ name: 'later', order: 1, project: () => void (reached = true) })

  const result = await hooks.applyRequestProjection(makeInput())

  assert.equal(reached, false)
  assert.equal(result.reject?.hook, 'deny')
  assert.equal(result.reject?.code, 'INVALID_REQUEST')
  assert.equal(result.reject?.message, '不允许')
})

test('钩子抛错时包装成带钩子名的 LoopHookError', async () => {
  const hooks = new LoopHookRegistry()
  hooks.projectRequest({
    name: 'broken-hook',
    project() {
      throw new Error('配置写错了')
    },
  })

  await assert.rejects(
    () => hooks.applyRequestProjection(makeInput()),
    (error: unknown) => {
      assert.ok(error instanceof LoopHookError)
      assert.equal(error.hook, 'broken-hook')
      assert.match(error.message, /broken-hook/u)
      assert.match(error.message, /配置写错了/u)
      return true
    },
  )
})

test('撤销注册后钩子不再生效', async () => {
  const hooks = new LoopHookRegistry()
  const registration = hooks.projectRequest({
    name: 'temp',
    project: (input) => ({ messages: [...input.messages, { role: 'system', content: '临时' }] }),
  })
  await registration.dispose()

  const result = await hooks.applyRequestProjection(makeInput())

  assert.equal(result.messages.length, 1)
})

function makeStep(turn = 0): StepContext {
  return {
    sessionId: 's1',
    cwd: process.cwd(),
    turn,
    messages: [{ role: 'user', content: '你好' }],
    logger: silent,
  }
}

test('步前钩子按 order 拼接注入的消息，后一个能看到前一个的结果', async () => {
  const hooks = new LoopHookRegistry()
  const seen: number[] = []

  hooks.beforeStep({
    name: 'b',
    order: 1,
    beforeStep: (input) => {
      seen.push(input.messages.length)
      return [{ role: 'user', content: 'B' }]
    },
  })
  hooks.beforeStep({
    name: 'a',
    order: 0,
    beforeStep: (input) => {
      seen.push(input.messages.length)
      return [{ role: 'user', content: 'A' }]
    },
  })

  const injected = await hooks.applyBeforeStep(makeStep())

  assert.deepEqual(seen, [1, 2])
  assert.deepEqual(
    injected.map((message) => (message.role === 'user' ? message.content : '')),
    ['A', 'B'],
  )
})

test('步前钩子不返回消息时不注入任何内容', async () => {
  const hooks = new LoopHookRegistry()
  hooks.beforeStep({ name: 'quiet', beforeStep: () => undefined })

  assert.deepEqual(await hooks.applyBeforeStep(makeStep()), [])
})

test('步前钩子抛错时同样包装成带钩子名的 LoopHookError', async () => {
  const hooks = new LoopHookRegistry()
  hooks.beforeStep({
    name: 'step-broken',
    beforeStep() {
      throw new Error('读状态失败')
    },
  })

  await assert.rejects(
    () => hooks.applyBeforeStep(makeStep()),
    (error: unknown) => {
      assert.ok(error instanceof LoopHookError)
      assert.equal(error.hook, 'step-broken')
      assert.match(error.message, /读状态失败/u)
      return true
    },
  )
})

test('工具后钩子按 order 执行，并看到本批工具结果', async () => {
  const hooks = new LoopHookRegistry()
  const seen: string[] = []

  hooks.afterTools({
    name: 'b',
    order: 1,
    afterTools: (input) => {
      seen.push(`b:${input.outcomes.map((outcome) => outcome.name).join(',')}`)
      return [{ role: 'user', content: 'B' }]
    },
  })
  hooks.afterTools({
    name: 'a',
    order: 0,
    afterTools: () => {
      seen.push('a')
      return [{ role: 'user', content: 'A' }]
    },
  })

  const injected = await hooks.applyAfterTools({
    sessionId: 's1',
    cwd: process.cwd(),
    turn: 0,
    logger: silent,
    outcomes: [{ callId: 'c1', name: 'read', arguments: {}, ok: true, content: '内容' }],
  })

  assert.deepEqual(seen, ['a', 'b:read'])
  assert.deepEqual(
    injected.map((message) => (message.role === 'user' ? message.content : '')),
    ['A', 'B'],
  )
})

test('工具后钩子抛错时同样带钩子名', async () => {
  const hooks = new LoopHookRegistry()
  hooks.afterTools({
    name: 'after-broken',
    afterTools() {
      throw new Error('统计失败')
    },
  })

  await assert.rejects(
    () => hooks.applyAfterTools({
      sessionId: 's1',
      cwd: process.cwd(),
      turn: 0,
      logger: silent,
      outcomes: [],
    }),
    (error: unknown) => {
      assert.ok(error instanceof LoopHookError)
      assert.equal(error.hook, 'after-broken')
      return true
    },
  )
})
