import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLogger } from '@sigma-plus/core'
import { BUILTIN_ENTRIES, createCatalogService, parseMcpServers } from '../src/catalog.ts'
import { parseRegistryServers } from '../src/registry.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

test('解析 Claude 风格的 mcpServers', () => {
  const entries = parseMcpServers(JSON.stringify({
    mcpServers: {
      github: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${credential:GITHUB_TOKEN}' },
      },
      remote: {
        type: 'streamableHttp',
        url: 'https://example.com/mcp',
        headers: { Authorization: 'Bearer token' },
      },
    },
  }))

  assert.deepEqual(entries.map((entry) => entry.id), ['github', 'remote'])
  const github = entries[0]
  assert.equal(github?.name, 'github')
  assert.deepEqual(github?.config.args, ['-y', '@modelcontextprotocol/server-github'])
  assert.equal(github?.config.env?.GITHUB_PERSONAL_ACCESS_TOKEN, '${credential:GITHUB_TOKEN}')
  assert.equal(entries[1]?.config.transport, 'http')
  assert.equal(entries[1]?.config.url, 'https://example.com/mcp')
})

test('解析单个 server 定义与 servers 数组', () => {
  const single = parseMcpServers(JSON.stringify({
    id: 'demo',
    name: '演示',
    description: '单个定义',
    type: 'sse',
    url: 'https://example.com/sse',
  }))
  assert.equal(single.length, 1)
  assert.equal(single[0]?.id, 'demo')
  assert.equal(single[0]?.name, '演示')
  assert.equal(single[0]?.config.transport, 'sse')

  const list = parseMcpServers(JSON.stringify({
    servers: [
      { id: 'a', command: 'node', args: ['a.js', 42] },
      { id: 'b', name: 'B', command: 'node' },
      { id: 'broken', description: '缺少命令与地址' },
    ],
  }))
  assert.deepEqual(list.map((entry) => entry.id), ['a', 'b'])
  assert.deepEqual(list[0]?.config.args, ['a.js'])
})

test('缺 id 时用 map 的键作为 id，重复 id 后者覆盖', () => {
  const entries = parseMcpServers(JSON.stringify([
    { command: 'node', args: ['one'] },
    { id: 'x', command: 'node', args: ['first'] },
    { id: 'x', command: 'node', args: ['second'] },
  ]))
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.id, 'x')
  assert.deepEqual(entries[0]?.config.args, ['second'])
})

test('目录源可以覆盖内置模板', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-catalog-'))
  const file = join(dir, 'mcp.json')
  await writeFile(file, JSON.stringify({
    mcpServers: {
      deepwiki: { url: 'https://custom.example.com/mcp' },
      local: { command: 'node', args: ['server.js'] },
    },
  }), 'utf8')

  const service = createCatalogService({ sources: [file], officialRegistry: false }, silent)
  const entries = await service.list()

  assert.equal(entries.length, BUILTIN_ENTRIES.length + 1)
  const deepwiki = entries.find((entry) => entry.id === 'deepwiki')
  assert.equal(deepwiki?.config.url, 'https://custom.example.com/mcp')
  assert.equal(deepwiki?.source, `file:${file}`)
  assert.ok(entries.some((entry) => entry.id === 'local'))
})

test('损坏的目录源只记日志，不影响内置条目', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-catalog-'))
  const file = join(dir, 'broken.json')
  await writeFile(file, '{ not json', 'utf8')

  const service = createCatalogService({ sources: [file], officialRegistry: false }, silent)
  const entries = await service.list()
  assert.equal(entries.length, BUILTIN_ENTRIES.length)
})

test('registry 同一 server 多版本时优先 isLatest', () => {
  const source = 'registry:example'
  const entries = parseRegistryServers({
    servers: [
      {
        server: { name: 'x/y', version: '1.0.0', remotes: [{ type: 'sse', url: 'https://old.example.com/sse' }] },
        _meta: { 'io.modelcontextprotocol.registry/official': { isLatest: false } },
      },
      {
        server: { name: 'x/y', version: '2.0.0', remotes: [{ type: 'sse', url: 'https://new.example.com/sse' }] },
        _meta: { 'io.modelcontextprotocol.registry/official': { isLatest: true } },
      },
    ],
  }, source)

  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.config.url, 'https://new.example.com/sse')
})

test('registry 条目：remotes 映射成远程传输', () => {
  const entries = parseRegistryServers({
    servers: [{
      server: {
        name: 'io.github.example/remote',
        title: 'Remote 示例',
        description: '远程 server',
        remotes: [{
          type: 'streamable-http',
          url: 'https://example.com/mcp',
          headers: [{ name: 'Authorization', isRequired: true, isSecret: true }],
        }],
      },
    }],
  }, 'registry:example')

  assert.equal(entries.length, 1)
  const entry = entries[0]
  assert.equal(entry?.id, 'io_github_example_remote')
  assert.equal(entry?.name, 'Remote 示例')
  assert.equal(entry?.config.transport, 'http')
  assert.equal(entry?.config.url, 'https://example.com/mcp')
  assert.equal(entry?.config.headers?.Authorization, '${credential:Authorization}')
})

test('registry 条目：packages 映射成 npx / uvx 命令', () => {
  const entries = parseRegistryServers({
    servers: [
      {
        name: 'io.github.example/npm',
        packages: [{
          registryType: 'npm',
          identifier: '@scope/server',
          version: '1.2.3',
          packageArguments: [{ type: 'positional', value: '/tmp' }],
          environmentVariables: [
            { name: 'API_KEY', isRequired: true, isSecret: true },
            { name: 'MODE', value: 'fast' },
            { name: 'OPTIONAL', isRequired: false },
          ],
        }],
      },
      {
        server: {
          name: 'io.github.example/pypi',
          packages: [{ registryType: 'pypi', identifier: 'mcp-server-fetch' }],
        },
      },
      {
        server: {
          name: 'io.github.example/unsupported',
          packages: [{ registryType: 'nuget', identifier: 'Example.Server' }],
        },
      },
    ],
  }, 'registry:example')

  assert.deepEqual(entries.map((entry) => entry.id), ['io_github_example_npm', 'io_github_example_pypi'])

  const npm = entries[0]
  assert.equal(npm?.config.command, 'npx')
  assert.deepEqual(npm?.config.args, ['-y', '@scope/server@1.2.3', '/tmp'])
  assert.equal(npm?.config.env?.API_KEY, '${credential:API_KEY}')
  assert.equal(npm?.config.env?.MODE, 'fast')
  assert.equal(npm?.config.env?.OPTIONAL, undefined)

  const pypi = entries[1]
  assert.equal(pypi?.config.command, 'uvx')
  assert.deepEqual(pypi?.config.args, ['mcp-server-fetch'])
})
