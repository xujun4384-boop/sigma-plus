import assert from 'node:assert/strict'
import test from 'node:test'
import { parseInboundMessages } from '../src/ilink.ts'

test('解析 getUpdates 文本、语音转文字并保留去重字段', () => {
  const now = '2026-12-18T00:00:00.000Z'
  const messages = parseInboundMessages([
    {
      message_id: 'msg-1',
      seq: 11,
      message_type: 1,
      from_user_id: 'user-a',
      context_token: 'ctx-1',
      create_time_ms: 1_700_000_000_000,
      item_list: [{ type: 1, text_item: { text: '你好管家' } }],
    },
    {
      seq: 12,
      message_type: 1,
      from_user_id: 'user-a',
      item_list: [{ type: 3, voice_item: { text: '语音转出来的文字' } }],
    },
    {
      seq: 13,
      message_type: 1,
      item_list: [{ type: 2, msg_id: 'item-image' }],
    },
    {
      seq: 14,
      message_type: 2,
      message_id: 'msg-bot',
      item_list: [{ type: 1, text_item: { text: '机器人消息' } }],
    },
    null,
  ], now)

  assert.equal(messages.length, 4)
  assert.deepEqual(messages[0], {
    messageId: 'msg-1',
    seq: 11,
    messageType: 1,
    fromUserId: 'user-a',
    contextToken: 'ctx-1',
    text: '你好管家',
    createTimeMs: 1_700_000_000_000,
    receivedAt: now,
  })
  assert.equal(messages[1]?.text, '语音转出来的文字')
  assert.equal(messages[1]?.messageId, undefined)
  assert.equal(messages[2]?.text, undefined)
  assert.equal(messages[2]?.messageId, 'item-image')
  assert.equal(messages[3]?.messageId, 'msg-bot')
  assert.equal(messages[3]?.messageType, 2)
  assert.equal(messages[3]?.text, '机器人消息')
})

test('非数组输入返回空列表', () => {
  assert.deepEqual(parseInboundMessages(undefined), [])
  assert.deepEqual(parseInboundMessages({}), [])
})
