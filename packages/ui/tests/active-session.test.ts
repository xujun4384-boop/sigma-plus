import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { trackActiveSession } from '../src/active-session.ts'
import { UiEventBusImpl } from '../src/events.ts'
import type { UiContext } from '../src/slots.ts'

function makeContext(getLastSessionId?: () => Promise<string | null>): {
  context: UiContext
  events: UiEventBusImpl
} {
  const events = new UiEventBusImpl()
  const context = {
    events,
    bridge: getLastSessionId ? { getLastSessionId } : undefined,
  } as unknown as UiContext
  return { context, events }
}

test('按当前会话匹配请求，未带会话 id 的宿主级请求始终匹配', async () => {
  const { context } = makeContext(async () => 'session-a')
  const tracker = trackActiveSession(context)
  await Promise.resolve()
  assert.equal(tracker.get(), 'session-a')
  assert.equal(tracker.matches('session-a'), true)
  assert.equal(tracker.matches('session-b'), false)
  assert.equal(tracker.matches(undefined), true)
  tracker.dispose()
})

test('实时事件先到时会压过迟到的初始值', async () => {
  let resolveInitial: (id: string | null) => void = () => undefined
  const initial = new Promise<string | null>((resolve) => {
    resolveInitial = resolve
  })
  const { context, events } = makeContext(() => initial)
  const tracker = trackActiveSession(context)
  events.emit('session/opened', { id: 'session-b' })
  resolveInitial('session-a')
  await Promise.resolve()
  assert.equal(tracker.get(), 'session-b')
  tracker.dispose()
})

test('切换工作区或回到新会话后清空当前会话', async () => {
  const { context, events } = makeContext(async () => 'session-a')
  const tracker = trackActiveSession(context)
  await Promise.resolve()
  const seen: Array<string | null> = []
  const off = tracker.onChange((id) => seen.push(id))
  // 订阅时立即回报当前状态。
  assert.deepEqual(seen, ['session-a'])
  events.emit('workspace/changed', {})
  assert.equal(tracker.get(), null)
  assert.equal(tracker.matches('session-a'), false)
  events.emit('session/opened', { id: 'session-c' })
  assert.equal(tracker.get(), 'session-c')
  assert.deepEqual(seen, ['session-a', null, 'session-c'])
  off()
  tracker.dispose()
})
