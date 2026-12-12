import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionEvent } from '../src/session-types.ts'
import { countUnreadReplies } from '../src/unread.ts'

/** 构造一条最小事件；这里只关心类型与时间。 */
function event(ts: string, type: string): SessionEvent {
  return { seq: 1, ts, sessionId: 'session-a', type, data: {} }
}

test('没有阅读记录时不算未读', () => {
  assert.equal(countUnreadReplies([event('2026-01-02T00:00:00.000Z', 'turn/end')], undefined), 0)
})

test('只统计阅读位置之后结束的回合', () => {
  const events = [
    event('2026-01-01T10:00:00.000Z', 'turn/end'),
    event('2026-01-01T11:00:00.000Z', 'turn/end'),
    event('2026-01-01T12:00:00.000Z', 'turn/end'),
  ]
  assert.equal(countUnreadReplies(events, '2026-01-01T10:30:00.000Z'), 2)
  assert.equal(countUnreadReplies(events, '2026-01-01T12:00:00.000Z'), 0)
})

test('运行中的回合和其它事件不计入未读', () => {
  const events = [
    event('2026-01-01T10:00:00.000Z', 'turn/start'),
    event('2026-01-01T10:00:01.000Z', 'message'),
    event('2026-01-01T10:00:02.000Z', 'tool/result'),
    event('2026-01-01T10:00:03.000Z', 'turn/end'),
    // 新一轮已经开始但还没结束：等它收尾后才会变成 2。
    event('2026-01-01T10:00:04.000Z', 'turn/start'),
  ]
  assert.equal(countUnreadReplies(events, '2026-01-01T09:59:00.000Z'), 1)
})
