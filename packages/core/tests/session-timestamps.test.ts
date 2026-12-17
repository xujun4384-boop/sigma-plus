import assert from 'node:assert/strict'
import test from 'node:test'
import { SESSION_EVENT, replaySessionMessages } from '@sigma-plus/core'
import type { SessionEvent } from '@sigma-plus/core'

test('历史回放给每条界面消息保留自己的事件时间', () => {
  const events: SessionEvent[] = [
    { seq: 1, ts: '2026-12-15T01:00:00.000Z', sessionId: 's', type: SESSION_EVENT.message, data: { message: { role: 'user', content: '问题' } } },
    { seq: 2, ts: '2026-12-15T01:00:02.000Z', sessionId: 's', type: SESSION_EVENT.message, data: { message: { role: 'assistant', content: [{ type: 'text', text: '回答' }] } } },
  ]
  const messages = replaySessionMessages(events)
  assert.deepEqual(messages.map((message) => message.timestamp), [events[0]?.ts, events[1]?.ts])
  assert.equal('timestamp' in (events[0]?.data as { message: object }).message, false)
})

test('上下文压缩后保留尾部原消息时间，摘要使用压缩事件时间', () => {
  const events: SessionEvent[] = [
    { seq: 1, ts: '2026-12-15T01:00:00.000Z', sessionId: 's', type: SESSION_EVENT.message, data: { message: { role: 'user', content: '旧问题' } } },
    { seq: 2, ts: '2026-12-15T01:00:02.000Z', sessionId: 's', type: SESSION_EVENT.message, data: { message: { role: 'assistant', content: [{ type: 'text', text: '旧回答' }] } } },
    { seq: 3, ts: '2026-12-15T02:00:00.000Z', sessionId: 's', type: SESSION_EVENT.compaction, data: { summary: '摘要', keepCount: 1 } },
    { seq: 4, ts: '2026-12-15T03:00:00.000Z', sessionId: 's', type: SESSION_EVENT.message, data: { message: { role: 'user', content: '新问题' } } },
  ]
  const messages = replaySessionMessages(events)
  assert.deepEqual(messages.map((message) => message.timestamp), [events[2]?.ts, events[1]?.ts, events[3]?.ts])
})
