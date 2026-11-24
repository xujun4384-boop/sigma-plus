import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { gzipSync } from 'node:zlib'
import { Kernel, createLogger, type SkillRegistry } from '@sigma-plus/core'
import { readTarGz } from '../src/archive.ts'
import { loadCatalogs, type MarketEntry } from '../src/catalog.ts'
import {
  installBundle,
  installEntry,
  listInstalled,
  uninstallBundle,
  uninstallEntry,
} from '../src/installer.ts'
import { InstalledStore } from '../src/installed.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function tempDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

/** 写一个最小可加载插件：注册一个工具和一条 RPC，并声明一个界面。 */
async function writePlugin(dir: string, id: string, options: { kind?: string } = {}): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'plugin.json'), JSON.stringify({
    id,
    name: id,
    version: '1.0.0',
    kind: options.kind ?? 'tool',
    entry: './index.ts',
    inject: ['tools', 'rpc'],
    permissions: ['service:tools', `rpc:${id}:state`],
    ui: {
      panels: [{ id: 'state', title: '状态', source: { operation: 'state' } }],
    },
  }), 'utf8')
  await writeFile(join(dir, 'index.ts'), [
    "export const inject = ['tools', 'rpc']",
    'export function apply(ctx) {',
    "  ctx.effect(() => ctx.require('tools').register({",
    "    name: 'market_echo',",
    "    description: '回声',",
    '    parameters: {},',
    "    execute: () => ({ ok: true, content: 'echo' }),",
    '  }))',
    "  ctx.effect(() => ctx.require('rpc').register(ctx, 'state', { execute: () => ({ ok: true }) }))",
    '}',
    '',
  ].join('\n'), 'utf8')
}

function tarHeader(name: string, size: number, type = '0'): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 'ascii')
  header.write('0000000\0', 108, 'ascii')
  header.write('0000000\0', 116, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii')
  header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 'ascii')
  header.write('        ', 148, 'ascii')
  header.write(type, 156, 'ascii')
  header.write('ustar\0', 257, 'ascii')
  header.write('00', 263, 'ascii')
  let sum = 0
  for (const byte of header) sum += byte
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  return header
}

function tarGz(files: Array<{ path: string; content: string }>): Buffer {
  const blocks: Buffer[] = []
  for (const file of files) {
    const data = Buffer.from(file.content, 'utf8')
    blocks.push(tarHeader(file.path, data.byteLength))
    blocks.push(data)
    const padding = (512 - (data.byteLength % 512)) % 512
    if (padding > 0) blocks.push(Buffer.alloc(padding))
  }
  blocks.push(Buffer.alloc(1024))
  return gzipSync(Buffer.concat(blocks))
}

function pluginBundle(id: string, name: string, version: string, dir: string): MarketEntry {
  return {
    id,
    name,
    version,
    catalog: 'test',
    components: [{ type: 'plugin', id, source: { dir } }],
  }
}

function urlBundle(id: string, url: string, sha256?: string): MarketEntry {
  return {
    id,
    name: id,
    version: '1.0.0',
    catalog: 'http',
    components: [{ type: 'plugin', id, source: { url, ...(sha256 ? { sha256 } : {}) } }],
  }
}

function memoryConfigs(initial: Record<string, Record<string, unknown>> = {}) {
  const state = new Map(Object.entries(initial))
  return {
    state,
    get: (pluginId: string): Record<string, unknown> => structuredClone(state.get(pluginId) ?? {}),
    set: async (pluginId: string, config: Record<string, unknown>): Promise<void> => {
      state.set(pluginId, structuredClone(config))
    },
  }
}

test('市场清单解析相对目录，跳过非法条目，同 id 后者覆盖', async () => {
  const root = await tempDir('sigma-market-catalog-')
  await writeFile(join(root, 'a.json'), JSON.stringify({
    plugins: [
      { id: 'demo', name: 'Demo', version: '1.0.0', source: { dir: 'plugins/demo' } },
      { id: 'Bad Id', name: '坏条目', version: '1.0.0', source: { dir: 'x' } },
    ],
  }), 'utf8')
  await writeFile(join(root, 'b.json'), JSON.stringify([
    { id: 'demo', name: 'Demo 新版', version: '2.0.0', source: { dir: 'plugins/demo' } },
  ]), 'utf8')

  const entries = await loadCatalogs([join(root, 'a.json'), join(root, 'b.json')], 5000, silent)
  assert.equal(entries.length, 1)
  assert.equal(entries[0]?.name, 'Demo 新版')
  assert.equal(entries[0]?.version, '2.0.0')
  const component = entries[0]?.components[0]
  assert.equal(component?.type, 'plugin')
  assert.equal(component?.type === 'plugin' ? component.source.dir : undefined, join(root, 'plugins', 'demo'))
})

