import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { loadUiPlugins, renderShellHtml, resolvePluginConfig } from '../src/index.ts'

test('UI 加载器保留正式 Manifest 中的权限声明', async () => {
  const plugins = await loadUiPlugins(process.cwd(), join(process.cwd(), 'profiles', 'ui.json'))
  const mcp = plugins.find((plugin) => plugin.id === 'ui-mcp')
  assert.ok(mcp)
  assert.deepEqual(mcp.permissions, ['rpc:mcp-client:state', 'rpc:mcp-catalog:parse'])
  assert.ok(plugins.every((plugin) => plugin.kind === 'ui'))
})

test('UI 插件声明 configSchema 后自动获得 schema 默认配置', async () => {
  const plugins = await loadUiPlugins(process.cwd(), join(process.cwd(), 'profiles', 'ui.json'))
  const compact = plugins.find((plugin) => plugin.id === 'ui-layout-compact')
  assert.ok(compact)
  assert.ok(compact.configSchema, '应保留 configSchema 供设置页渲染')
  assert.equal(compact.config.rightWidth, 340)
})

test('市场安装目录里的 UI 插件会被扫描，非 UI 清单被跳过', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-ui-scan-'))
  const installRoot = join(home, 'plugins')
  const uiDir = join(installRoot, 'ui-demo')
  await mkdir(uiDir, { recursive: true })
  await writeFile(join(uiDir, 'plugin.json'), JSON.stringify({
    id: 'ui-demo',
    name: '演示界面',
    version: '0.1.0',
    kind: 'ui',
    runtime: 'browser',
    entry: './index.ts',
    permissions: ['rpc:demo:state'],
  }), 'utf8')
  await writeFile(join(uiDir, 'index.ts'), 'export default { id: "ui-demo" }\n', 'utf8')

  const toolDir = join(installRoot, 'tool-demo')
  await mkdir(toolDir, { recursive: true })
  await writeFile(join(toolDir, 'plugin.json'), JSON.stringify({
    id: 'tool-demo',
    name: '内核工具',
    version: '0.1.0',
    kind: 'tool',
  }), 'utf8')

  const plugins = await loadUiPlugins(
    process.cwd(),
    join(process.cwd(), 'profiles', 'ui.json'),
    [installRoot],
  )
  const demo = plugins.find((plugin) => plugin.id === 'ui-demo')
  assert.ok(demo, '应扫描到市场安装的 UI 插件')
  assert.deepEqual(demo.permissions, ['rpc:demo:state'])
  assert.equal(plugins.some((plugin) => plugin.id === 'tool-demo'), false)
})

test('有效配置按 profile → 用户覆盖 → schema 默认值合并', () => {
  const schema = {
    type: 'object' as const,
    properties: {
      width: { type: 'integer' as const, default: 300 },
      nested: {
        type: 'object' as const,
        properties: {
          left: { type: 'integer' as const, default: 1 },
          right: { type: 'integer' as const, default: 2 },
        },
      },
    },
    additionalProperties: false,
  }

  assert.deepEqual(
    resolvePluginConfig(schema, { nested: { left: 10 } }, { nested: { right: 20 } }),
    { width: 300, nested: { left: 10, right: 20 } },
  )
  // 没有 schema 时按字面合并，不凭空补字段。
  assert.deepEqual(resolvePluginConfig(undefined, { a: 1 }, { b: 2 }), { a: 1, b: 2 })
})

test('Web 壳把有效配置注入启动数据并转义尖括号', () => {
  const html = renderShellHtml([{
    id: 'demo',
    entry: '/tmp/demo.ts',
    permissions: [],
    config: { note: '<script>' },
  }])
  assert.match(html, /window\.__SIGMA_UI__ = /u)
  assert.match(html, /"id":"demo"/u)
  assert.match(html, /"config":\{"note":"\\u003cscript>"\}/u)
  assert.equal(html.includes('window.__SIGMA_UI__ = '), true)
})
