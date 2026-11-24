import assert from 'node:assert/strict'
import test from 'node:test'
import { SlotRegistry } from '../src/slots.ts'

test('插槽贡献按 order 排序，single 只保留第一个', () => {
  const registry = new SlotRegistry()
  registry.declare({ name: 'sidebar' })
  registry.declare({ name: 'status', kind: 'single' })

  registry.register({ id: 'sidebar.b', slot: 'sidebar', order: 20, render() {} })
  registry.register({ id: 'sidebar.a', slot: 'sidebar', order: 10, render() {} })
  registry.register({ id: 'status.late', slot: 'status', order: 20, render() {} })
  registry.register({ id: 'status.early', slot: 'status', order: 10, render() {} })

  assert.deepEqual(registry.contributions('sidebar').map((item) => item.id), ['sidebar.a', 'sidebar.b'])
  assert.deepEqual(registry.contributions('status').map((item) => item.id), ['status.early'])
})

test('未声明插槽会自动声明，重复贡献 id 会被拒绝', () => {
  const registry = new SlotRegistry()

  registry.register({ id: 'auto', slot: 'auto-slot', render() {} })
  assert.deepEqual(registry.slots().map((slot) => slot.name), ['auto-slot'])
  assert.equal(registry.contributions('auto-slot').length, 1)

  registry.register({ id: 'dup', slot: 'auto-slot', render() {} })
  assert.throws(
    () => registry.register({ id: 'dup', slot: 'auto-slot', render() {} }),
    /重复/u,
  )
})

test('卸载 UI 插件会移除它声明的贡献与插槽', () => {
  const registry = new SlotRegistry()
  const handle = registry.registerPlugin({
    id: 'demo',
    slots: [{ name: 'sidebar' }, { name: 'panel', kind: 'single' }],
    contributions: [
      { id: 'demo.a', slot: 'sidebar', render() {} },
      { id: 'demo.b', slot: 'panel', render() {} },
    ],
  })

  assert.equal(registry.contributions('sidebar').length, 1)
  assert.equal(registry.contributions('panel').length, 1)
  assert.equal(registry.slots().length, 2)

  handle.dispose()

  assert.equal(registry.contributions('sidebar').length, 0)
  assert.equal(registry.contributions('panel').length, 0)
  assert.equal(registry.slots().length, 0)
})

test('布局贡献按 order 排序，卸载插件会移除布局', () => {
  const registry = new SlotRegistry()
  const handle = registry.registerPlugin({
    id: 'layout-demo',
    layouts: [
      { id: 'layout.late', order: 20, render() {} },
      { id: 'layout.early', order: 10, render() {} },
    ],
  })

  assert.deepEqual(registry.layouts().map((layout) => layout.id), ['layout.early', 'layout.late'])

  assert.throws(
    () => registry.registerLayout({ id: 'layout.early', render() {} }),
    /重复/u,
  )

  handle.dispose()
  assert.equal(registry.layouts().length, 0)
})
