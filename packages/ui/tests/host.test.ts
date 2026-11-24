import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import test from 'node:test'
import { UiPluginHost } from '../src/host.ts'
import { SlotRegistry } from '../src/slots.ts'

const PLUGIN_MODULE = `
export default {
  id: 'demo',
  layouts: [{ id: 'layout-demo', render() {} }],
}
`

async function makeHost(config: Record<string, unknown>): Promise<{
  host: UiPluginHost
  registry: SlotRegistry
}> {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-ui-host-'))
  const file = join(dir, 'plugin.mjs')
  await writeFile(file, PLUGIN_MODULE, 'utf8')
  const registry = new SlotRegistry()
  const host = new UiPluginHost({
    registry,
    plugins: [{ id: 'demo', url: pathToFileURL(file).href, config }],
  })
  return { host, registry }
}

test('UI 插件按启动条目读取自己的配置，未声明时为空对象', async () => {
  const { host } = await makeHost({ width: 300 })
  await host.start()
  assert.deepEqual(host.getPluginConfig('demo'), { width: 300 })
  assert.deepEqual(host.getPluginConfig('absent'), {})
})

test('保存配置只重载目标插件，且不会重复注册', async () => {
  const { host, registry } = await makeHost({ width: 300 })
  await host.start()
  assert.equal(registry.layouts().length, 1)

  await host.reloadPlugin('demo', { width: 420 })
  assert.deepEqual(host.getPluginConfig('demo'), { width: 420 })
  assert.equal(registry.layouts().length, 1, '重载应先卸载再注册')
  assert.deepEqual(registry.layouts().map((layout) => layout.id), ['layout-demo'])
})

test('syncPlugins 就地加载新增插件并在条目消失时卸载', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-ui-sync-'))
  const first = join(dir, 'first.mjs')
  const second = join(dir, 'second.mjs')
  await writeFile(first, "export default { id: 'first', layouts: [{ id: 'layout-first', render() {} }] }\n", 'utf8')
  await writeFile(second, "export default { id: 'second', layouts: [{ id: 'layout-second', render() {} }] }\n", 'utf8')

  const registry = new SlotRegistry()
  const host = new UiPluginHost({
    registry,
    plugins: [{ id: 'first', url: pathToFileURL(first).href }],
  })
  await host.start()
  assert.deepEqual(registry.layouts().map((layout) => layout.id), ['layout-first'])

  await host.syncPlugins([
    { id: 'first', url: pathToFileURL(first).href },
    { id: 'second', url: pathToFileURL(second).href },
  ])
  assert.deepEqual(registry.layouts().map((layout) => layout.id), ['layout-first', 'layout-second'])

  await host.syncPlugins([{ id: 'second', url: pathToFileURL(second).href }])
  assert.deepEqual(registry.layouts().map((layout) => layout.id), ['layout-second'])
})

test('禁用插件期间保存配置只更新数据，不重新挂载', async () => {
  const { host, registry } = await makeHost({ width: 300 })
  await host.start()
  await host.setPluginEnabled('demo', false)
  assert.equal(registry.layouts().length, 0)

  await host.reloadPlugin('demo', { width: 460 })
  assert.equal(registry.layouts().length, 0)
  assert.deepEqual(host.getPluginConfig('demo'), { width: 460 })

  await host.setPluginEnabled('demo', true)
  assert.equal(registry.layouts().length, 1)
})