test('从目录安装、拒绝重复、卸载后目录消失', async () => {
  const root = await tempDir('sigma-market-install-')
  const source = join(root, 'source')
  await writePlugin(source, 'demo-plugin')
  const installRoot = join(root, 'plugins')
  const entry = pluginBundle('demo-plugin', 'Demo', '1.0.0', source)

  const installed = await installEntry(entry, installRoot, 5000)
  assert.equal(installed.id, 'demo-plugin')
  assert.equal((await stat(join(installRoot, 'demo-plugin', 'plugin.json'))).isFile(), true)

  const listed = await listInstalled(installRoot)
  assert.deepEqual(listed.map((item) => item.id), ['demo-plugin'])

  await assert.rejects(() => installEntry(entry, installRoot, 5000), /已安装/u)

  await uninstallEntry('demo-plugin', installRoot)
  assert.deepEqual(await listInstalled(installRoot), [])
  await assert.rejects(() => uninstallEntry('demo-plugin', installRoot), /未安装/u)
})

test('安装前校验清单 id，并拒绝携带浏览器界面的市场插件', async () => {
  const root = await tempDir('sigma-market-validate-')
  const installRoot = join(root, 'plugins')

  const wrong = await tempDir('sigma-market-wrong-')
  await writePlugin(wrong, 'other-plugin')
  await assert.rejects(
    () => installEntry(pluginBundle('demo', 'D', '1', wrong), installRoot, 5000),
    /不匹配/u,
  )

  const ui = await tempDir('sigma-market-ui-')
  await writePlugin(ui, 'ui-demo', { kind: 'ui' })
  await assert.rejects(
    () => installEntry(pluginBundle('ui-demo', 'U', '1', ui), installRoot, 5000),
    /浏览器界面代码/u,
  )
  // 失败不留半成品。
  assert.deepEqual(await listInstalled(installRoot), [])
})

test('只有 trusted 能力包允许安装浏览器 UI 插件', async () => {
  const root = await tempDir('sigma-market-trusted-')
  const installRoot = join(root, 'plugins')
  const skills = join(root, 'skills')
  const store = new InstalledStore(join(root, 'market-installed.json'))
  await store.load()
  const configs = memoryConfigs()
  const ui = await tempDir('sigma-market-ui-trusted-')
  await writePlugin(ui, 'ui-demo', { kind: 'ui' })

  const denied: MarketEntry = { ...pluginBundle('ui-demo', 'U', '1', ui) }
  await assert.rejects(
    () => installBundle(denied, { plugins: installRoot, skills, timeoutMs: 5000, store, configs }),
    /浏览器界面代码/u,
  )

  const allowed: MarketEntry = { ...pluginBundle('ui-demo', 'U', '1', ui), trusted: true }
  const bundle = await installBundle(allowed, { plugins: installRoot, skills, timeoutMs: 5000, store, configs })
  assert.equal(bundle.components[0]?.type, 'plugin')
  assert.deepEqual((await listInstalled(installRoot)).map((item) => item.id), ['ui-demo'])
})

