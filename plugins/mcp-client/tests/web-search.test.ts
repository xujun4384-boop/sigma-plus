import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

interface RecordedRequest {
  authorization?: string
  body: Record<string, unknown>
}

interface FakeSearch {
  port: number
  kimi: RecordedRequest[]
  deepseek: RecordedRequest[]
  close: () => Promise<void>
}

async function startFakeSearch(): Promise<FakeSearch> {
  const kimi: RecordedRequest[] = []
  const deepseek: RecordedRequest[] = []
  const server: Server = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk) => { raw += chunk })
    request.on('end', () => {
      let body: Record<string, unknown> = {}
      try {
        body = raw ? JSON.parse(raw) as Record<string, unknown> : {}
      } catch {
        body = {}
      }
      const record = { authorization: request.headers.authorization, body }
      response.setHeader('content-type', 'application/json')
      if (request.url === '/kimi/search') {
        kimi.push(record)
        response.end(JSON.stringify({
          search_results: [{
            title: 'Kimi 结果',
            url: 'https://example.com/kimi',
            snippet: 'Kimi 摘要',
          }],
        }))
        return
      }
      if (request.url === '/deepseek/v1/tools/search') {
        deepseek.push(record)
        response.end(JSON.stringify({
          results: [{
            title: 'DeepSeek 结果',
            url: 'https://example.com/deepseek',
            snippet: '短摘要',
            summary: 'DeepSeek 长摘要',
            site_name: 'Example',
            date: '2026-01-01T00:00:00+00:00',
            authority: 3,
            rerank_score: 2.4,
          }],
        }))
        return
      }
      response.statusCode = 404
      response.end('{}')
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    port,
    kimi,
    deepseek,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  }
}

interface KernelOptions {
  kimiKey?: string
  deepseekKey?: string
  disableDeepseek?: boolean
}

/**
 * 市场安装后是两个独立 server：Kimi / DeepSeek 各锁一个引擎，
 * 由用户分别启停；这里按同样结构拼 profile 验证隔离性与 enabled 过滤。
 */
