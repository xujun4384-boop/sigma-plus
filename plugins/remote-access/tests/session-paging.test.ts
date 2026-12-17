import assert from 'node:assert/strict'
import test from 'node:test'
import type { SessionEvent } from '@sigma-plus/core'
import { sliceSessionEvents } from '../src/index.ts'

function event(seq: number, type: string, data: unknown): SessionEvent {
  return { seq, ts: '2026-01-01T00:00:00.000Z', sessionId: 's', type, data }
}

function userTurn(seq: number, text: string): SessionEvent[] {
  return [
    event(seq, 'message', { message: { role: 'user', content: text } }),
    event(seq + 1, 'turn/start', { model: 'm' }),
    event(seq + 2, 'message', {
      message: { role: 'assistant', content: [{ type: 'text', text: `回答 ${text}` }] },
    }),
    event(seq + 3, 'turn/end', { reason: 'stop' }),
  ]
}

/** 3 轮会话，外加 meta 与 system。 */
function sampleSession(): SessionEvent[] {
  return [
    event(1, 'session/meta', { cwd: '/w', title: '标题' }),
    event(2, 'message', { message: { role: 'system', content: '你是助手' } }),
    ...userTurn(3, '第一轮'),
    ...userTurn(7, '第二轮'),
    ...userTurn(11, '第三轮'),
  ]
}

test('不传 beforeSeq 时返回最新 N 轮', () => {
  const events = sampleSession()
  const page = sliceSessionEvents('s', events, 2)
  assert.equal(page.totalTurns, 3)
  assert.equal(page.hasMore, true)
  assert.equal(page.oldestSeq, 7)
  // 只应包含第 2、3 轮的消息正文，不含第一轮。
  const texts = page.events
    .filter((item) => item.type === 'message')
    .map((item) => JSON.stringify(item.data))
  assert.ok(texts.some((text) => text.includes('第二轮')))
  assert.ok(texts.some((text) => text.includes('第三轮')))
  assert.ok(!texts.some((text) => text.includes('第一轮')))
})

test('头部始终带上 session/meta 与 system 消息', () => {
  const page = sliceSessionEvents('s', sampleSession(), 1)
  const types = page.events.map((item) => item.type)
  assert.equal(types[0], 'session/meta')
  assert.ok(page.events.some((item) => (
    item.type === 'message'
    && (item.data as { message?: { role?: string } }).message?.role === 'system'
  )))
})

test('beforeSeq 指向已加载的最早那条时，返回它之前的一页', () => {
  const events = sampleSession()
  const first = sliceSessionEvents('s', events, 2)
  const second = sliceSessionEvents('s', events, 2, first.oldestSeq)
  assert.equal(second.oldestSeq, 3)
  assert.equal(second.hasMore, false)
  const texts = second.events
    .filter((item) => item.type === 'message')
    .map((item) => JSON.stringify(item.data))
  assert.ok(texts.some((text) => text.includes('第一轮')))
  assert.ok(!texts.some((text) => text.includes('第二轮')))
})

test('翻到最早一页后 hasMore 为 false，且事件不重复', () => {
  const events = sampleSession()
  const all = sliceSessionEvents('s', events, 5)
  assert.equal(all.hasMore, false)
  const seqs = all.events.map((item) => item.seq)
  assert.equal(new Set(seqs).size, seqs.length)
})

test('压缩摘要与宿主注入不算一轮，也不触发分页边界', () => {
  const events: SessionEvent[] = [
    event(1, 'session/meta', { cwd: '/w' }),
    event(2, 'message', {
      message: { role: 'user', content: '[对话摘要] 更早的内容已压缩为下面的摘要：', source: { kind: 'compaction' } },
    }),
    event(3, 'message', {
      message: {
        role: 'user',
        content: '[回合预算] 本轮最多允许 100 次模型调用',
        source: { kind: 'iteration-budget' },
      },
    }),
    ...userTurn(4, '真正的第一轮'),
    ...userTurn(8, '第二轮'),
  ]
  const page = sliceSessionEvents('s', events, 1)
  assert.equal(page.totalTurns, 2)
  assert.equal(page.hasMore, true)
  const texts = page.events
    .filter((item) => item.type === 'message')
    .map((item) => JSON.stringify(item.data))
  assert.ok(texts.some((text) => text.includes('第二轮')))
})

test('没有任何人类轮次时原样返回，不产生空屏', () => {
  const events: SessionEvent[] = [
    event(1, 'session/meta', { cwd: '/w' }),
    event(2, 'message', { message: { role: 'system', content: 's' } }),
  ]
  const page = sliceSessionEvents('s', events, 2)
  assert.equal(page.events.length, 2)
  assert.equal(page.hasMore, false)
  assert.equal(page.totalTurns, 0)
})

test('beforeSeq 小于所有轮次起点时退回最新一页', () => {
  const page = sliceSessionEvents('s', sampleSession(), 1, 1)
  assert.equal(page.totalTurns, 3)
  assert.equal(page.hasMore, true)
})