test('从 tar.gz 安装并校验 sha256，越界路径被拒绝', async () => {
  const root = await tempDir('sigma-market-archive-')
  const pluginJson = JSON.stringify({
    id: 'archive-demo',
    name: 'Archive',
    version: '1.0.0',
    kind: 'tool',
    entry: './index.ts',
  })
  const archive = tarGz([
    { path: 'plugin.json', content: pluginJson },
    { path: 'src/index.ts', content: 'export function apply() {}\n' },
  ])

  const server = createServer((request, response) => {
    if (request.url?.includes('evil')) {
      response.end(tarGz([
        { path: 'plugin.json', content: pluginJson },
        { path: '../escape.txt', content: 'bad' },
      ]))
      return
    }
    response.setHeader('content-type', 'application/gzip')
    response.end(archive)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = `http://127.0.0.1:${address.port}`
  const installRoot = join(root, 'plugins')

  try {
    const sha256 = createHash('sha256').update(archive).digest('hex')
    const installed = await installEntry(urlBundle('archive-demo', `${base}/demo.tar.gz`, sha256), installRoot, 5000)
    assert.equal(installed.id, 'archive-demo')
    assert.match(await readFile(join(installRoot, 'archive-demo', 'src/index.ts'), 'utf8'), /apply/u)

    await assert.rejects(
      () => installEntry(urlBundle('archive-demo-2', `${base}/demo.tar.gz`, '0'.repeat(64)), installRoot, 5000),
      /sha256/u,
    )

    await assert.rejects(
      () => installEntry(urlBundle('archive-demo-3', `${base}/evil.tar.gz`), installRoot, 5000),
      /越界路径/u,
    )
    await assert.rejects(() => stat(join(root, 'escape.txt')), /ENOENT/u)
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('未配置 sources 时默认读取项目内置清单', async () => {
  const root = await tempDir('sigma-market-default-')
  await mkdir(join(root, 'market'), { recursive: true })
  await writeFile(join(root, 'market', 'catalog.json'), JSON.stringify({
    version: 1,
    plugins: [{
      id: 'demo',
      name: 'Demo',
      version: '1.0.0',
      source: { dir: 'packages/demo' },
    }],
  }), 'utf8')
  const profilePath = join(root, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{ id: 'plugin-market', path: join(process.cwd(), 'plugins', 'plugin-market') }],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot: root, profilePath, homeDir: root, logger: silent })
  await kernel.load()
  try {
    const catalog = await kernel.rpc.invoke('plugin-market', 'catalog') as Array<{ id: string }>
    assert.deepEqual(catalog.map((item) => item.id), ['demo'])
  } finally {
    await kernel.dispose()
  }
})

test('能力包安装技能组件并写入安装记录', async () => {
  const root = await tempDir('sigma-market-skill-')
  const source = join(root, 'source-skill')
  await mkdir(source, { recursive: true })
  await writeFile(join(source, 'SKILL.md'), [
    '---',
    'name: fengniao',
    'description: 企业查询',
    '---',
    '先用 search 拿 entid。',
    '',
  ].join('\n'), 'utf8')

  const plugins = join(root, 'plugins')
  const skills = join(root, 'skills')
  const store = new InstalledStore(join(root, 'market-installed.json'))
  await store.load()
  const configs = memoryConfigs()
  const entry: MarketEntry = {
    id: 'fengniao',
    name: '风鸟企业查询',
    version: '0.1.0',
    catalog: 'test',
    components: [{ type: 'skill', source: { dir: source } }],
  }

  const bundle = await installBundle(entry, { plugins, skills, timeoutMs: 5000, store, configs })
  assert.equal((await stat(join(skills, 'fengniao', 'SKILL.md'))).isFile(), true)
  assert.deepEqual(bundle.components.map((item) => item.type), ['skill'])
  assert.equal(store.get('fengniao')?.version, '0.1.0')

  const saved = JSON.parse(await readFile(join(root, 'market-installed.json'), 'utf8')) as {
    bundles: Array<{ id: string }>
  }
  assert.deepEqual(saved.bundles.map((item) => item.id), ['fengniao'])

  await uninstallBundle(bundle, { plugins, skills }, store, configs)
  await assert.rejects(() => stat(join(skills, 'fengniao')), /ENOENT/u)
  assert.equal(store.get('fengniao'), undefined)
})

test('能力包组件失败时回滚已安装内容', async () => {
  const root = await tempDir('sigma-market-rollback-')
  const pluginSource = join(root, 'plugin')
  await writePlugin(pluginSource, 'demo-plugin')
  const badSkill = join(root, 'bad-skill')
  await mkdir(badSkill, { recursive: true })
  await writeFile(join(badSkill, 'README.md'), '缺少 SKILL.md', 'utf8')

  const plugins = join(root, 'plugins')
  const skills = join(root, 'skills')
  const store = new InstalledStore(join(root, 'market-installed.json'))
  await store.load()
  const configs = memoryConfigs()

  const broken: MarketEntry = {
    id: 'broken',
    name: 'Broken',
    version: '1.0.0',
    catalog: 'test',
    components: [
      { type: 'plugin', id: 'demo-plugin', source: { dir: pluginSource } },
      { type: 'skill', source: { dir: badSkill } },
    ],
  }
  await assert.rejects(
    () => installBundle(broken, { plugins, skills, timeoutMs: 5000, store, configs }),
    /SKILL\.md/u,
  )
  await assert.rejects(() => stat(join(plugins, 'demo-plugin')), /ENOENT/u)
  assert.equal(store.get('broken'), undefined)
})

test('MCP 组件写入 mcp-client 配置，卸载时移除', async () => {
  const root = await tempDir('sigma-market-mcp-')
  const skillSource = join(root, 'skill')
  await mkdir(skillSource, { recursive: true })
  await writeFile(join(skillSource, 'SKILL.md'), '---\nname: demo\n---\n正文\n', 'utf8')

  const plugins = join(root, 'plugins')
  const skills = join(root, 'skills')
  const store = new InstalledStore(join(root, 'market-installed.json'))
  await store.load()
  const configs = memoryConfigs({
    'mcp-client': { servers: [{ id: 'existing', command: 'node' }] },
  })

  const entry: MarketEntry = {
    id: 'demo-bundle',
    name: 'Demo Bundle',
    version: '1.0.0',
    catalog: 'test',
    components: [
      {
        type: 'mcp',
        id: 'demo',
        config: {
          id: 'demo',
          transport: 'stdio',
          command: 'node',
          args: ['${projectRoot}/mcp/demo/index.mjs'],
          env: { DEMO_KEY: '${credential:DEMO_KEY}' },
        },
      },
      { type: 'skill', source: { dir: skillSource } },
    ],
  }

  const bundle = await installBundle(entry, { plugins, skills, timeoutMs: 5000, store, configs })
  assert.deepEqual(bundle.components.map((item) => item.type), ['mcp', 'skill'])
  const saved = configs.get('mcp-client') as { servers: Array<{ id: string }> }
  assert.deepEqual(saved.servers.map((item) => item.id), ['existing', 'demo'])
  const installed = await stat(join(skills, 'demo-bundle', 'SKILL.md'))
  assert.equal(installed.isFile(), true)

  await uninstallBundle(bundle, { plugins, skills }, store, configs)
  const after = configs.get('mcp-client') as { servers: Array<{ id: string }> }
  assert.deepEqual(after.servers.map((item) => item.id), ['existing'])
  await assert.rejects(() => stat(join(skills, 'demo-bundle')), /ENOENT/u)
  assert.equal(store.get('demo-bundle'), undefined)
})

test('MCP 配置含未知 settingsSchema 字段时拒绝安装', async () => {
  const root = await tempDir('sigma-market-bad-mcp-')
  const store = new InstalledStore(join(root, 'market-installed.json'))
  await store.load()
  const configs = memoryConfigs({
    'mcp-client': { servers: [{ id: 'existing', command: 'node' }] },
  })
  const entry: MarketEntry = {
    id: 'bad-bundle',
    name: 'Bad Bundle',
    version: '1.0.0',
    catalog: 'test',
    components: [{
      type: 'mcp',
      id: 'bad',
      config: {
        id: 'bad',
        transport: 'stdio',
        command: 'node',
        args: ['${projectRoot}/mcp/bad/index.mjs'],
        settingsSchema: [
          { credential: 'BAD_KEY', label: 'Bad Key', type: 'text', required: true },
        ],
      },
    }],
  }

  await assert.rejects(
    () => installBundle(entry, {
      plugins: join(root, 'plugins'),
      skills: join(root, 'skills'),
      timeoutMs: 5000,
      store,
      configs,
    }),
    /未知字段 required/u,
  )
  const saved = configs.get('mcp-client') as { servers: Array<{ id: string }> }
  assert.deepEqual(saved.servers.map((item) => item.id), ['existing'])
  assert.equal(store.get('bad-bundle'), undefined)
})

test('市场安装的技能能被 skill-filesystem 发现', async () => {
  const root = await tempDir('sigma-market-skill-discover-')
  const source = join(root, 'source-skill')
  await mkdir(source, { recursive: true })
  await writeFile(join(source, 'SKILL.md'), [
    '---',
    'name: fengniao',
    'description: 企业查询技能',
    '---',
    '正文',
    '',
  ].join('\n'), 'utf8')

  const plugins = join(root, 'plugins')
  const skills = join(root, 'skills')
  const store = new InstalledStore(join(root, 'market-installed.json'))
  await store.load()
  await installBundle({
    id: 'fengniao',
    name: '风鸟企业查询',
    version: '0.1.0',
    catalog: 'test',
    components: [{ type: 'skill', source: { dir: source } }],
  }, { plugins, skills, timeoutMs: 5000, store, configs: memoryConfigs() })

  const projectRoot = process.cwd()
  const profilePath = join(root, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{ id: 'skill-filesystem', path: join(projectRoot, 'plugins', 'skill-filesystem') }],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: root, logger: silent })
  await kernel.load()
  try {
    const registry = kernel.ctx.require<SkillRegistry>('skills')
    const skill = await registry.load(root, 'fengniao')
    assert.ok(skill, '市场安装的技能应被扫描到')
    assert.equal(skill.description, '企业查询技能')
  } finally {
    await kernel.dispose()
  }
})

test('内置风鸟清单解析为 MCP + 技能双组件', async () => {
  const entries = await loadCatalogs([join(process.cwd(), 'market', 'catalog.json')], 5000, silent)
  const fengniao = entries.find((item) => item.id === 'fengniao')
  assert.ok(fengniao, '内置清单应包含风鸟')
  assert.deepEqual(fengniao.components.map((item) => item.type), ['mcp', 'skill'])
  const mcp = fengniao.components[0]
  assert.equal(mcp?.type, 'mcp')
  if (mcp?.type === 'mcp') {
    assert.equal(mcp.id, 'fengniao')
    assert.deepEqual(mcp.config.args, ['${projectRoot}/mcp/fengniao/index.mjs'])
    assert.deepEqual(mcp.config.env, { FENGNIAO_API_KEY: '${credential:FENGNIAO_API_KEY}' })
  }
  const skill = fengniao.components[1]
  assert.equal(skill?.type, 'skill')
  if (skill?.type === 'skill') {
    assert.equal(
      skill.source.dir,
      join(process.cwd(), 'market', 'skills', 'fengniao'),
    )
  }
})

test('内置 office 清单解析为一个 MCP + 四份技能', async () => {
  const entries = await loadCatalogs([join(process.cwd(), 'market', 'catalog.json')], 5000, silent)
  const office = entries.find((item) => item.id === 'office')
  assert.ok(office, '内置清单应包含 office')
  assert.deepEqual(office.components.map((item) => item.type), ['mcp', 'skill', 'skill', 'skill', 'skill'])

  const mcp = office.components[0]
  assert.equal(mcp?.type, 'mcp')
  if (mcp?.type === 'mcp') {
    assert.equal(mcp.id, 'office')
    assert.equal(mcp.config.toolPrefix, '')
    assert.deepEqual(mcp.config.args, ['${projectRoot}/mcp/office/server.py'])
  }

  const skills = office.components.filter((item) => item.type === 'skill')
  assert.deepEqual(skills.map((item) => item.id), [
    'office-docx',
    'office-xlsx',
    'office-pdf',
    'office-pptx',
  ])
})

test('内核从宿主额外目录发现市场插件，并暴露声明式界面与操作', async () => {
  const projectRoot = process.cwd()
  const root = await tempDir('sigma-market-kernel-')
  const source = join(root, 'source')
  await writePlugin(source, 'market-demo')
  const installRoot = join(root, 'plugins')
  await installEntry(pluginBundle('market-demo', 'Demo', '1.0.0', source), installRoot, 5000)

  const profilePath = join(root, 'profile.json')
  await writeFile(profilePath, JSON.stringify({ plugins: [] }), 'utf8')
  const kernel = await Kernel.create({
    projectRoot,
    profilePath,
    homeDir: root,
    discoverDirs: [installRoot],
    logger: silent,
  })
  await kernel.load()
  try {
    assert.ok(kernel.tools.get('market_echo'), '安装目录里的插件应被加载')
    const info = kernel.describePlugins().find((plugin) => plugin.id === 'market-demo')
    assert.ok(info)
    assert.equal(info.ui?.panels[0]?.source.operation, 'state')
    assert.equal(info.operations[0]?.name, 'state')
  } finally {
    await kernel.dispose()
  }
})
