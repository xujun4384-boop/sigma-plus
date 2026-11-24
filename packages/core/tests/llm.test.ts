import assert from 'node:assert/strict'
import test from 'node:test'
import {
  LlmError,
  LlmMessageAssembler,
  LlmRouter,
  contentText,
  contentToolCalls,
  estimateRequestTokens,
  estimateTokens,
  orderToolBatches,
  promptBudget,
  truncateToolResults,
  type LlmMessage,
  type LlmModelInfo,
  type LlmProviderAdapter,
} from '@sigma-plus/core'

function mockAdapter(options: {
  id?: string
  model?: LlmModelInfo
  chunks?: Parameters<LlmMessageAssembler['push']>[0][]
} = {}): LlmProviderAdapter {
  const model = options.model ?? { provider: options.id ?? 'mock', id: 'm1', contextWindow: 1000 }
  return {
    id: options.id ?? 'mock',
    defaultModel: () => model.id,
    listModels: () => [model],
    resolveModel: (id) => ({ ...model, id: id || model.id }),
    async *stream() {
      for (const chunk of options.chunks ?? [{ type: 'text', text: 'hi' }]) {
        yield chunk
      }
    },
  }
}

test('装配器按增量还原：思考 + 签名 + 文本 + 工具参数', () => {
  const assembler = new LlmMessageAssembler()
  assembler.push({ type: 'reasoning', text: '想' })
  assembler.push({ type: 'signature', signature: 'sig-1' })
  assembler.push({ type: 'reasoning', text: '一下' })
  assembler.push({ type: 'text', text: '答' })
  assembler.push({ type: 'text', text: '案' })
  assembler.push({ type: 'tool-call', index: 0, id: 'c1', name: 'todo_write' })
  assembler.push({ type: 'tool-call', index: 0, argumentsDelta: '{"todos":' })
  assembler.push({ type: 'tool-call', index: 0, argumentsDelta: '[]}' })
  assembler.push({ type: 'usage', usage: { inputTokens: 7 } })
  assembler.push({ type: 'finish', reason: 'tool-calls' })

  const result = assembler.result()
  assert.deepEqual(result.content, [
    { type: 'reasoning', text: '想一下', signature: 'sig-1' },
    { type: 'text', text: '答案' },
    { type: 'toolCall', id: 'c1', name: 'todo_write', arguments: '{"todos":[]}' },
  ])
  assert.equal(result.finishReason, 'tool-calls')
  assert.deepEqual(result.usage, { inputTokens: 7 })
  assert.equal(contentText(result.content), '答案')
  assert.deepEqual(contentToolCalls(result.content), [
    { id: 'c1', name: 'todo_write', arguments: { todos: [] } },
  ])
})

test('max-tokens 截断时丢弃不完整的工具调用', () => {
  const assembler = new LlmMessageAssembler()
  assembler.push({ type: 'text', text: '写到一半' })
  assembler.push({ type: 'tool-call', index: 0, id: 'c1', name: 'todo_write' })
  assembler.push({ type: 'tool-call', index: 0, argumentsDelta: '{"todos":[' })
  assembler.push({ type: 'finish', reason: 'max-tokens' })

  const result = assembler.result()
  assert.deepEqual(result.content, [{ type: 'text', text: '写到一半' }])
})

test('工具参数不是合法 JSON 时给出原因而不是崩溃', () => {
  const calls = contentToolCalls([
    { type: 'toolCall', id: 'c1', name: 'todo_write', arguments: '{oops' },
    { type: 'toolCall', id: 'c2', name: 'todo_write', arguments: '[1,2]' },
  ])
  assert.equal(calls[0]?.parseError, '工具参数不是合法 JSON')
  assert.equal(calls[1]?.parseError, '工具参数必须是 JSON 对象')
})

test('工具批次中间夹带的消息在发送前后移，保证 tool 结果连续', () => {
  const messages: LlmMessage[] = [
    {
      role: 'assistant',
      content: [
        { type: 'toolCall', id: 'a', name: 'read', arguments: '{}' },
        { type: 'toolCall', id: 'b', name: 'read', arguments: '{}' },
      ],
    },
    { role: 'tool', toolCallId: 'a', name: 'read', content: '第一张' },
    { role: 'user', content: '[工具 read 返回的 1 张图片]' },
    { role: 'tool', toolCallId: 'b', name: 'read', content: '第二张' },
  ]
  assert.deepEqual(
    orderToolBatches(messages).map((message) => message.role),
    ['assistant', 'tool', 'tool', 'user'],
  )
  // 已经连续的历史保持原样，不会被重排。
  const clean = messages.filter((message) => message.role !== 'user')
  assert.deepEqual(orderToolBatches(clean), clean)
})

