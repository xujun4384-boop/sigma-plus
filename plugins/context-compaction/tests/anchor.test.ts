import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { LlmRouter, type LlmMessage, type LlmModelInfo, type LlmRequest } from '@sigma-plus/core'
import { buildContextAnchor, extractContextAnchor } from '../src/anchor.ts'
import {
  SUMMARY_INSTRUCTION,
  clampTranscriptToTokens,
  summarize,
  summarizeChecked,
} from '../src/summarizer.ts'

function user(text: string, source?: { kind: string }): LlmMessage {
  return { role: 'user', content: text, ...(source ? { source } : {}) }
}

function toolCall(id: string, name: string, args: Record<string, unknown>): LlmMessage {
  return {
    role: 'assistant',
    content: [{ type: 'toolCall', id, name, arguments: JSON.stringify(args) }],
  }
}

const fakeModel: LlmModelInfo = { provider: 'fake', id: 'fake-1', contextWindow: 100_000, maxOutputTokens: 4096 }

function captureRouter(reply: string, captured: { messages?: readonly LlmMessage[] }): LlmRouter {
  const router = new LlmRouter()
  router.register({
    id: 'fake',
    name: 'Fake',
    defaultModel: () => 'fake-1',
    listModels: () => [fakeModel],
    resolveModel: (model: string) => ({ ...fakeModel, id: model || 'fake-1' }),
    async *stream(request: LlmRequest) {
      captured.messages = request.messages
      yield { type: 'text' as const, text: reply }
      yield { type: 'finish' as const, reason: 'stop' as const }
    },
  })
  return router
}

test('上下文锚点提取最近真实用户消息与最近涉及文件，忽略宿主注入消息', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-compaction-anchor-'))
  try {
    const file = join(root, 'src', 'app.ts')
    await mkdir(join(root, 'src'), { recursive: true })
    await writeFile(file, 'export const x = 1\n', 'utf8')

    const messages: LlmMessage[] = [
      user('最初的目标：重构导出模块'),
      user('宿主注入的技能目录', { kind: 'skill-catalog' }),
      toolCall('c1', 'some_tool', { target: 'src/app.ts', note: 'not a path?' }),
      user('纠偏：不要改动旧接口'),
      { role: 'user', content: '[对话摘要] 旧摘要', source: { kind: 'compaction' } },
    ]
    const anchor = extractContextAnchor(messages, root)
    assert.deepEqual(anchor.userMessages, ['最初的目标：重构导出模块', '纠偏：不要改动旧接口'])
    assert.deepEqual(anchor.files, [file])

    const text = buildContextAnchor(messages, root) ?? ''
    assert.match(text, /【上下文锚点（确定性生成）】/u)
    assert.match(text, /纠偏：不要改动旧接口/u)
    assert.ok(text.includes(file))
    assert.doesNotMatch(text, /宿主注入的技能目录/u)
    assert.doesNotMatch(text, /旧摘要/u)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('上下文锚点按上限裁剪：只保留最近用户消息与限定数量文件', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-compaction-anchor-limit-'))
  try {
    const files: string[] = []
    for (let index = 0; index < 4; index += 1) {
      const path = join(root, `file-${index}.ts`)
      await writeFile(path, 'x', 'utf8')
      files.push(path)
    }
    const messages: LlmMessage[] = [
      user('第一条'),
      user('第二条'),
      user('第三条'),
      toolCall('c1', 't', { a: files[0], b: files[1] }),
      toolCall('c2', 't', { a: files[2], b: files[3] }),
    ]
    const anchor = extractContextAnchor(messages, root, { maxUserMessages: 1, maxFiles: 2 })
    assert.deepEqual(anchor.userMessages, ['第三条'])
    // 最新的文件排在最前，最多取 maxFiles 个。
    assert.deepEqual(anchor.files, [files[3], files[2]])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('摘要默认按模型窗口自适应，不再固定截断 12000 字符', async () => {
  const captured: { messages?: readonly LlmMessage[] } = {}
  const router = captureRouter('摘要', captured)
  const transcript = `开头${'A'.repeat(30_000)}MIDDLE_MARKER${'B'.repeat(1000)}结尾`
  await summarize({
    llm: router,
    provider: 'fake',
    model: fakeModel,
    transcript,
    system: [],
    tools: [],
    config: { reusePrefix: false },
  })
  const sent = JSON.stringify(captured.messages ?? [])
  assert.ok(sent.includes('MIDDLE_MARKER'), '窗口足够大时中间细节应完整送给摘要器')
  assert.ok(sent.includes('结尾'))
})

test('clampTranscriptToTokens 只在超出预算时省略中段并标明字数', () => {
  const text = `HEAD${'x'.repeat(10_000)}TAIL`
  assert.equal(clampTranscriptToTokens('short', 1000), 'short')
  const clamped = clampTranscriptToTokens(text, 50)
  assert.ok(clamped.length < text.length)
  assert.ok(clamped.startsWith('HEAD'))
  assert.ok(clamped.endsWith('TAIL'))
  assert.match(clamped, /中间省略 \d+ 字符/u)
})

test('摘要被 max-tokens 截断时拒收，不把半份 checkpoint 当成功', async () => {
  const router = new LlmRouter()
  router.register({
    id: 'truncated',
    name: 'Truncated',
    defaultModel: () => 'truncated-1',
    listModels: () => [{ ...fakeModel, provider: 'truncated', id: 'truncated-1' }],
    resolveModel: (model: string) => ({ ...fakeModel, provider: 'truncated', id: model || 'truncated-1' }),
    async *stream() {
      yield { type: 'text' as const, text: '【原始目标】只写了一半的摘要' }
      yield { type: 'finish' as const, reason: 'max-tokens' as const }
    },
  })
  const outcome = await summarizeChecked(
    {
      llm: router,
      provider: 'truncated',
      model: { ...fakeModel, provider: 'truncated', id: 'truncated-1' },
      transcript: 'x'.repeat(500),
      system: [],
      tools: [],
    },
    { foldedChars: 500 },
  )
  assert.equal(outcome.ok, false)
  assert.match(outcome.reason ?? '', /max-tokens|截断/u)
})

test('摘要指令要求保留用户原话、工具调用目的、关键路径与合并旧 checkpoint', () => {
  assert.match(SUMMARY_INSTRUCTION, /逐字引用/u)
  assert.match(SUMMARY_INSTRUCTION, /为什么做、改了什么/u)
  assert.match(SUMMARY_INSTRUCTION, /旧 checkpoint/u)
  assert.match(SUMMARY_INSTRUCTION, /文件路径、目录、命令/u)
})
