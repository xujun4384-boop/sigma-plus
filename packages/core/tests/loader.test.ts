import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, mergeProfiles, type Profile } from '../src/loader.ts'
import { createLogger } from '../src/logger.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function makeKernel(plugins: unknown[], projectRoot: string): Promise<Kernel> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-kernel-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({ plugins }), 'utf8')
  return Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
}

test('内核按服务依赖激活插件，卸载后不残留服务与工具', async () => {
  const projectRoot = process.cwd()
  const kernel = await makeKernel([
    {
      id: 'provider-mock',
      path: join(projectRoot, 'plugins', 'provider-mock'),
      config: { turns: [{ text: 'ok' }] },
    },
    { id: 'tool-todo', path: join(projectRoot, 'plugins', 'tool-todo') },
    { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
  ], projectRoot)

  await kernel.load()

  assert.deepEqual(
    kernel.pluginStates.map((state) => `${state.id}:${state.status}`),
    ['provider-mock:active', 'tool-todo:active', 'agent-loop:active'],
  )
  assert.ok(kernel.tools.get('todo_write'))
  assert.ok(kernel.ctx.has('llm'))
  assert.ok(kernel.ctx.has('agent'))

  await kernel.dispose()

  assert.equal(kernel.tools.size, 0)
  assert.equal(kernel.ctx.has('agent'), false)
  assert.equal(kernel.ctx.has('llm'), false)
})

test('依赖服务始终缺失时只隔离该插件，其余能力继续加载', async () => {
  const projectRoot = process.cwd()
  const pluginDir = await mkdtemp(join(tmpdir(), 'sigma-broken-'))
  await writeFile(join(pluginDir, 'plugin.json'), JSON.stringify({
    id: 'broken-tool',
    name: 'Broken',
    version: '0.1.0',
    kind: 'tool',
    entry: './index.ts',
  }), 'utf8')
  await writeFile(join(pluginDir, 'index.ts'), [
    "export const inject = ['missing-service']",
    'export function apply() {}',
    '',
  ].join('\n'), 'utf8')

  const kernel = await makeKernel([
    { id: 'broken-tool', path: pluginDir },
    { id: 'tool-todo', path: join(projectRoot, 'plugins', 'tool-todo') },
  ], projectRoot)

  await kernel.load()
  try {
    const broken = kernel.describePlugins().find((plugin) => plugin.id === 'broken-tool')
    assert.equal(broken?.status, 'failed')
    assert.deepEqual(broken?.missing, ['missing-service'])
    assert.match(broken?.error ?? '', /missing-service/u)
    // 一个插件坏掉不影响同批次的其它插件。
    assert.equal(
      kernel.describePlugins().find((plugin) => plugin.id === 'tool-todo')?.status,
      'active',
    )
    assert.ok(kernel.tools.get('todo_write'))
  } finally {
    await kernel.dispose()
  }
})

test('插件准备阶段失败被隔离，并记录可读原因', async () => {
  const projectRoot = process.cwd()
  const goodDir = await mkdtemp(join(tmpdir(), 'sigma-good-'))
  await writeFile(join(goodDir, 'plugin.json'), JSON.stringify({
    id: 'good-tool', name: 'Good', version: '0.1.0', kind: 'tool', entry: './index.ts',
  }), 'utf8')
  await writeFile(join(goodDir, 'index.ts'), 'export function apply() {}\n', 'utf8')
  const badDir = await mkdtemp(join(tmpdir(), 'sigma-bad-entry-'))
  await writeFile(join(badDir, 'plugin.json'), JSON.stringify({
    id: 'bad-entry', name: 'Bad', version: '0.1.0', kind: 'tool', entry: './missing.ts',
  }), 'utf8')

  const kernel = await makeKernel([
    { id: 'good-tool', path: goodDir },
    { id: 'bad-entry', path: badDir },
  ], projectRoot)

  await kernel.load()
  try {
    const plugins = kernel.describePlugins()
    assert.equal(plugins.find((plugin) => plugin.id === 'good-tool')?.status, 'active')
    const bad = plugins.find((plugin) => plugin.id === 'bad-entry')
    assert.equal(bad?.status, 'failed')
    assert.match(bad?.error ?? '', /missing\.ts/u)
  } finally {
    await kernel.dispose()
  }
})

test('被禁用的插件仍出现在 describePlugins 中，但不激活', async () => {
  const projectRoot = process.cwd()
  const kernel = await makeKernel([
    {
      id: 'provider-mock',
      path: join(projectRoot, 'plugins', 'provider-mock'),
      config: { turns: [{ text: 'ok' }] },
    },
    { id: 'tool-todo', path: join(projectRoot, 'plugins', 'tool-todo'), enabled: false },
    { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
  ], projectRoot)

  await kernel.load()
  try {
    assert.equal(kernel.tools.size, 0)
    const todo = kernel.describePlugins().find((plugin) => plugin.id === 'tool-todo')
    assert.ok(todo)
    assert.equal(todo.enabled, false)
    assert.equal(todo.status, 'disabled')
    assert.ok(todo.configSchema, '禁用插件也应带配置 schema')
  } finally {
    await kernel.dispose()
  }
})

test('覆盖层里没有 path 的条目被忽略，基础 profile 仍然严格要求 path', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-override-'))
  const profilePath = join(home, 'base.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: { turns: [{ text: 'ok' }] },
      },
    ],
  }), 'utf8')
  await writeFile(join(home, 'profile.json'), JSON.stringify({
    plugins: [
      { id: 'ui-font', config: { scale: 1 } },
      { id: 'provider-mock', enabled: true },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    assert.deepEqual(kernel.pluginStates.map((state) => state.id), ['provider-mock'])
  } finally {
    await kernel.dispose()
  }

  // 基础 profile 少写 path 依然要报错，避免把清单错误静默吞掉。
  const brokenHome = await mkdtemp(join(tmpdir(), 'sigma-override-broken-'))
  const brokenPath = join(brokenHome, 'base.json')
  await writeFile(brokenPath, JSON.stringify({ plugins: [{ id: 'missing-path' }] }), 'utf8')
  const broken = await Kernel.create({ projectRoot, profilePath: brokenPath, homeDir: brokenHome, logger: silent })
  await assert.rejects(() => broken.load(), /缺少 path/u)
})

test('describePlugins 暴露声明式界面与已注册操作', async () => {
  const projectRoot = process.cwd()
  const dir = await mkdtemp(join(tmpdir(), 'sigma-declarative-ui-'))
  await writeFile(join(dir, 'plugin.json'), JSON.stringify({
    id: 'declarative-demo',
    name: '声明式示例',
    version: '0.1.0',
    kind: 'tool',
    entry: './index.ts',
    inject: ['rpc'],
    permissions: ['rpc:declarative-demo:state'],
    ui: {
      panels: [{ id: 'state', title: '状态', view: 'json', source: { operation: 'state' } }],
    },
  }), 'utf8')
  await writeFile(join(dir, 'index.ts'), [
    "export const inject = ['rpc']",
    'export function apply(ctx) {',
    "  const rpc = ctx.require('rpc')",
    "  ctx.effect(() => rpc.register(ctx, 'state', { execute: () => ({ ok: true }) }))",
    '}',
    '',
  ].join('\n'), 'utf8')

  const kernel = await makeKernel([{ id: 'declarative-demo', path: dir }], projectRoot)
  await kernel.load()
  try {
    const info = kernel.describePlugins().find((plugin) => plugin.id === 'declarative-demo')
    assert.ok(info)
    assert.equal(info.ui?.panels[0]?.source.operation, 'state')
    assert.equal(info.operations[0]?.name, 'state')
    assert.equal(info.operations[0]?.permission, 'rpc:declarative-demo:state')
  } finally {
    await kernel.dispose()
  }
})

test('mergeProfiles 按 id 覆盖并深合并 config', () => {
  const base: Profile = {
    plugins: [
      { id: 'a', path: 'plugins/a', config: { x: 1, nested: { y: 1 } } },
      { id: 'b', path: 'plugins/b' },
    ],
  }
  const patch: Profile = {
    plugins: [
      { id: 'a', enabled: false, config: { nested: { z: 2 } } },
      { id: 'c', path: 'plugins/c' },
    ],
  }

  const merged = mergeProfiles(base, patch)
  assert.deepEqual(merged.plugins.map((entry) => entry.id), ['a', 'b', 'c'])
  assert.equal(merged.plugins[0]?.path, 'plugins/a')
  assert.equal(merged.plugins[0]?.enabled, false)
  assert.deepEqual(merged.plugins[0]?.config, { x: 1, nested: { y: 1, z: 2 } })
})

async function writePlugin(root: string, id: string, options: { broken?: boolean; runtime?: string } = {}): Promise<string> {
  const dir = join(root, id)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'plugin.json'), JSON.stringify({
    id,
    name: id,
    version: '0.1.0',
    kind: 'tool',
    ...(options.runtime ? { runtime: options.runtime } : { entry: './index.ts' }),
  }), 'utf8')
  if (options.runtime === 'python') {
    await writeFile(join(dir, 'plugin.py'), 'plugin = None\n', 'utf8')
  } else {
    await writeFile(join(dir, 'index.ts'), options.broken
      ? 'export function apply() { throw new Error("boom") }\n'
      : 'export function apply() {}\n', 'utf8')
  }
  return dir
}