test('路由按 provider 选适配器，未知 provider 归一成终止块', async () => {
  const router = new LlmRouter()
  const a = mockAdapter({ id: 'a', chunks: [{ type: 'text', text: 'A' }, { type: 'finish', reason: 'stop' }] })
  const b = mockAdapter({ id: 'b', chunks: [{ type: 'text', text: 'B' }, { type: 'finish', reason: 'stop' }] })
  const disposeA = router.register(a)
  router.register(b)
  const collect = async (provider: string): Promise<string> => {
    let text = ''
    for await (const chunk of router.stream({ provider, messages: [], tools: [] })) {
      if (chunk.type === 'text') text += chunk.text
    }
    return text
  }

  assert.equal(await collect('a'), 'A')
  assert.equal(await collect('b'), 'B')

  const chunks = []
  for await (const chunk of router.stream({ provider: 'nope', messages: [], tools: [] })) {
    chunks.push(chunk)
  }
  assert.deepEqual(chunks, [{
    type: 'finish',
    reason: 'error',
    failure: { code: 'NO_PROVIDER', message: '未注册的 provider: nope' },
  }])

  // 卸载后不会再路由到已注销的 provider。
  disposeA.dispose()
  assert.equal(router.get('a'), undefined)
})

test('不支持的思考档位直接报错，不做静默降级', async () => {
  const router = new LlmRouter()
  router.register(mockAdapter({
    model: { provider: 'mock', id: 'm1', reasoningEfforts: ['off', 'high'] },
    chunks: [{ type: 'finish', reason: 'stop' }],
  }))

  const chunks = []
  for await (const chunk of router.stream({ messages: [], tools: [], reasoning: 'max' })) {
    chunks.push(chunk)
  }
  assert.equal(chunks.length, 1)
  const [finish] = chunks
  assert.equal(finish?.type, 'finish')
  assert.equal(finish?.type === 'finish' ? finish.failure?.code : '', 'UNSUPPORTED_REASONING_EFFORT')
})

test('适配器抛错与取消都归一成终止块', async () => {
  const router = new LlmRouter()
  router.register({
    ...mockAdapter(),
    async *stream() {
      throw new LlmError({ code: 'AUTH', message: '密钥无效', status: 401 })
    },
  })

  const chunks = []
  for await (const chunk of router.stream({ messages: [], tools: [] })) {
    chunks.push(chunk)
  }
  assert.deepEqual(chunks, [{
    type: 'finish',
    reason: 'error',
    failure: { code: 'AUTH', message: '密钥无效', status: 401 },
  }])

  const controller = new AbortController()
  controller.abort()
  const aborted = []
  for await (const chunk of router.stream({ messages: [], tools: [], signal: controller.signal })) {
    aborted.push(chunk)
  }
  const last = aborted[aborted.length - 1]
  assert.equal(last?.type === 'finish' ? last.reason : '', 'aborted')
})

test('token 估算按 ASCII 与非 ASCII 分开算', () => {
  assert.equal(estimateTokens(''), 0)
  assert.equal(estimateTokens('abcdefgh'), 2)
  assert.equal(estimateTokens('中文两个'), 4)
})

test('工具结果超长时按首尾保留截断，且不改动入参', () => {
  const messages: LlmMessage[] = [
    { role: 'user', content: 'hi' },
    { role: 'tool', toolCallId: 'c1', name: 'read', content: 'x'.repeat(100) },
  ]
  const result = truncateToolResults(messages, {
    toolResultMaxChars: 30,
    toolResultHeadChars: 20,
    toolResultTailChars: 5,
  })
  assert.equal(result.truncated, 1)
  const tool = result.messages[1]
  assert.equal(tool?.role, 'tool')
  if (tool?.role === 'tool') {
    assert.equal(tool.content.slice(0, 20), 'x'.repeat(20))
    assert.match(tool.content, /已截断 75 字符/u)
    assert.equal(tool.content.endsWith('xxxxx'), true)
  }
  // 原始消息保持完整，落盘内容不受影响。
  assert.equal(messages[1]?.role === 'tool' ? messages[1].content.length : 0, 100)
})

test('预算按窗口减去输出上限与安全余量', () => {
  assert.equal(promptBudget({ provider: 'p', id: 'm' }), undefined)
  assert.equal(
    promptBudget({ provider: 'p', id: 'm', contextWindow: 10000, maxOutputTokens: 2000 }, { reserveTokens: 500 }),
    7500,
  )
  const estimated = estimateRequestTokens(
    [{ role: 'user', content: 'hello world' }],
    [{ name: 'todo_write', description: '写待办', parameters: { type: 'object' } }],
  )
  assert.ok(estimated > 0)
})
