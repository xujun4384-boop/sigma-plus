import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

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

function startServer(root: string): {
  request(method: string, params?: unknown): Promise<RpcResponse>
  close(): void
} {
  const proc = spawn(process.execPath, [join(process.cwd(), 'mcp', 'plugin-author', 'index.mjs')], {
    env: { ...process.env, AUTHOR_PROJECT_ROOT: root },
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = new Map<number, (message: RpcResponse) => void>()
  createInterface({ input: proc.stdout }).on('line', (line) => {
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
    }, 15000)
  })
  return {
    request,
    close: () => proc.kill(),
  }
}

function parseToolText(response: RpcResponse): Record<string, unknown> {
  return JSON.parse(response.result?.content?.[0]?.text ?? '{}') as Record<string, unknown>
}

test('插件作者：创建 Skill、MCP、登记市场并校验', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-author-test-'))
  const client = startServer(root)
  try {
    const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
    assert.equal(init.result?.serverInfo?.name, 'sigma-plugin-author')

    const status = parseToolText(await client.request('tools/call', { name: 'author_status', arguments: {} }))
    assert.equal(status.project_root, root)

    const skill = await client.request('tools/call', {
      name: 'author_skill_create',
      arguments: {
        id: 'demo-skill',
        description: '演示技能',
        whenToUse: '演示时使用',
        body: '## 用法\n\n调用 demo_tool。',
      },
    })
    assert.equal(skill.result?.isError, undefined)
    const skillText = await readFile(join(root, 'market', 'skills', 'demo-skill', 'SKILL.md'), 'utf8')
    assert.match(skillText, /^---\nname: demo-skill/u)
    assert.match(skillText, /whenToUse: 演示时使用/u)

    const mcp = await client.request('tools/call', {
      name: 'author_mcp_create',
      arguments: {
        id: 'demo-mcp',
        name: '演示 MCP',
        description: '演示用 MCP',
        tool_name: 'demo_mcp_ping',
      },
    })
    assert.equal(mcp.result?.isError, undefined)
    const mcpPath = join(root, 'mcp', 'demo-mcp', 'index.mjs')
    assert.match(await readFile(mcpPath, 'utf8'), /demo_mcp_ping/u)

    const write = await client.request('tools/call', {
      name: 'author_mcp_write_file',
      arguments: { id: 'demo-mcp', file: 'README.md', content: '# demo\n' },
    })
    assert.equal(write.result?.isError, undefined)

    const register = await client.request('tools/call', {
      name: 'author_catalog_register',
      arguments: {
        id: 'demo-mcp',
        name: '演示 MCP',
        description: '演示用 MCP',
        permissions: ['network:api.example.com'],
        env: { DEMO_API_KEY: '${credential:DEMO_API_KEY?}' },
        settings_schema: [
          { credential: 'DEMO_REGION', label: '默认区域', type: 'text', required: true },
        ],
        include_mcp: true,
        include_skill: false,
        timeout_ms: 120000,
      },
    })
    assert.equal(register.result?.isError, undefined)
    const catalog = JSON.parse(await readFile(join(root, 'market', 'catalog.json'), 'utf8')) as {
      plugins: Array<{
        id: string
        components: Array<{ config?: { settingsSchema?: Array<Record<string, unknown>> } }>
      }>
    }
    assert.equal(catalog.plugins[0]?.id, 'demo-mcp')
    assert.equal(catalog.plugins[0]?.components.length, 1)
    const schema = catalog.plugins[0]?.components[0]?.config?.settingsSchema
    assert.equal(schema?.[0]?.credential, 'DEMO_REGION')
    assert.equal(Object.hasOwn(schema?.[0] ?? {}, 'required'), false)

    const validate = parseToolText(await client.request('tools/call', {
      name: 'author_validate',
      arguments: { id: 'demo-mcp' },
    }))
    assert.equal(validate.ok, true)
    assert.deepEqual(validate.issues, [])

    const duplicate = await client.request('tools/call', {
      name: 'author_mcp_create',
      arguments: { id: 'demo-mcp', description: '重复' },
    })
    assert.equal(duplicate.result?.isError, true)
    assert.match(duplicate.result?.content?.[0]?.text ?? '', /已存在/u)

    const traversal = await client.request('tools/call', {
      name: 'author_mcp_write_file',
      arguments: { id: 'demo-mcp', file: '../escape.txt', content: 'x' },
    })
    assert.equal(traversal.result?.isError, true)
    assert.match(traversal.result?.content?.[0]?.text ?? '', /越界|相对路径/u)
  } finally {
    client.close()
    await rm(root, { recursive: true, force: true })
  }
})
