import assert from 'node:assert/strict'
import test from 'node:test'
import { uiRpcPermissions, validateManifest } from '../src/manifest.ts'

const base = {
  id: 'market-demo',
  name: '市场示例',
  version: '0.1.0',
  kind: 'tool',
}

test('声明式界面通过清单校验', () => {
  const manifest = validateManifest({
    ...base,
    ui: {
      slot: 'files',
      title: '示例',
      panels: [
        {
          id: 'status',
          title: '状态',
          view: 'table',
          fields: ['name', 'status'],
          source: { operation: 'status', params: { sessionId: '${sessionId}' }, pollMs: 2000 },
        },
      ],
      actions: [{ label: '刷新', operation: 'refresh', confirm: true }],
    },
  }, 'test')
  assert.equal(manifest.ui?.panels[0]?.id, 'status')
})

test('声明式界面拒绝未知视图与缺失的数据源', () => {
  assert.throws(() => validateManifest({
    ...base,
    ui: { panels: [{ id: 'a', title: 'A', view: 'chart', source: { operation: 'x' } }] },
  }, 'test'), /取值必须是/u)

  assert.throws(() => validateManifest({
    ...base,
    ui: { panels: [{ id: 'a', title: 'A', source: {} }] },
  }, 'test'), /operation/u)

  assert.throws(() => validateManifest({
    ...base,
    ui: { panels: [] },
  }, 'test'), /至少需要 1 项/u)
})

test('声明式界面拒绝未知字段，避免市场插件塞私货', () => {
  assert.throws(() => validateManifest({
    ...base,
    ui: { panels: [{ id: 'a', title: 'A', source: { operation: 'x' }, script: 'alert(1)' }] },
  }, 'test'), /不允许的额外字段/u)
})

test('按 ui 声明推导界面所需的 RPC 权限', () => {
  const permissions = uiRpcPermissions('market-demo', {
    panels: [
      { id: 'a', title: 'A', source: { operation: 'status' } },
      { id: 'b', title: 'B', source: { operation: 'status' } },
      { id: 'c', title: 'C', source: { operation: 'list' } },
    ],
    actions: [{ label: '刷新', operation: 'refresh' }],
  })
  assert.deepEqual(permissions, [
    'rpc:market-demo:status',
    'rpc:market-demo:list',
    'rpc:market-demo:refresh',
  ])
  assert.deepEqual(uiRpcPermissions('market-demo', undefined), [])
})
