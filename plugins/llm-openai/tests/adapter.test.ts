import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  CredentialStore,
  LlmError,
  endpointUrl,
  type LlmMessage,
  type LlmStreamChunk,
} from '@sigma-plus/core'
import { OpenAiAdapter, serializeMessages } from '../src/adapter.ts'
import { resolveRoutes, type OpenAiRouteConfig, type ResolvedRoute } from '../src/config.ts'

function makeRoute(overrides: Partial<OpenAiRouteConfig> = {}): ResolvedRoute {
  const [route] = resolveRoutes({
    routes: [{
      providerId: 'deepseek',
      baseUrl: 'https://api.example.com/v1',
      apiKeyEnv: 'DEEPSEEK_API_KEY',
      models: [{
        id: 'deepseek-chat',
        contextWindow: 64000,
        maxOutputTokens: 8192,
        reasoningEfforts: ['off', 'high'],
      }],
      ...overrides,
    }],
  })
  if (!route) throw new Error('route 未解析')
  return route
}

function makeCredentials(env: Record<string, string> = { DEEPSEEK_API_KEY: 'sk-test' }): CredentialStore {
  return new CredentialStore({ file: join(tmpdir(), 'sigma-openai-test.json'), env })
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

test('OpenAI 序列化：system 角色、工具结果与 reasoning_content 都按 compat 走', () => {
  const messages: LlmMessage[] = [
    { role: 'system', content: '你是助手' },
    { role: 'user', content: '写待办' },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: '先拆任务', signature: 's1' },
        { type: 'text', text: '好的' },
        { type: 'toolCall', id: 'c1', name: 'todo_write', arguments: '{"todos":[]}' },
      ],
    },
    { role: 'tool', toolCallId: 'c1', name: 'todo_write', content: '已写入' },
  ]

  const wire = serializeMessages(messages, makeRoute().compat)
  assert.deepEqual(wire[0], { role: 'system', content: '你是助手' })
  assert.deepEqual(wire[2], {
    role: 'assistant',
    content: '好的',
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'todo_write', arguments: '{"todos":[]}' } }],
  })
  assert.deepEqual(wire[3], { role: 'tool', content: '已写入', tool_call_id: 'c1' })

  const compat = serializeMessages(messages, {
    ...makeRoute().compat,
    developerRole: true,
    reasoningContent: true,
    toolResultName: true,
  })
  assert.equal(compat[0]?.role, 'developer')
  assert.equal(compat[2]?.reasoning_content, '先拆任务')
  assert.equal(compat[3]?.name, 'todo_write')
})

test('OpenAI 序列化：用户图片转成 image_url data URL', () => {
  const wire = serializeMessages([{
    role: 'user',
    content: '看图',
    images: [{ mediaType: 'image/png', data: 'AAAA' }],
  }], makeRoute().compat)
  assert.deepEqual(wire[0], {
    role: 'user',
    content: [
      { type: 'text', text: '看图' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
    ],
  })
})

test('OpenAI 流式：思考/正文/工具增量/用量/结束原因', async () => {
  const requests: Array<Record<string, unknown>> = []
  const adapter = new OpenAiAdapter(makeRoute(), makeCredentials(), (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    requests.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return sseResponse([
      'data: {"choices":[{"delta":{"reasoning_content":"想"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"答"}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"todo_write","arguments":"{\\"todos\\":"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"[]}"}}]}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"usage":{"prompt_tokens":10,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":4}}}\n\n',
      'data: [DONE]\n\n',
    ])
  }) as typeof fetch)

  const model = adapter.resolveModel('deepseek-chat')
  const chunks = await collect(adapter.stream({
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ name: 'todo_write', description: '写待办', parameters: { type: 'object' } }],
    reasoning: 'high',
    maxOutputTokens: 1024,
    temperature: 0.2,
  }, model))

  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'reasoning'), [{ type: 'reasoning', text: '想' }])
  assert.deepEqual(chunks.filter((chunk) => chunk.type === 'text'), [{ type: 'text', text: '答' }])
  const deltas = chunks.filter((chunk) => chunk.type === 'tool-call')
  assert.equal(deltas.length, 2)
  assert.deepEqual(chunks[chunks.length - 1], { type: 'finish', reason: 'tool-calls' })

  const body = requests[0]
  assert.equal(body?.model, 'deepseek-chat')
  assert.equal(body?.stream, true)
  assert.equal(body?.reasoning_effort, 'high')
  assert.equal(body?.max_tokens, 1024)
  assert.deepEqual(body?.stream_options, { include_usage: true })
  assert.ok(Array.isArray(body?.tools))
})

test('OpenAI 流式：HTTP 失败与缺凭据都抛出统一错误', async () => {
  const route = makeRoute()
  const unauthorized = new OpenAiAdapter(route, makeCredentials(), (async () => (
    new Response(JSON.stringify({ error: { message: 'invalid api key' } }), { status: 401 })
  )) as typeof fetch)

  await assert.rejects(
    collect(unauthorized.stream({ messages: [], tools: [] }, unauthorized.resolveModel('deepseek-chat'))),
    (error: unknown) => error instanceof LlmError && error.code === 'AUTH',
  )

  const noKey = new OpenAiAdapter(route, makeCredentials({}), (async () => {
    throw new Error('不该发出请求')
  }) as typeof fetch)
  await assert.rejects(
    collect(noKey.stream({ messages: [], tools: [] }, noKey.resolveModel('deepseek-chat'))),
    (error: unknown) => error instanceof LlmError && error.code === 'MISSING_CREDENTIAL',
  )
})

