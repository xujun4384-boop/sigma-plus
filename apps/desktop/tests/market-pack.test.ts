import assert from 'node:assert/strict'
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger } from '@sigma-plus/core'
import { packPlugin } from '../../../scripts/pack-plugin.ts'
import { installEntry } from '../../../plugins/plugin-market/src/installer.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

test('打包生成可安装产物、压缩包与清单条目', async () => {
  const projectRoot = process.cwd()
  const root = await mkdtemp(join(tmpdir(), 'sigma-pack-'))
  const packagesDir = join(root, 'market', 'packages')
  const catalogPath = join(root, 'market', 'catalog.json')

  const packed = await packPlugin({
    pluginDir: join(projectRoot, 'plugins', 'tool-todo'),
    packagesDir,
    catalogPath,
    projectRoot,
  })
  assert.equal(packed.id, 'tool-todo')
  assert.equal((await stat(join(packed.dir, 'plugin.json'))).isFile(), true)
  assert.equal((await stat(join(packed.dir, 'dist', 'index.mjs'))).isFile(), true)
  assert.equal((await stat(packed.archive)).isFile(), true)
  assert.match(packed.sha256, /^[0-9a-f]{64}$/u)

  const manifest = JSON.parse(await readFile(join(packed.dir, 'plugin.json'), 'utf8')) as {
    entry?: string
  }
  assert.equal(manifest.entry, './dist/index.mjs')
  const code = await readFile(join(packed.dir, 'dist', 'index.mjs'), 'utf8')
  assert.doesNotMatch(code, /from\s+['"]@sigma-plus\/core['"]/u, '依赖应被打进单文件')

  const catalog = JSON.parse(await readFile(catalogPath, 'utf8')) as {
    plugins: Array<{ id: string; source: { dir: string }; permissions?: string[] }>
  }
  const entry = catalog.plugins.find((item) => item.id === 'tool-todo')
  assert.ok(entry)
  assert.equal(entry.source.dir, 'packages/tool-todo-0.1.0')
  assert.deepEqual(entry.permissions, ['rpc:tool-todo:*', 'service:tools', 'service:session'])

  // 再打包一个插件，清单按 id 累积而不是覆盖。
  await packPlugin({
    pluginDir: join(projectRoot, 'plugins', 'tool-ask-user'),
    packagesDir,
    catalogPath,
    projectRoot,
  })
  const merged = JSON.parse(await readFile(catalogPath, 'utf8')) as { plugins: Array<{ id: string }> }
  assert.deepEqual(merged.plugins.map((item) => item.id), ['tool-ask-user', 'tool-todo'])
})

test('打包产物安装后能被内核发现并注册工具', async () => {
  const projectRoot = process.cwd()
  const root = await mkdtemp(join(tmpdir(), 'sigma-pack-install-'))
  const packagesDir = join(root, 'market', 'packages')
  const catalogPath = join(root, 'market', 'catalog.json')
  const packed = await packPlugin({
    pluginDir: join(projectRoot, 'plugins', 'tool-todo'),
    packagesDir,
    catalogPath,
    projectRoot,
  })

  const installRoot = join(root, 'plugins')
  await installEntry({
    id: 'tool-todo',
    name: '任务列表工具',
    version: '0.1.0',
    catalog: 'test',
    components: [{ type: 'plugin', id: 'tool-todo', source: { dir: packed.dir } }],
  }, installRoot, 5000)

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
    assert.ok(kernel.tools.get('todo_write'), '打包后的插件应注册 todo_write')
  } finally {
    await kernel.dispose()
  }
})
