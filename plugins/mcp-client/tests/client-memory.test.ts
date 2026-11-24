import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { Kernel, createLogger, type ToolDefinition } from '@sigma-plus/core'

interface RpcResponse {
  id?: number
  result?: {
    content?: Array<{ type?: string; text?: string }>
    isError?: boolean
    tools?: Array<{ name?: string }>
    serverInfo?: { name?: string }
  }
  error?: { message?: string }
}

function connect(memoryDir: string): {
  request(method: string, params?: unknown): Promise<RpcResponse>
  close(): void
} {
  const proc = spawn(process.execPath, [join(process.cwd(), 'mcp', 'client-memory', 'index.mjs')], {
    env: { ...process.env, CLIENT_MEMORY_DIR: memoryDir },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = new Map<number, (message: RpcResponse) => void>()
  const lines = createInterface({ input: proc.stdout })
  lines.on('line', (line) => {
    let message: RpcResponse
    try {
      message = JSON.parse(line) as RpcResponse
    } catch {
      return
    }
    if (typeof message.id !== 'number') return
    const resolve = pending.get(message.id)
    if (!resolve) return
    pending.delete(message.id)
    resolve(message)
  })
  let sequence = 0
  const request = (method: string, params?: unknown): Promise<RpcResponse> => new Promise((resolve, reject) => {
    const id = sequence + 1
    sequence = id
    pending.set(id, resolve)
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`MCP 请求超时: ${method}`))
    }, 5000)
  })
  return {
    request,
    close: () => proc.kill(),
  }
}

function textOf(response: RpcResponse): string {
  return (response.result?.content ?? []).map((item) => item.text ?? '').join('\n')
}

async function makeMemory(): Promise<{ base: string; memory: string }> {
  const base = await mkdtemp(join(tmpdir(), 'sigma-client-memory-'))
  const memory = join(base, 'memory')
  await mkdir(join(memory, 'journal'), { recursive: true })
  await writeFile(join(memory, 'profile.md'), [
    '---',
    'title: 用户画像',
    '---',
    '',
    '# 用户画像',
    '',
    '## 基本信息',
    '- 姓名徐俊，常被称呼为老徐',
    '',
    '## 现在的生活',
    '- 常驻上海，在家办公',
    '',
  ].join('\n'), 'utf8')
  await writeFile(join(memory, 'journal', '2026-11-14.md'), [
    '# 采访日志',
    '',
    '## 2026-11-14',
    '- 今天聊了保险和 Agent 产品',
    '',
  ].join('\n'), 'utf8')
  await writeFile(join(base, 'outside.md'), '# 不应该被读到\n', 'utf8')
  return { base, memory }
}

test('client-memory MCP：列表、按章节读取与正则搜索', async () => {
  const { memory } = await makeMemory()
  const client = connect(memory)
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result?.serverInfo?.name, 'sigma-client-memory')

    const list = await client.request('tools/list')
    assert.deepEqual(
      (list.result?.tools ?? []).map((tool) => tool.name).sort(),
      ['grep', 'overview', 'read'],
    )

    const overview = await client.request('tools/call', { name: 'overview', arguments: {} })
    const overviewText = textOf(overview)
    assert.match(overviewText, /profile\.md/u)
    assert.match(overviewText, /用户画像/u)
    assert.match(overviewText, /基本信息/u)
    assert.match(overviewText, /journal\/2026-11-14\.md/u)

    const section = await client.request('tools/call', {
      name: 'read',
      arguments: { path: 'profile.md', heading: '基本信息' },
    })
    const sectionText = textOf(section)
    assert.match(sectionText, /姓名徐俊/u)
    assert.doesNotMatch(sectionText, /常驻上海/u, '按章节读取不应带出其它章节')

    const grep = await client.request('tools/call', {
      name: 'grep',
      arguments: { pattern: '上海' },
    })
    assert.match(textOf(grep), /profile\.md:\d+/u)
  } finally {
    client.close()
  }
})

test('client-memory MCP：拒绝越界路径与非 Markdown 文件', async () => {
  const { memory } = await makeMemory()
  const client = connect(memory)
  try {
    const escape = await client.request('tools/call', {
      name: 'read',
      arguments: { path: '../outside.md' },
    })
    assert.equal(escape.result?.isError, true)
    assert.match(textOf(escape), /记忆目录以外/u)

    const nonMarkdown = await client.request('tools/call', {
      name: 'read',
      arguments: { path: 'profile.txt' },
    })
    assert.equal(nonMarkdown.result?.isError, true)
    assert.match(textOf(nonMarkdown), /\.md/u)
  } finally {
    client.close()
  }
})

test('client-memory MCP：目录指到应用根目录时自动使用 memory/', async () => {
  const { base } = await makeMemory()
  const client = connect(base)
  try {
    const overview = await client.request('tools/call', { name: 'overview', arguments: {} })
    assert.match(textOf(overview), /profile\.md/u)
  } finally {
    client.close()
  }
})

test('client-memory 通过 mcp-client 注册带前缀的工具', async () => {
  const { memory } = await makeMemory()
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-client-memory-kernel-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{
      id: 'mcp-client',
      path: join(projectRoot, 'plugins', 'mcp-client'),
      config: {
        servers: [{
          id: 'client-memory',
          toolPrefix: 'client_memory',
          command: 'node',
          args: [join(projectRoot, 'mcp', 'client-memory', 'index.mjs')],
          env: { CLIENT_MEMORY_DIR: memory },
        }],
      },
    }],
  }), 'utf8')

  const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger })
  await kernel.load()
  try {
    assert.ok(kernel.tools.get('client_memory_overview'))
    assert.ok(kernel.tools.get('client_memory_read'))
    assert.ok(kernel.tools.get('client_memory_grep'))

    const tool = kernel.tools.get('client_memory_overview') as unknown as ToolDefinition<Record<string, unknown>>
    const result = await tool.execute({}, {
      sessionId: 'test',
      cwd: home,
      signal: new AbortController().signal,
      logger,
      progress: () => undefined,
      emit: async () => {
        throw new Error('测试不写会话事件')
      },
    })
    assert.equal(result.ok, true)
    assert.match(result.content, /profile\.md/u)
  } finally {
    await kernel.dispose()
  }
})
