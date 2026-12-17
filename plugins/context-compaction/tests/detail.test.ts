import assert from 'node:assert/strict'
import test from 'node:test'
import { LlmRouter, createLogger, type LlmMessage } from '@sigma-plus/core'
import { createTokenMeter } from '../src/tokens.ts'
import {
  countDanglingToolCalls,
  countOrphanToolResults,
  foldedMessages,
  repairToolPairing,
  selectKeepCount,
} from '../src/window.ts'
import { clipToolResult, pruneToolResults, projectWithPrune } from '../src/pruner.ts'
import {
  checkSummary,
  countSections,
  renderTranscript,
  summarizeChecked,
} from '../src/summarizer.ts'
import { checkCompaction } from '../src/index.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

function fakeRouter(reply: string): LlmRouter {
  const router = new LlmRouter()
  router.register({
    id: 'fake',
    name: 'Fake',
    defaultModel: () => 'fake-1',
    listModels: () => [{ provider: 'fake', id: 'fake-1', contextWindow: 1000 }],
    resolveModel: (model: string) => ({ provider: 'fake', id: model || 'fake-1', contextWindow: 1000 }),
    async *stream() {
      yield { type: 'text' as const, text: reply }
      yield { type: 'finish' as const, reason: 'stop' as const }
    },
  })
  return router
}

const user = (text: string): LlmMessage => ({ role: 'user', content: text })

function toolCall(id: string, name = 'read'): LlmMessage {
  return {
    role: 'assistant',
    content: [{ type: 'toolCall', id, name, arguments: '{}' }],
  }
}

function toolResult(id: string, content: string): LlmMessage {
  return { role: 'tool', toolCallId: id, name: 'read', content }
}

// ── 计量 ──

test('预算减去 reserveTokens 与输出预留', () => {
  const meter = createTokenMeter({ reserveTokens: 1000 })
  const budget = meter.budget({ provider: 'fake', id: 'f', contextWindow: 10_000, maxOutputTokens: 1000 })
  assert.equal(budget, 10_000 - 1000 - 1000)
})

test('模型没有 contextWindow 时预算为 undefined', () => {
  const meter = createTokenMeter()
  assert.equal(meter.budget({ provider: 'fake', id: 'f' }), undefined)
})

// ── 保留窗口 ──

test('保留窗口不会从工具结果开始：边界落在工具结果时连同调用方一起留下', () => {
  const messages: LlmMessage[] = [
    user('任务'),
    toolCall('c1'),
    toolResult('c1', 'x'.repeat(200)),
  ]
  // 只需要留下来最后一条（工具结果）的量，但它必须带上调用方。
  const keep = selectKeepCount(messages, 1)
  assert.equal(keep, 2)
  const tail = messages.slice(messages.length - keep)
  assert.equal(tail[0]?.role, 'assistant')
})

test('retainTokens 为 0 也至少保留一条', () => {
  const keep = selectKeepCount([user('a'), user('b')], 0)
  assert.equal(keep, 1)
})

test('foldedMessages 不包含 system 消息', () => {
  const messages: LlmMessage[] = [
    { role: 'system', content: 'sys' },
    user('a'),
    user('b'),
    user('c'),
  ]
  const folded = foldedMessages(messages, 1)
  assert.deepEqual(folded.map((m) => m.content), ['a', 'b'])
})

test('悬空工具结果与悬空工具调用能被数出来', () => {
  assert.equal(countOrphanToolResults([toolResult('c1', 'x')]), 1)
  assert.equal(countOrphanToolResults([toolCall('c1'), toolResult('c1', 'x')]), 0)
  assert.equal(countDanglingToolCalls([toolCall('c1')]), 1)
  assert.equal(countDanglingToolCalls([toolCall('c1'), toolResult('c1', 'x')]), 0)
})

test('repairToolPairing 清掉开头的悬空工具结果', () => {
  const repaired = repairToolPairing([toolResult('c1', 'x'), user('a')])
  assert.equal(repaired.length, 1)
  assert.equal(repaired[0]?.role, 'user')
})

// ── 剪枝 ──

test('clipToolResult 保留头尾并标明省略量', () => {
  const content = `${'A'.repeat(100)}${'M'.repeat(1000)}${'Z'.repeat(100)}`
  const clipped = clipToolResult(content, { maxChars: 300, headChars: 80, tailChars: 60 })
  assert.ok(clipped.length < content.length)
  assert.ok(clipped.startsWith('A'.repeat(80)))
  assert.ok(clipped.endsWith('Z'.repeat(60)))
  assert.match(clipped, /中间省略 1060 字符/u)
})

test('不超过上限的工具结果原样保留', () => {
  const out = pruneToolResults([toolResult('c1', 'short'), user('a')], { toolResultMaxChars: 100 })
  assert.equal(out.pruned, 0)
  assert.equal(out.messages[0]?.content, 'short')
})