async function makeKernel(port: number, options: KernelOptions = {}): Promise<Kernel> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-web-search-'))
  const profilePath = join(home, 'profile.json')
  const sharedEnv = {
    KIMI_SEARCH_BASE_URL: `http://127.0.0.1:${port}/kimi`,
    DEEPSEEK_SEARCH_BASE_URL: `http://127.0.0.1:${port}/deepseek`,
  }
  await writeFile(profilePath, JSON.stringify({
    plugins: [{
      id: 'mcp-client',
      path: join(projectRoot, 'plugins', 'mcp-client'),
      config: {
        servers: [
          {
            id: 'web-search-kimi',
            transport: 'stdio',
            toolPrefix: 'kimi',
            command: process.execPath,
            args: [join(projectRoot, 'mcp', 'web-search', 'index.mjs')],
            env: {
              ...sharedEnv,
              WEB_SEARCH_PROVIDER: 'kimi',
              WEB_SEARCH_STRICT_PROVIDER: '1',
              // 显式写空串，避免开发机上的真实 Key 让「缺 Key」用例失效。
              KIMI_API_KEY: options.kimiKey ?? '',
            },
          },
          {
            id: 'web-search-deepseek',
            transport: 'stdio',
            toolPrefix: 'deepseek',
            command: process.execPath,
            args: [join(projectRoot, 'mcp', 'web-search', 'index.mjs')],
            ...(options.disableDeepseek === true ? { enabled: false } : {}),
            env: {
              ...sharedEnv,
              WEB_SEARCH_PROVIDER: 'deepseek',
              WEB_SEARCH_STRICT_PROVIDER: '1',
              DEEPSEEK_API_KEY: options.deepseekKey ?? '',
            },
          },
        ],
      },
    }],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  return kernel
}

function execFor(): ToolExecutionContext {
  return {
    sessionId: 'web-search-test',
    cwd: process.cwd(),
    signal: new AbortController().signal,
    logger: silent,
    progress: () => undefined,
    emit: () => Promise.reject(new Error('web search 不应写会话事件')),
  }
}

function toolOf(kernel: Kernel, name: string): ToolDefinition<Record<string, unknown>> {
  const tool = kernel.tools.get(name)
  assert.ok(tool, `${name} 应已注册`)
  return tool as unknown as ToolDefinition<Record<string, unknown>>
}

test('两个 server 各自注册工具，调用只命中自己的引擎', async () => {
  const fake = await startFakeSearch()
  const kernel = await makeKernel(fake.port, { kimiKey: 'kimi-key', deepseekKey: 'ds-key' })
  try {
    assert.equal(kernel.tools.get('web_search'), undefined, '不应再有合并版 web_search')

    const kimi = await toolOf(kernel, 'kimi_web_search').execute({
      query: 'Kimi 测试',
      limit: 1,
    }, execFor())
    assert.equal(kimi.ok, true, kimi.content)
    assert.match(kimi.content, /Kimi 结果/u)
    assert.equal(fake.kimi[0]?.authorization, 'Bearer kimi-key')
    assert.deepEqual(fake.kimi[0]?.body, {
      text_query: 'Kimi 测试',
      limit: 1,
      enable_page_crawling: false,
      timeout_seconds: 30,
    })

    const deepseek = await toolOf(kernel, 'deepseek_web_search').execute({
      query: 'DeepSeek 测试',
      limit: 2,
    }, execFor())
    assert.equal(deepseek.ok, true, deepseek.content)
    assert.match(deepseek.content, /DeepSeek 长摘要/u)
    assert.match(deepseek.content, /相关度: 2\.4/u)
    assert.equal(fake.deepseek[0]?.authorization, 'Bearer ds-key')
    assert.deepEqual(fake.deepseek[0]?.body, {
      query: 'DeepSeek 测试',
      count: 2,
      need_content: false,
    })

    // 两个 server 互不串台：各自的工具只打自己的端点。
    assert.equal(fake.kimi.length, 1)
    assert.equal(fake.deepseek.length, 1)
  } finally {
    await kernel.dispose()
    await fake.close()
  }
})

test('停用的 server 不注册工具，另一个引擎照常可用', async () => {
  const fake = await startFakeSearch()
  const kernel = await makeKernel(fake.port, {
    kimiKey: 'kimi-key',
    deepseekKey: 'ds-key',
    disableDeepseek: true,
  })
  try {
    assert.ok(kernel.tools.get('kimi_web_search'), 'Kimi 工具应保留')
    assert.equal(kernel.tools.get('deepseek_web_search'), undefined, '停用后不应注册 DeepSeek 工具')

    const kimi = await toolOf(kernel, 'kimi_web_search').execute({ query: '只走 Kimi' }, execFor())
    assert.equal(kimi.ok, true, kimi.content)
    assert.equal(fake.kimi.length, 1)
    assert.equal(fake.deepseek.length, 0)
  } finally {
    await kernel.dispose()
    await fake.close()
  }
})

test('strict 模式下缺 Key 只报自己的配置提示，不回退到另一个引擎', async () => {
  const fake = await startFakeSearch()
  const kernel = await makeKernel(fake.port)
  try {
    const kimi = await toolOf(kernel, 'kimi_web_search').execute({ query: '没有 Key' }, execFor())
    assert.equal(kimi.ok, false)
    assert.match(kimi.content, /KIMI_API_KEY/u)
    assert.match(kimi.content, /停用/u)

    const deepseek = await toolOf(kernel, 'deepseek_web_search').execute({ query: '没有 Key' }, execFor())
    assert.equal(deepseek.ok, false)
    assert.match(deepseek.content, /DEEPSEEK_API_KEY/u)

    assert.equal(fake.kimi.length, 0)
    assert.equal(fake.deepseek.length, 0)
  } finally {
    await kernel.dispose()
    await fake.close()
  }
})
