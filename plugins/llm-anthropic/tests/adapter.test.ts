import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  CredentialStore,
  LlmError,
  type LlmMessage,
  type LlmStreamChunk,
} from '@sigma-plus/core'
import { AnthropicAdapter, serializeMessages } from '../src/adapter.ts'
import { resolveRoutes, type AnthropicRouteConfig, type ResolvedAnthropicRoute } from '../src/config.ts'

function makeRoute(overrides: Partial<AnthropicRouteConfig> = {}): ResolvedAnthropicRoute {
  const [route] = resolveRoutes({
    routes: [{
      providerId: 'claude',
      apiKeyEnv: 'ANTHROPIC_API_KEY',
      models: [{ id: 'claude-sonnet', contextWindow: 200000, maxOutputTokens: 8192 }],
      thinkingBudgets: { low: 1024, high: 2048 },
      ...overrides,
    }],
  })
  if (!route) throw new Error('route 未解析')
  return route
}

function makeCredentials(env: Record<string, string> = { ANTHROPIC_API_KEY: 'sk-ant' }): CredentialStore {
  return new CredentialStore({ file: join(tmpdir(), 'sigma-anthropic-test.json'), env })
}

function sseResponse(chunks: readonly string[], status = 200): Response {
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(body, { status, headers: { 'content-type': 'text/event-stream' } })
}

async function collect(iterable: AsyncIterable<LlmStreamChunk>): Promise<LlmStreamChunk[]> {
  const chunks: LlmStreamChunk[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

test('Anthropic 序列化：system 独立、工具结果合并进 user、思考块按开关回放', () => {
  const messages: LlmMessage[] = [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '写待办' },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: '先拆任务', signature: 'sig-1' },
        { type: 'text', text: '好的' },
        { type: 'toolCall', id: 'c1', name: 'todo_write', arguments: '{"todos":[1]}' },
      ],
    },
    { role: 'tool', toolCallId: 'c1', name: 'todo_write', content: '已写入' },
  ]

  const withThinking = serializeMessages(messages, true)
  assert.equal(withThinking.system, '你是助手')
  assert.equal(withThinking.messages.length, 3)
  assert.deepEqual(withThinking.messages[1], {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: '先拆任务', signature: 'sig-1' },
      { type: 'text', text: '好的' },
      { type: 'tool_use', id: 'c1', name: 'todo_write', input: { todos: [1] } },
    ],
  })
  assert.deepEqual(withThinking.messages[2], {
    role: 'user',
    content: [{ type: 'tool_result', tool_use_id: 'c1', content: '已写入' }],
  })

  // 关闭思考时不能把 thinking 块发回去，否则服务端会直接报错。
  const withoutThinking = serializeMessages(messages, false)
  assert.deepEqual(withoutThinking.messages[1]?.content[0], { type: 'text', text: '好的' })
  assert.equal(withoutThinking.messages.length, 3)
})

test('Anthropic 序列化：用户图片转成 base64 image 块', () => {
  const { messages } = serializeMessages([{
    role: 'user',
    content: '看图',
    images: [{ mediaType: 'image/png', data: 'AAAA' }],
  }], false)
  assert.deepEqual(messages[0], {
    role: 'user',
    content: [
      { type: 'text', text: '看图' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    ],
  })
})

test('Anthropic 流式：thinking/signature/文本/工具增量与结束原因', async () => {
  const requests: Array<Record<string, unknown>> = []
  const adapter = new AnthropicAdapter(makeRoute(), makeCredentials(), (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return sseResponse([
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"想"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"答"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"c1","name":"todo_write"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"todos\\":"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"[]}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":7}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ])
  }) as typeof fetch)

  const model = adapter.resolveModel('claude-sonnet')
  const chunks = await collect(adapter.stream({
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 'todo_write', description: '写待办', parameters: { type: 'object' } }],
    reasoning: 'high',
    maxOutputTokens: 4096,
  }, model))

  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'reasoning'), [{ type: 'reasoning', text: '想' }])
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'signature'), [{ type: 'signature', signature: 'sig' }])
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'text'), [{ type: 'text', text: '答' }])
  assert.equal(chunks.filter((chunk) => chunk.type === 'tool-call').length, 3)
  assert.deepEqual(chunks[chunks.length - 1], { type: 'finish', reason: 'tool-calls' })

  const body = requests[0]
  assert.deepEqual(body?.thinking, { type: 'enabled', budget_tokens: 2048 })
  assert.equal(body?.max_tokens, 4096)
  assert.equal(body?.stream, true)
  assert.ok(Array.isArray(body?.tools))
})

test('Anthropic 思考预算缺失或超限时给出可操作错误', async () => {
  const model = { provider: 'claude', id: 'claude-sonnet', contextWindow: 200000, maxOutputTokens: 8192 }

  const missingBudget = new AnthropicAdapter(
    makeRoute({ thinkingBudgets: {} }),
    makeCredentials(),
    (async () => {
      throw new Error('不该发出请求')
    }) as typeof fetch,
  )
  await assert.rejects(
    collect(missingBudget.stream({ messages: [], tools: [], reasoning: 'high' }, model)),
    (error: unknown) => error instanceof LlmError && /thinkingBudgets\.high/u.test(error.message),
  )

  const tooLarge = new AnthropicAdapter(
    makeRoute({ thinkingBudgets: { high: 8192 } }),
    makeCredentials(),
    (async () => {
      throw new Error('不该发出请求')
    }) as typeof fetch,
  )
  await assert.rejects(
    collect(tooLarge.stream({ messages: [], tools: [], reasoning: 'high', maxOutputTokens: 4096 }, model)),
    (error: unknown) => error instanceof LlmError && error.code === 'INVALID_REQUEST',
  )
})

test('Anthropic 基址缺版本段时自动补 /v1（MiniMax 这类 /anthropic 结尾的地址）', async () => {
  const urls: string[] = []
  const adapter = new AnthropicAdapter(
    makeRoute({ baseUrl: 'https://api.minimax.cn/anthropic' }),
    makeCredentials(),
    (async (url: string | URL | Request): Promise<Response> => {
      urls.push(String(url))
      return sseResponse(['event: message_stop\ndata: {"type":"message_stop"}\n\n'])
    }) as typeof fetch,
  )

  await collect(adapter.stream({ messages: [], tools: [] }, adapter.resolveModel('claude-sonnet')))
  assert.equal(urls[0], 'https://api.minimax.cn/anthropic/v1/messages')
})

test('Anthropic 限流与缺凭据都映射成统一错误码', async () => {
  const adapter = new AnthropicAdapter(makeRoute(), makeCredentials(), (async () => (
    new Response(JSON.stringify({ error: { type: 'rate_limit_error', message: 'slow down' } }), { status: 429 })
  )) as typeof fetch)
  await assert.rejects(
    collect(adapter.stream({ messages: [], tools: [] }, adapter.resolveModel('claude-sonnet'))),
    (error: unknown) => error instanceof LlmError && error.code === 'RATE_LIMIT',
  )

  const noKey = new AnthropicAdapter(makeRoute(), makeCredentials({}), (async () => {
    throw new Error('不该发出请求')
  }) as typeof fetch)
  await assert.rejects(
    collect(noKey.stream({ messages: [], tools: [] }, noKey.resolveModel('claude-sonnet'))),
    (error: unknown) => error instanceof LlmError && error.code === 'MISSING_CREDENTIAL',
  )
})
