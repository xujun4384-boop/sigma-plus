import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type Agent } from '@sigma-plus/core'
import { startMcpFixture } from './fixtures/http-server.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

interface KernelOptions {
  servers: unknown
  toolName: string
  strict?: boolean
  credentials?: Record<string, string>
  inputModalities?: Array<'text' | 'image'>
  toolArguments?: Record<string, unknown>
}

async function makeKernel(options: KernelOptions): Promise<{ kernel: Kernel; home: string }> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-mcp-'))
  if (options.credentials) {
    await writeFile(
      join(home, 'credentials.json'),
      JSON.stringify({ version: 1, values: options.credentials }),
      'utf8',
    )
  }
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: {
          ...(options.inputModalities ? { inputModalities: options.inputModalities } : {}),
          turns: [
            { toolCalls: [{ name: options.toolName, arguments: options.toolArguments ?? { text: 'hello' } }] },
            { text: '完成' },
          ],
        },
      },
      {
        id: 'mcp-client',
        path: join(projectRoot, 'plugins', 'mcp-client'),
        config: {
          ...(options.strict === undefined ? {} : { strict: options.strict }),
          servers: options.servers,
        },
      },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  return { kernel, home }
}

async function assertToolRuns(kernel: Kernel, home: string, toolName: string): Promise<void> {
  assert.ok(kernel.tools.get(toolName), `应注册 ${toolName}`)

  const agent = kernel.ctx.require<Agent>('agent')
  const result = await agent.run({ prompt: '调用 echo', cwd: home })
  assert.equal(result.stopReason, 'complete')

  const events = await kernel.sessions.read(result.sessionId)
  const toolResult = events.find((event) => event.type === 'tool/result')
  const data = toolResult?.data as { ok?: boolean; content?: string } | undefined
  assert.equal(data?.ok, true)
  assert.match(data?.content ?? '', /echo: hello/u)
}

test('MCP server 的工具被注册并可通过 loop 调用（stdio）', async () => {
  const serverPath = join(process.cwd(), 'plugins', 'mcp-client', 'tests', 'fixtures', 'echo-server.ts')
  const { kernel, home } = await makeKernel({
    toolName: 'mcp_demo_echo',
    servers: [{
      id: 'demo',
      command: process.execPath,
      args: ['--import', 'tsx', serverPath],
    }],
  })

  await kernel.load()
  try {
    await assertToolRuns(kernel, home, 'mcp_demo_echo')
  } finally {
    await kernel.dispose()
  }

  assert.equal(kernel.tools.size, 0, '卸载后 MCP 工具应被移除')
})

test('坏 MCP server 只跳过自己，其它 server 仍可用', async () => {
  const serverPath = join(process.cwd(), 'plugins', 'mcp-client', 'tests', 'fixtures', 'echo-server.ts')
  const { kernel, home } = await makeKernel({
    toolName: 'mcp_demo_echo',
    servers: [
      { id: 'broken' },
      {
        id: 'demo',
        command: process.execPath,
        args: ['--import', 'tsx', serverPath],
      },
    ],
  })

  await kernel.load()
  try {
    await assertToolRuns(kernel, home, 'mcp_demo_echo')
    const mcp = kernel.ctx.get<{ statuses(): Array<{ id: string; error?: string }> }>('mcp')
    const broken = mcp?.statuses().find((item) => item.id === 'broken')
    assert.match(broken?.error ?? '', /缺少 command|缺少 command 或 url/u)
  } finally {
    await kernel.dispose()
  }
})

test('MCP 图片块透传为工具图片，并落成带引用的用户消息', async () => {
  const serverPath = join(process.cwd(), 'plugins', 'mcp-client', 'tests', 'fixtures', 'echo-server.ts')
  const { kernel, home } = await makeKernel({
    toolName: 'mcp_demo_image',
    toolArguments: {},
    inputModalities: ['text', 'image'],
    servers: [{
      id: 'demo',
      command: process.execPath,
      args: ['--import', 'tsx', serverPath],
    }],
  })

  await kernel.load()
  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '看图', cwd: home })
    assert.equal(result.stopReason, 'complete')

    const imageMessage = result.messages.find((message) => (
      message.role === 'user' && (message.images?.length ?? 0) > 0
    ))
    assert.ok(imageMessage && imageMessage.role === 'user')
    const image = imageMessage.images?.[0]
    assert.equal(image?.mediaType, 'image/png')
    assert.ok(image?.ref)
    assert.equal(image?.data, undefined)

    const events = await kernel.sessions.read(result.sessionId)
    const toolResult = events.find((event) => event.type === 'tool/result')
    assert.match(String((toolResult?.data as { content?: string } | undefined)?.content), /图片如下/u)
    assert.doesNotMatch(JSON.stringify(events), /iVBORw0KGgo/u)

    const handle = await kernel.sessions.open(result.sessionId)
    assert.ok((await handle.loadMedia(image?.ref ?? ''))?.length)
  } finally {
    await kernel.dispose()
  }
})