async function makeDiscoveryKernel(root: string, profile: unknown): Promise<Kernel> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-discovery-home-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify(profile), 'utf8')
  return Kernel.create({ projectRoot: process.cwd(), profilePath, homeDir: home, logger: silent })
}

test('discover 目录自动扫描插件，显式条目优先且同 id 不重复', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-discovery-'))
  const alphaDir = await writePlugin(root, 'alpha')
  await writePlugin(root, 'beta')

  const kernel = await makeDiscoveryKernel(root, {
    discover: [root],
    plugins: [{ id: 'alpha', path: alphaDir, config: { flag: true } }],
  })

  await kernel.load()
  try {
    assert.deepEqual(
      kernel.pluginStates.map((state) => `${state.id}:${state.status}`),
      ['alpha:active', 'beta:active'],
    )
    const alpha = kernel.describePlugins().find((plugin) => plugin.id === 'alpha')
    assert.deepEqual(alpha?.config, { flag: true }, '显式条目的配置应生效')
  } finally {
    await kernel.dispose()
  }
})

test('发现的插件激活失败不阻断内核', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-discovery-broken-'))
  await writePlugin(root, 'good')
  await writePlugin(root, 'bad', { broken: true })

  const kernel = await makeDiscoveryKernel(root, { discover: [root], plugins: [] })
  await kernel.load()
  try {
    const states = kernel.pluginStates
    assert.equal(states.find((state) => state.id === 'good')?.status, 'active')
    assert.equal(states.find((state) => state.id === 'bad')?.status, 'failed')
  } finally {
    await kernel.dispose()
  }
})

test('插件缺少运行时只标记失败，不影响启动', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-discovery-runtime-'))
  await writePlugin(root, 'py-only', { runtime: 'python' })
  await writePlugin(root, 'node-only')

  const kernel = await makeDiscoveryKernel(root, { discover: [root], plugins: [] })
  await kernel.load()
  try {
    const states = kernel.pluginStates
    assert.equal(states.find((state) => state.id === 'node-only')?.status, 'active')
    assert.equal(states.find((state) => state.id === 'py-only')?.status, 'failed')
  } finally {
    await kernel.dispose()
  }
})