test('OpenAI 未收录模型用 route 兜底能力，不声明思考档位', () => {
  const adapter = new OpenAiAdapter(makeRoute({ defaultContextWindow: 32000 }), makeCredentials())
  const info = adapter.resolveModel('some-new-model')
  assert.equal(info.contextWindow, 32000)
  assert.equal(info.reasoningEfforts, undefined)
  assert.equal(info.id, 'some-new-model')
})

test('OpenAI 模型倍率进入模型信息，0 也表示免费', () => {
  const adapter = new OpenAiAdapter(makeRoute({
    models: [
      { id: 'free', displayMultiplier: 0 },
      { id: 'paid', displayMultiplier: 0.3 },
      { id: 'unknown' },
    ],
  }), makeCredentials())
  assert.equal(adapter.resolveModel('free').displayMultiplier, 0)
  assert.equal(adapter.resolveModel('paid').displayMultiplier, 0.3)
  assert.equal(adapter.resolveModel('unknown').displayMultiplier, undefined)
})

test('基址没有版本段时自动补 /v1（DeepSeek / Kimi 这类写法）', async () => {
  const urls: string[] = []
  const adapter = new OpenAiAdapter(makeRoute({ baseUrl: 'https://api.deepseek.com' }), makeCredentials(), (async (
    url: string | URL | Request,
  ): Promise<Response> => {
    urls.push(String(url))
    return sseResponse(['data: [DONE]\n\n'])
  }) as typeof fetch)

  await collect(adapter.stream({ messages: [], tools: [] }, adapter.resolveModel('deepseek-chat')))
  assert.equal(urls[0], 'https://api.deepseek.com/v1/chat/completions')

  // 已经带版本段的基址（/v1、/api/v3）不再重复插入。
  const ark = new OpenAiAdapter(makeRoute({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' }), makeCredentials(), (async (
    url: string | URL | Request,
  ): Promise<Response> => {
    urls.push(String(url))
    return sseResponse(['data: [DONE]\n\n'])
  }) as typeof fetch)
  await collect(ark.stream({ messages: [], tools: [] }, ark.resolveModel('deepseek-chat')))
  assert.equal(urls[1], 'https://ark.cn-beijing.volces.com/api/v3/chat/completions')
})

test('模型级 reasoningParams 原样并入请求体（预设目录靠它表达厂商差异）', async () => {
  const bodies: Array<Record<string, unknown>> = []
  const route = makeRoute({
    models: [{
      id: 'k3',
      contextWindow: 1048576,
      maxOutputTokens: 131072,
      reasoningEfforts: ['off', 'high'],
      reasoningParams: {
        off: { thinking: { type: 'disabled' } },
        high: { reasoning_effort: 'high', thinking: { type: 'enabled' } },
      },
      maxTokensField: 'max_completion_tokens',
      reasoningHistoryField: 'thinking',
    }],
  })
  const adapter = new OpenAiAdapter(route, makeCredentials(), (async (
    _url: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>)
    return sseResponse(['data: [DONE]\n\n'])
  }) as typeof fetch)

  const model = adapter.resolveModel('k3')
  await collect(adapter.stream({ messages: [{ role: 'user', content: 'hi' }], tools: [], reasoning: 'off' }, model))
  await collect(adapter.stream({ messages: [{ role: 'user', content: 'hi' }], tools: [], reasoning: 'high' }, model))

  assert.deepEqual(bodies[0]?.thinking, { type: 'disabled' })
  assert.equal(bodies[0]?.reasoning_effort, undefined)
  assert.equal(bodies[1]?.reasoning_effort, 'high')
  assert.deepEqual(bodies[1]?.thinking, { type: 'enabled' })
  // 模型级的上限字段名覆盖了路由默认值。
  assert.equal(bodies[0]?.max_completion_tokens, 131072)
  assert.equal(bodies[0]?.max_tokens, undefined)
})

test('粘贴带进来的首尾空白会被清理，不会拼出含空格的 URL', () => {
  const route = makeRoute({
    providerId: '  htomato \n',
    baseUrl: ' https://www.htomato.com \r\n',
    models: [{ id: ' gpt-5 ', name: ' GPT-5 ' }],
    defaultModel: ' gpt-5 ',
  })
  assert.equal(route.providerId, 'htomato')
  assert.equal(route.baseUrl, 'https://www.htomato.com')
  assert.equal(route.models[0]?.id, 'gpt-5')
  assert.equal(route.models[0]?.name, 'GPT-5')
  assert.equal(route.defaultModel, 'gpt-5')
  assert.equal(endpointUrl(route.baseUrl, '/chat/completions'), 'https://www.htomato.com/v1/chat/completions')
})

test('接口基址非法时给出可读错误，而不是 Failed to parse URL', () => {
  assert.throws(
    () => endpointUrl('https://www.hto mato.com', '/chat/completions'),
    /接口基址不合法/u,
  )
})
