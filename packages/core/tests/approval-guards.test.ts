import assert from 'node:assert/strict'
import test from 'node:test'
import { ApprovalBroker } from '../src/approval.ts'
import { GuardRegistry } from '../src/guards.ts'

test('护栏按顺序短路：拒绝优先，ask 次之，无人表态则放行', async () => {
  const guards = new GuardRegistry()
  guards.register({ name: 'later', order: 200, check: () => ({ kind: 'deny', reason: '后面这条拒绝' }) })
  guards.register({ name: 'first', order: 10, check: () => ({ kind: 'ask', reason: '先问一下' }) })

  const decision = await guards.check({ origin: 'agent', action: 'shell', facts: {} })
  assert.deepEqual(decision, { kind: 'deny', reason: '后面这条拒绝' })

  const onlyAsk = new GuardRegistry()
  onlyAsk.register({ name: 'ask', check: () => ({ kind: 'ask', reason: '需要批准' }) })
  assert.deepEqual(
    await onlyAsk.check({ origin: 'user', action: 'shell', facts: {} }),
    { kind: 'ask', reason: '需要批准' },
  )

  const empty = new GuardRegistry()
  assert.deepEqual(await empty.check({ origin: 'user', action: 'shell', facts: {} }), { kind: 'allow' })
})

test('撤销护栏后不再参与判定', async () => {
  const guards = new GuardRegistry()
  const disposable = guards.register({ name: 'temp', check: () => ({ kind: 'deny', reason: '临时拒绝' }) })
  assert.equal((await guards.check({ origin: 'agent', action: 'shell', facts: {} })).kind, 'deny')

  await disposable.dispose()
  assert.equal((await guards.check({ origin: 'agent', action: 'shell', facts: {} })).kind, 'allow')
})

test('审批：允许一次、拒绝与超时', async () => {
  const broker = new ApprovalBroker()
  const requested: string[] = []
  broker.onRequest((request) => requested.push(request.id))

  const allowed = broker.request({ title: '执行命令', timeoutMs: 5_000 })
  assert.equal(requested.length, 1)
  broker.settle(requested[0] as string, 'allowed-once')
  assert.equal(await allowed, 'allowed-once')

  const rejected = broker.request({ title: '执行命令', timeoutMs: 5_000 })
  const pending = broker.pending()
  assert.equal(pending.length, 1)
  broker.settle(pending[0]?.id ?? '', 'rejected')
  assert.equal(await rejected, 'rejected')

  assert.equal(await broker.request({ title: '执行命令', timeoutMs: 10 }), 'timeout')
  assert.deepEqual(broker.pending(), [])
})

test('内核卸载时把等待中的审批按拒绝结算', async () => {
  const broker = new ApprovalBroker()
  const waiting = broker.request({ title: '执行命令', timeoutMs: 60_000 })
  broker.dispose()
  assert.equal(await waiting, 'rejected')
})
