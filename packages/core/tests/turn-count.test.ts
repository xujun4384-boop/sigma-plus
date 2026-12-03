import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import type { LlmMessage } from '../src/llm.ts'
import { countConversationTurns } from '../src/session-types.ts'

/**
 * 会话列表显示的是「轮」，不是「条」。
 * 一轮任务里模型会先输出几段过程旁白、再调工具、最后才给结论；
 * 按条数算会把一轮放大成十几条，看起来像聊了几十句。
 */

const user = (text: string): LlmMessage => ({ role: 'user', content: text })
const narration = (text: string): LlmMessage => ({
  role: 'assistant',
  content: [{ type: 'text', text }, { type: 'toolCall', id: 'c1', name: 'read', arguments: '{}' }],
})
const answer = (text: string): LlmMessage => ({ role: 'assistant', content: [{ type: 'text', text }] })
const toolResult = (): LlmMessage => ({ role: 'tool', toolCallId: 'c1', name: 'read', content: 'ok' })

test('一轮任务里的多段旁白只算一轮', () => {
  const messages: LlmMessage[] = [
    user('帮我改个文件'),
    narration('先看看目录'),
    toolResult(),
    narration('再看这个文件'),
    toolResult(),
    narration('开始改'),
    answer('改好了'),
  ]
  assert.equal(countConversationTurns(messages), 1)
})

test('两轮对话就是两轮', () => {
  const messages: LlmMessage[] = [
    user('第一件事'),
    narration('处理中'),
    answer('完成'),
    user('第二件事'),
    narration('处理中'),
    toolResult(),
    answer('也完成了'),
  ]
  assert.equal(countConversationTurns(messages), 2)
})

test('宿主注入的用户消息不算一轮', () => {
  const messages: LlmMessage[] = [
    { role: 'user', content: '<system-reminder>\n[技能目录] ...\n</system-reminder>', source: { kind: 'skill-catalog' } },
    user('真正的问题'),
    { role: 'user', content: '[回合预算] 还剩 39 次', source: { kind: 'iteration-budget' } },
    answer('回答'),
  ]
  assert.equal(countConversationTurns(messages), 1)
})

test('没有 source 的旧版后台回执也不算一轮', () => {
  const messages: LlmMessage[] = [
    user('跑个构建'),
    narration('开始构建'),
    user('[命令已结束] npm run build\n(无输出)\n[exit code: 0]'),
    answer('构建完成'),
  ]
  assert.equal(countConversationTurns(messages), 1)
})

test('空会话是零轮；只有助手回复也不成轮', () => {
  assert.equal(countConversationTurns([]), 0)
  assert.equal(countConversationTurns([answer('我在')]), 0)
})

test('用户正文里提到这几个字仍算一轮', () => {
  const messages: LlmMessage[] = [user('为什么会出现 [命令已结束] 这种提示？'), answer('因为…')]
  assert.equal(countConversationTurns(messages), 1)
})
