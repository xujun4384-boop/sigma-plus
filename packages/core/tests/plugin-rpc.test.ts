import assert from 'node:assert/strict'
import test from 'node:test'
import { Context, PermissionSet } from '../src/context.ts'
import { PermissionError } from '../src/errors.ts'
import { PluginRpcRegistry } from '../src/plugin-rpc.ts'

function plugin(id: string, permissions: string[] = []): Context {
  return new Context({ scope: id, pluginId: id, permissions: new PermissionSet(permissions) })
}

test('插件操作按 Context 身份注册，授权后调用并校验参数', async () => {
  const rpc = new PluginRpcRegistry()
  const provider = plugin('calculator', ['rpc:calculator:add'])
  const caller = plugin('ui-calculator', ['rpc:calculator:add'])
  rpc.register<{ left: number; right: number }, number>(provider, 'add', {
    inputSchema: {
      type: 'object',
      required: ['left', 'right'],
      properties: { left: { type: 'number' }, right: { type: 'number' } },
      additionalProperties: false,
    },
    execute: ({ left, right }) => left + right,
  })

  assert.equal(await rpc.invoke('calculator', 'add', { left: 2, right: 3 }, caller), 5)
  await assert.rejects(
    () => rpc.invoke('calculator', 'add', { left: 2 }, caller),
    /参数不合法/u,
  )
})

test('未授权调用会被拒绝且不会执行插件代码', async () => {
  const rpc = new PluginRpcRegistry()
  let executed = false
  rpc.register(plugin('secret', ['rpc:secret:read']), 'read', {
    execute: () => {
      executed = true
      return 'secret'
    },
  })

  await assert.rejects(
    () => rpc.invoke('secret', 'read', {}, plugin('other')),
    (error: unknown) => error instanceof PermissionError && /rpc:secret:read/u.test(error.message),
  )
  assert.equal(executed, false)
})

test('提供方未声明权限或缺少 Context 身份时不能注册', () => {
  const rpc = new PluginRpcRegistry()
  assert.throws(() => rpc.register(plugin('demo'), 'state', { execute: () => true }), PermissionError)
  assert.throws(() => rpc.register(new Context({ scope: 'anonymous' }), 'state', {
    execute: () => true,
  }), /Context/u)
})

test('操作可以声明稳定能力权限，提供方与调用方都必须持有', async () => {
  const rpc = new PluginRpcRegistry()
  rpc.register(plugin('documents', ['documents:read']), 'read', {
    permission: 'documents:read',
    execute: () => 'content',
  })
  assert.equal(await rpc.invoke('documents', 'read', {}, plugin('reader', ['documents:read'])), 'content')
  await assert.rejects(() => rpc.invoke('documents', 'read', {}, plugin('other', ['rpc:documents:read'])), PermissionError)
})

test('未知插件操作被拒绝，宿主显式调用不受 UI 权限限制', async () => {
  const rpc = new PluginRpcRegistry()
  await assert.rejects(() => rpc.invoke('absent', 'run'), /未知插件操作: absent.run/u)
  rpc.register(plugin('host-service', ['rpc:host-service:run']), 'run', { execute: () => 'done' })
  assert.equal(await rpc.invoke('host-service', 'run'), 'done')
})

test('撤销注册后插件操作不可调用，同名操作可重新注册', async () => {
  const rpc = new PluginRpcRegistry()
  const provider = plugin('demo', ['rpc:demo:state'])
  const caller = plugin('ui-demo', ['rpc:demo:state'])
  const disposable = rpc.register(provider, 'state', { execute: () => 'first' })
  assert.equal(await rpc.invoke('demo', 'state', {}, caller), 'first')

  await disposable.dispose()
  await assert.rejects(() => rpc.invoke('demo', 'state', {}, caller), /未知插件操作/u)

  rpc.register(provider, 'state', { execute: () => 'second' })
  assert.equal(await rpc.invoke('demo', 'state', {}, caller), 'second')
})

test('操作清单带权限与参数 schema，撤销后同步移除', async () => {
  const rpc = new PluginRpcRegistry()
  const disposable = rpc.register(plugin('demo', ['rpc:demo:*']), 'status', {
    description: '读取状态',
    inputSchema: {
      type: 'object',
      properties: { sessionId: { type: 'string' } },
      additionalProperties: false,
    },
    execute: () => ({ ok: true }),
  })

  const operations = rpc.describe('demo')
  assert.equal(operations.length, 1)
  assert.equal(operations[0]?.name, 'status')
  assert.equal(operations[0]?.permission, 'rpc:demo:status')
  assert.equal(operations[0]?.description, '读取状态')
  assert.deepEqual(operations[0]?.inputSchema?.properties, { sessionId: { type: 'string' } })
  assert.deepEqual(rpc.describe('absent'), [])

  await disposable.dispose()
  assert.deepEqual(rpc.describe('demo'), [])
})

test('权限支持前缀通配', () => {
  assert.equal(new PermissionSet(['rpc:mcp-client:*']).has('rpc:mcp-client:state'), true)
  assert.equal(new PermissionSet(['rpc:mcp-client:*']).has('rpc:mcp-catalog:parse'), false)
  assert.equal(new PermissionSet(['rpc:*']).has('rpc:x:y'), true)
  assert.equal(new PermissionSet(['*']).has('任意权限'), true)
  assert.equal(new PermissionSet(['rpc:x:y']).has('rpc:x'), false)
})

test('声明权限后进入受限模式，敏感服务需要显式授权；未声明保持兼容', () => {
  const root = new Context({ scope: 'kernel', permissions: new PermissionSet(['*']) })
  root.provide('tools', {})

  const restricted = root.child('restricted', ['rpc:x:y'])
  assert.throws(() => restricted.require('tools'), PermissionError)

  const allowed = root.child('allowed', ['service:tools'])
  assert.ok(allowed.require('tools'))

  const legacy = root.child('legacy')
  assert.ok(legacy.require('tools'))
})
