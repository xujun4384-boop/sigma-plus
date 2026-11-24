import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type ToolDefinition,
  type ToolExecutionContext,
  type UserQuestionBroker,
} from '@sigma-plus/core'
import { normalizeQuestions, normalizeTimeout } from '../src/index.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function makeKernel(): Promise<Kernel> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-ask-user-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{ id: 'tool-ask-user', path: join(projectRoot, 'plugins', 'tool-ask-user') }],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  return kernel
}

function toolOf(kernel: Kernel): ToolDefinition<{ questions?: unknown; timeout?: unknown }> {
  const tool = kernel.tools.get('ask_user_question')
  assert.ok(tool, 'ask_user_question 应已注册')
  return tool as unknown as ToolDefinition<{ questions?: unknown; timeout?: unknown }>
}

function execFor(cwd: string, signal?: AbortSignal): ToolExecutionContext {
  return {
    sessionId: 'session-1',
    cwd,
    signal: signal ?? new AbortController().signal,
    logger: silent,
    progress: () => undefined,
    emit: () => Promise.reject(new Error('测试不应写会话事件')),
  }
}

test('归一化 dsh 风格与旧版字符串选项', () => {
  const normalized = normalizeQuestions([
    {
      id: 'color',
      question: '选哪个颜色？',
      header: '选择',
      options: [{ label: '蓝色', description: '冷色' }, '绿色'],
      multi_select: true,
    },
    { text: '还有别的吗？', type: 'open' },
    { question: '旧写法', options: ['A', 'B'], type: 'single_choice' },
  ])
  assert.ok(Array.isArray(normalized))
  assert.deepEqual(normalized[0], {
    id: 'color',
    question: '选哪个颜色？',
    header: '选择',
    options: [{ label: '蓝色', description: '冷色' }, { label: '绿色' }],
    multiSelect: true,
  })
  assert.equal(normalized[1]?.id, 'q2')
  assert.equal(normalized[1]?.options, undefined)
  assert.deepEqual(normalized[2]?.options, [{ label: 'A' }, { label: 'B' }])
})

test('questions 支持 JSON 字符串与包裹对象', () => {
  const fromString = normalizeQuestions(JSON.stringify([{ id: 'a', question: '问题' }]))
  assert.ok(Array.isArray(fromString) && fromString.length === 1)
  const wrapped = normalizeQuestions({ questions: [{ id: 'a', question: '问题' }] })
  assert.ok(Array.isArray(wrapped) && wrapped.length === 1)
})

test('空列表、重复 id、缺题干都返回可读错误', () => {
  assert.equal(normalizeQuestions([]), 'questions 至少要包含一个问题')
  assert.match(String(normalizeQuestions([{ id: 'a', question: 'X' }, { id: 'a', question: 'Y' }])), /重复/u)
  assert.match(String(normalizeQuestions([{ id: 'a', options: ['X'] }])), /缺少题干/u)
})

test('回答后工具返回结构化答案', async () => {
  const kernel = await makeKernel()
  try {
    const broker = kernel.ctx.require<UserQuestionBroker>('questions')
    broker.onRequest((request) => {
      broker.answer(request.id, {
        answers: [{ id: 'color', selected: ['绿色'] }],
      })
    })
    const result = await toolOf(kernel).execute({
      questions: [{
        id: 'color',
        question: '选哪个颜色？',
        options: ['蓝色', '绿色'],
        type: 'single_choice',
      }],
    }, execFor(process.cwd()))
    assert.equal(result.ok, true)
    assert.deepEqual(JSON.parse(result.content), { answers: [{ id: 'color', selected: ['绿色'] }] })
  } finally {
    await kernel.dispose()
  }
})

test('取消提问与非法参数都变成工具失败而不是崩溃', async () => {
  const kernel = await makeKernel()
  try {
    const aborted = new AbortController()
    aborted.abort()
    const cancelled = await toolOf(kernel).execute({
      questions: [{ id: 'q', question: '在吗？' }],
    }, execFor(process.cwd(), aborted.signal))
    assert.equal(cancelled.ok, false)
    assert.match(cancelled.content, /取消/u)

    const invalid = await toolOf(kernel).execute({ questions: [] }, execFor(process.cwd()))
    assert.equal(invalid.ok, false)
    assert.match(invalid.content, /至少/u)
  } finally {
    await kernel.dispose()
  }
})

test('限时提问超时返回 pending 并写入会话事件', async () => {
  const kernel = await makeKernel()
  try {
    const events: Array<{ type: string; data: unknown }> = []
    const exec = execFor(process.cwd())
    exec.emit = async (type, data) => {
      events.push({ type, data })
      return { seq: events.length, ts: '', sessionId: exec.sessionId, type, data } as never
    }
    const result = await toolOf(kernel).execute({
      questions: [{ id: 'q', question: '还在吗？' }],
      timeout: 1,
    }, exec)
    assert.equal(result.ok, true)
    const payload = JSON.parse(result.content) as { pending?: boolean; callId?: string }
    assert.equal(payload.pending, true)
    assert.ok(payload.callId)
    assert.equal(events[0]?.type, 'question/pending')
    assert.equal(kernel.ctx.require<UserQuestionBroker>('questions').pending().length, 1)
  } finally {
    await kernel.dispose()
  }
})

test('子代理不能向用户提问', async () => {
  const kernel = await makeKernel()
  try {
    const exec = execFor(process.cwd())
    exec.delegated = true
    const result = await toolOf(kernel).execute({
      questions: [{ id: 'q', question: '在吗？' }],
    }, exec)
    assert.equal(result.ok, false)
    assert.match(result.content, /子代理不能/u)
  } finally {
    await kernel.dispose()
  }
})

test('系统提示要求缺关键信息时先提问，而不是留空或假设', async () => {
  const kernel = await makeKernel()
  try {
    const rendered = kernel.prompt.render()
    assert.match(rendered, /ask_user_question/u)
    assert.match(rendered, /不要用假设/u)
  } finally {
    await kernel.dispose()
  }
})

test('timeout 归一化只接受 -1 与正整数', () => {
  assert.equal(normalizeTimeout(undefined), 0)
  assert.equal(normalizeTimeout(-1), 0)
  assert.equal(normalizeTimeout(30), 30)
  assert.match(String(normalizeTimeout(1.5)), /timeout/u)
  assert.match(String(normalizeTimeout(-2)), /timeout/u)
})
