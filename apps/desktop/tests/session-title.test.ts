import assert from 'node:assert/strict'
import test from 'node:test'
import { SESSION_EVENT, type SessionEvent } from '@sigma-plus/core'
import { sessionTitleFromEvents } from '../src/session-title.ts'

function event(seq: number, type: string, data: unknown): SessionEvent {
  return { seq, ts: '2026-01-01T00:00:00.000Z', sessionId: 's', type, data }
}

function userMessage(seq: number, content: string, source?: { kind: string }): SessionEvent {
  return event(seq, SESSION_EVENT.message, {
    message: { role: 'user', content, ...(source ? { source } : {}) },
  })
}

function compaction(seq: number, summary: string): SessionEvent {
  return event(seq, SESSION_EVENT.compaction, { summary, keepCount: 1 })
}

test('标题取第一条人类消息', () => {
  const events = [userMessage(1, '  帮我把这个文件改一下  '), userMessage(2, '再改一次')]
  assert.equal(sessionTitleFromEvents(events), '帮我把这个文件改一下')
})

test('压缩之后标题仍然取原来那句，不是 [对话摘要]', () => {
  const events = [
    userMessage(1, '我想重构登录模块'),
    userMessage(2, '顺便补单测'),
    compaction(3, '1. 原始目标：重构登录模块\n2. 约束与偏好：不能改 core'),
    userMessage(4, '继续'),
  ]
  // 回放后的第一条会是摘要消息；标题必须绕过它。
  assert.equal(sessionTitleFromEvents(events), '我想重构登录模块')
})

test('只有摘要、没有人类消息时标题为空（回退到会话 id）', () => {
  const events = [compaction(1, '摘要正文')]
  assert.equal(sessionTitleFromEvents(events), '')
})

test('宿主注入的消息不参与标题', () => {
  const events = [
    userMessage(1, '[回合预算] 本轮最多允许 100 次模型调用', { kind: 'iteration-budget' }),
    userMessage(2, '[对话摘要] 更早的内容已压缩为下面的摘要：', { kind: 'compaction' }),
    userMessage(3, '[命令已结束] npm run build'),
    userMessage(4, '真正的第一句'),
  ]
  assert.equal(sessionTitleFromEvents(events), '真正的第一句')
})

test('附件引用前缀不进取标题，只留用户写的那句', () => {
  const content = '以下文件已附加到本轮对话，请先用 read 工具读取：\n- a.ts\n- b.ts\n帮我看看这两个文件'
  const events = [userMessage(1, content)]
  assert.equal(sessionTitleFromEvents(events), '帮我看看这两个文件')
})

test('显式标了 source.kind=user 的人类消息仍算标题', () => {
  const events = [userMessage(1, '你好', { kind: 'user' })]
  assert.equal(sessionTitleFromEvents(events), '你好')
})

test('长标题会被截断，换行会被压平', () => {
  const events = [userMessage(1, `第一行\n第二行 ${'x'.repeat(200)}`)]
  const title = sessionTitleFromEvents(events, 20)
  assert.ok(title.length <= 21)
  assert.ok(title.startsWith('第一行 第二行'))
})