test('Streamable HTTP 传输 + ${credential:NAME} 解析请求头', async () => {
  const fixture = await startMcpFixture({ token: 'fixture-token' })
  const { kernel, home } = await makeKernel({
    toolName: 'mcp_remote_echo',
    credentials: { MCP_TEST_KEY: 'fixture-token' },
    servers: [{
      id: 'remote',
      transport: 'http',
      url: fixture.httpUrl,
      headers: { Authorization: 'Bearer ${credential:MCP_TEST_KEY}' },
    }],
  })

  try {
    await kernel.load()
    await assertToolRuns(kernel, home, 'mcp_remote_echo')
    assert.deepEqual(fixture.received, ['initialize', 'notifications/initialized', 'tools/list', 'tools/call'])
  } finally {
    await kernel.dispose()
    await fixture.close()
  }
})

test('旧版 SSE 传输可用', async () => {
  const fixture = await startMcpFixture()
  const { kernel, home } = await makeKernel({
    toolName: 'mcp_legacy_echo',
    servers: [{
      id: 'legacy',
      transport: 'sse',
      url: fixture.sseUrl,
    }],
  })

  try {
    await kernel.load()
    await assertToolRuns(kernel, home, 'mcp_legacy_echo')
  } finally {
    await kernel.dispose()
    await fixture.close()
  }
})

test('Streamable HTTP 支持 SSE 帧形式的响应', async () => {
  const fixture = await startMcpFixture()
  const { kernel, home } = await makeKernel({
    toolName: 'mcp_stream_echo',
    servers: [{
      id: 'stream',
      transport: 'http',
      url: `${fixture.httpUrl}?stream=1`,
    }],
  })

  try {
    await kernel.load()
    await assertToolRuns(kernel, home, 'mcp_stream_echo')
  } finally {
    await kernel.dispose()
    await fixture.close()
  }
})

test('缺少凭据占位符时 server 接入失败', async () => {
  const fixture = await startMcpFixture({ token: 'fixture-token' })
  const { kernel } = await makeKernel({
    toolName: 'mcp_remote_echo',
    strict: true,
    servers: [{
      id: 'remote',
      transport: 'http',
      url: fixture.httpUrl,
      headers: { Authorization: 'Bearer ${credential:MCP_MISSING_KEY}' },
    }],
  })

  try {
    await kernel.load()
    const plugin = kernel.describePlugins().find((item) => item.id === 'mcp-client')
    assert.equal(plugin?.status, 'failed')
    assert.match(plugin?.error ?? '', /缺少凭据 MCP_MISSING_KEY/u)
  } finally {
    await kernel.dispose()
    await fixture.close()
  }
})

test('MCP 状态由插件 RPC 提供，卸载后操作被移除', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-mcp-rpc-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'mcp-client', path: join(projectRoot, 'plugins', 'mcp-client') },
      {
        id: 'mcp-catalog',
        path: join(projectRoot, 'plugins', 'mcp-catalog'),
        config: { officialRegistry: false },
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })

  await kernel.load()
  const state = await kernel.rpc.invoke('mcp-client', 'state') as {
    servers: unknown[]
    catalog: Array<{ id: string }>
    pending: boolean
  }
  assert.deepEqual(state.servers, [])
  assert.ok(state.catalog.some((entry) => entry.id === 'deepwiki'))
  assert.equal(state.pending, false)

  await assert.rejects(
    () => kernel.rpc.invoke('mcp-client', 'state', {}, kernel.ctx.child('unauthorized')),
    /rpc:mcp-client:state/u,
  )
  const authorized = kernel.ctx.child('authorized', ['rpc:mcp-client:state'])
  assert.equal(typeof await kernel.rpc.invoke('mcp-client', 'state', {}, authorized), 'object')

  const entries = await kernel.rpc.invoke('mcp-catalog', 'parse', {
    text: JSON.stringify({ mcpServers: { demo: { command: 'node', args: ['server.js'] } } }),
  }) as Array<{ id: string }>
  assert.deepEqual(entries.map((entry) => entry.id), ['demo'])

  await kernel.dispose()
  await assert.rejects(() => kernel.rpc.invoke('mcp-client', 'state'), /未知插件操作/u)
  await assert.rejects(() => kernel.rpc.invoke('mcp-catalog', 'parse', { text: '{}' }), /未知插件操作/u)
})

test('strict 模式下 server 启动失败只让本插件失败，不拖垮内核', async () => {
  const { kernel } = await makeKernel({
    toolName: 'mcp_broken_echo',
    strict: true,
    servers: [{
      id: 'broken',
      command: 'sigma-plus-definitely-missing-command',
    }],
  })

  await kernel.load()
  try {
    const plugin = kernel.describePlugins().find((item) => item.id === 'mcp-client')
    assert.equal(plugin?.status, 'failed')
    assert.match(plugin?.error ?? '', /missing-command|启动|spawn|ENOENT/u)
  } finally {
    await kernel.dispose()
  }
})
