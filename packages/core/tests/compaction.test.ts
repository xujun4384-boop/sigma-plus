import assert from 'node:assert/strict'
import test from 'node:test'
import {
  COMPACTION_PREFIX,
  SESSION_EVENT,
  applyCompaction,
  replayMessages,
  type LlmMessage,
  type SessionEvent,
} from '@sigma-plus/core'

const messages: LlmMessage[] = [
  { role: 'system', content: '系统提示' },
  { role: 'user', content: '一' },
  { role: 'assistant', content: [{ type: 'text', text: '二' }] },
  { role: 'user', content: '三' },
]

test('折叠后保留 system 与尾部，摘要插在正文最前', () => {
  const next = applyCompaction(messages, { summary: '摘要', keepCount: 2 })

  assert.equal(next.length, 4)
  assert.equal(next[0]?.role, 'system')
  assert.equal(next[1]?.role, 'user')
  assert.ok(next[1]?.role === 'user' && next[1].content.includes(COMPACTION_PREFIX))
  assert.equal(next[2]?.role, 'assistant')
  assert.equal(next[3]?.role, 'user')
})

test('尾巴不从工具结果开始：调用已被摘要，结果不该悬空', () => {
  const input: LlmMessage[] = [
    { role: 'user', content: '一' },
    { role: 'assistant', content: [{ type: 'toolCall', id: 'c1', name: 'read', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'c1', name: 'read', content: '内容' },
  ]

  const kept = applyCompaction(input, { summary: '摘要', keepCount: 2 })
  assert.equal(kept.length, 3, '两条成对的调用与结果都应保留')

  const shifted = applyCompaction(input, { summary: '摘要', keepCount: 1 })
  assert.equal(shifted.length, 1, '只留工具结果时应被丢弃')
  assert.ok(shifted[0]?.role === 'user' && shifted[0].content.includes(COMPACTION_PREFIX))
})

test('回放时折叠压缩事件，结果与 loop 一致', () => {
  const events: SessionEvent[] = [
    { seq: 1, ts: '', sessionId: 's', type: SESSION_EVENT.message, data: { message: { role: 'user', content: '一' } } },
    { seq: 2, ts: '', sessionId: 's', type: SESSION_EVENT.compaction, data: { summary: '摘要', keepCount: 1 } },
    { seq: 3, ts: '', sessionId: 's', type: SESSION_EVENT.message, data: { message: { role: 'assistant', content: [{ type: 'text', text: '二' }] } } },
  ]

  const replayed = replayMessages(events)

  assert.equal(replayed.length, 3)
  assert.ok(replayed[0]?.role === 'user' && replayed[0].content.includes(COMPACTION_PREFIX))
  // 摘要是宿主给模型看的消息：必须带来源标记，聊天区据此不把它当成用户新输入。
  assert.equal(replayed[0]?.source?.kind, 'compaction')
  assert.equal(replayed[1]?.role, 'user')
  assert.equal(replayed[2]?.role, 'assistant')
})
