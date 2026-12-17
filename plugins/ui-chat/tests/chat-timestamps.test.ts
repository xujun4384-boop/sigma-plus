import assert from 'node:assert/strict'
import test from 'node:test'
import { formatChatTimestamp } from '../src/index.ts'

test('聊天时间保留月日与时分，同年省略年份', () => {
  const now = new Date(2026, 11, 16, 18, 0)
  assert.equal(formatChatTimestamp('2026-12-15T09:05:08'), '12-15 09:05')
  assert.equal(formatChatTimestamp('2026-12-15T09:05:08', now), '12-15 09:05')
})

test('跨年聊天时间保留年份', () => {
  const now = new Date(2026, 0, 1, 8, 0)
  assert.equal(formatChatTimestamp('2025-12-31T23:59:08', now), '2025-12-31 23:59')
})

test('缺失或非法时间不会显示伪时间', () => {
  assert.equal(formatChatTimestamp(undefined), '')
  assert.equal(formatChatTimestamp('not-a-date'), '')
})
