import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { writeFile } from 'node:fs/promises'
import { CredentialStore, Kernel, createLogger } from '@sigma-plus/core'
import { resolveCredentials, resolvePaths } from '../src/resolve.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

test('路径占位符按内核目录解析', () => {
  const resolved = resolvePaths({
    args: ['${projectRoot}/mcp/fengniao/index.mjs'],
    cwd: '${homeDir}/workspace',
  }, { projectRoot: '/app', homeDir: '/home/user' })
  assert.deepEqual(resolved, {
    args: ['/app/mcp/fengniao/index.mjs'],
    cwd: '/home/user/workspace',
  })
})

test('可选凭据占位符缺失时解析为空串，必需凭据仍然报错', () => {
  const store = new CredentialStore({
    file: join(tmpdir(), `sigma-cred-${Date.now()}.json`),
    env: { PRESENT_KEY: 'present' },
  })
  assert.deepEqual(resolveCredentials({
    present: '${credential:PRESENT_KEY}',
    optional: '${credential:MISSING_KEY?}',
  }, store), { present: 'present', optional: '' })
  assert.throws(
    () => resolveCredentials({ required: '${credential:MISSING_KEY}' }, store),
    /缺少凭据/u,
  )
})

test('风鸟 MCP server 启动并注册 12 个工具', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-fengniao-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{
      id: 'mcp-client',
      path: join(projectRoot, 'plugins', 'mcp-client'),
      config: {
        servers: [{
          id: 'fengniao',
          // 风鸟工具名本身已带 fengniao_ 前缀，显式空串避免二次加前缀。
          toolPrefix: '',
          command: 'node',
          args: ['${projectRoot}/mcp/fengniao/index.mjs'],
          env: { FENGNIAO_API_KEY: 'test-key' },
        }],
      },
    }],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    const state = await kernel.rpc.invoke('mcp-client', 'state') as {
      servers: Array<{ id: string; tools: string[]; error?: string }>
    }
    const server = state.servers.find((item) => item.id === 'fengniao')
    assert.ok(server)
    assert.equal(server.error, undefined)
    assert.equal(server.tools.length, 12)
    assert.ok(kernel.tools.get('fengniao_search'))
    assert.ok(kernel.tools.get('fengniao_admin_penalty'))
  } finally {
    await kernel.dispose()
  }
})