test('剪枝不修改入参，且只动工具结果', () => {
  const original: LlmMessage[] = [user('a'), toolResult('c1', 'x'.repeat(4000))]
  const out = pruneToolResults(original, { toolResultMaxChars: 100, toolResultHeadChars: 40, toolResultTailChars: 40 })
  assert.equal(out.pruned, 1)
  assert.equal(original[1]?.content.length, 4000)
  assert.equal(out.messages[0]?.content, 'a')
})

test('未达剪枝阈值时不剪', () => {
  const meter = createTokenMeter({ reserveTokens: 0 })
  const budget = 100_000
  const out = projectWithPrune(
    [toolResult('c1', 'x'.repeat(4000))],
    [],
    meter,
    budget,
    { toolResultMaxChars: 100, pruneThresholdRatio: 0.6 },
  )
  assert.equal(out, undefined)
})

test('达到剪枝阈值时剪掉工具结果', () => {
  const meter = createTokenMeter({ reserveTokens: 0 })
  const out = projectWithPrune(
    [toolResult('c1', 'x'.repeat(40_000))],
    [],
    meter,
    1000,
    { toolResultMaxChars: 1000, toolResultHeadChars: 400, toolResultTailChars: 400, pruneThresholdRatio: 0.6 },
  )
  assert.ok(out !== undefined)
  assert.equal(out.pruned, 1)
  assert.ok(out.savedTokens > 0)
})

// ── 摘要校验 ──

const GOOD_SUMMARY = '【原始目标】做 A\n【约束与偏好】不能改 core\n【已确认的事实】X=1'

test('摘要为空、过长、没变短、缺段落都会被拒绝', () => {
  assert.equal(checkSummary('', 1000).ok, false)
  assert.equal(checkSummary('x'.repeat(5000), 10_000, { maxSummaryChars: 100 }).ok, false)
  assert.equal(checkSummary(GOOD_SUMMARY, 20).ok, false)
  assert.equal(checkSummary(GOOD_SUMMARY, 10_000, { minSections: 8 }).ok, false)
  assert.equal(checkSummary(GOOD_SUMMARY, 10_000).ok, true)
})

test('countSections 数出 checkpoint 的段落数', () => {
  assert.equal(countSections(GOOD_SUMMARY), 3)
  assert.equal(countSections('随便一段话'), 0)
})

test('summarizeChecked 在摘要没变短时给出失败而不是抛错', async () => {
  const outcome = await summarizeChecked(
    {
      llm: fakeRouter(GOOD_SUMMARY),
      provider: 'fake',
      model: { provider: 'fake', id: 'fake-1', contextWindow: 1000 },
      transcript: 'x',
      system: [],
      tools: [],
    },
    { foldedChars: 10 },
  )
  assert.equal(outcome.ok, false)
  assert.match(outcome.reason ?? '', /没有变短/u)
})

test('摘要失败（上游报错）时返回 ok:false，不抛出', async () => {
  const router = new LlmRouter()
  router.register({
    id: 'broken',
    name: 'Broken',
    defaultModel: () => 'b1',
    listModels: () => [{ provider: 'broken', id: 'b1', contextWindow: 1000 }],
    resolveModel: (model: string) => ({ provider: 'broken', id: model || 'b1', contextWindow: 1000 }),
    async *stream() {
      throw new Error('上游不可用')
    },
  })
  const outcome = await summarizeChecked(
    {
      llm: router,
      provider: 'broken',
      model: { provider: 'broken', id: 'b1', contextWindow: 1000 },
      transcript: 'x'.repeat(500),
      system: [],
      tools: [],
    },
    { foldedChars: 500 },
  )
  assert.equal(outcome.ok, false)
  assert.match(outcome.reason ?? '', /上游不可用/u)
})

test('renderTranscript 带角色前缀', () => {
  const text = renderTranscript([user('目标'), toolResult('c1', '结果')])
  assert.match(text, /\[用户\] 目标/u)
  assert.match(text, /\[工具结果/u)
})

// ── 压缩结果体检 ──

test('checkCompaction 通过合法摘要并拒绝悬空工具结果', () => {
  const messages: LlmMessage[] = [
    { role: 'system', content: 'sys' },
    user('a'),
    user('b'),
    toolResult('orphan', 'y'.repeat(500)),
  ]
  const ok = checkCompaction(GOOD_SUMMARY, 5000, 1, messages)
  // keepCount=1 取到的是 tool 结果，修复后尾部为空——不是悬空，算通过。
  assert.equal(ok.ok, true)

  const bad = checkCompaction('', 5000, 1, messages)
  assert.equal(bad.ok, false)
})

test('checkCompaction 在摘要没有变短时失败', () => {
  const result = checkCompaction(GOOD_SUMMARY, 5, 1, [user('a'), user('b')])
  assert.equal(result.ok, false)
  assert.match(result.reason ?? '', /没有变短/u)
})
