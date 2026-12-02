import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { SlotRegistry } from '../src/slots.ts'

test('overlay 贡献进入浮层清单，不进普通插槽', () => {
  const registry = new SlotRegistry()
  registry.register({
    id: 'mascot.overlay',
    slot: 'overlay',
    chrome: 'overlay',
    render: () => undefined,
  })
  assert.equal(registry.overlays().length, 1)
  assert.equal(registry.overlays()[0]?.id, 'mascot.overlay')
  // 浮层有自己的清单，不会混进按插槽取用的面板里。
  assert.equal(registry.contributions('overlay').length, 1)
})

test('panel 贡献不算浮层', () => {
  const registry = new SlotRegistry()
  registry.register({
    id: 'todo.panel',
    slot: 'files',
    chrome: 'panel',
    render: () => undefined,
  })
  assert.equal(registry.overlays().length, 0)
})

test('浮层按 order 排序', () => {
  const registry = new SlotRegistry()
  registry.register({ id: 'b', slot: 'overlay', order: 20, chrome: 'overlay', render: () => undefined })
  registry.register({ id: 'a', slot: 'overlay', order: 10, chrome: 'overlay', render: () => undefined })
  assert.deepEqual(registry.overlays().map((item) => item.id), ['a', 'b'])
})

test('卸载插件后浮层一并消失', () => {
  const registry = new SlotRegistry()
  const handle = registry.registerPlugin({
    id: 'ui-mascot',
    contributions: [{ id: 'mascot.overlay', slot: 'overlay', chrome: 'overlay', render: () => undefined }],
  })
  assert.equal(registry.overlays().length, 1)
  handle.dispose()
  assert.equal(registry.overlays().length, 0)
})
