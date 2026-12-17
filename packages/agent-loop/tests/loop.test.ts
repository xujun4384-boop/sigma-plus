import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  replayMessages,
  type Agent,
  type LoopHooks,
} from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

/** 宿主每轮注入的「回合预算」提示只给模型看，不计入用户可见历史。 */
function visibleMessages<T extends { source?: { kind?: string } }>(messages: readonly T[]): T[] {
  return messages.filter((message) => message.source?.kind === undefined)
}

interface MakeOptions {
  turns: unknown[]
  maxIterations?: number
}

async function makeKernel(options: MakeOptions): Promise<{ kernel: Kernel; home: string }> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-loop-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: { turns: options.turns },
      },
      { id: 'tool-todo', path: join(projectRoot, 'plugins', 'tool-todo') },
      {
        id: 'agent-loop',
        path: join(projectRoot, 'packages', 'agent-loop'),
        config: {
          maxIterations: options.maxIterations ?? 4,
          toolTimeoutMs: 5000,
          retryBaseDelayMs: 10,
        },
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  return { kernel, home }
}

/** 1x1 透明 PNG：足够验证媒体落盘与透传，又不会让测试数据变大。 */
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

async function makeImageKernel(
  inputModalities: Array<'text' | 'image'>,
): Promise<{ kernel: Kernel; home: string }> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-loop-image-'))
  const pluginDir = join(home, 'plugins', 'image-tool')
  await mkdir(pluginDir, { recursive: true })
  await writeFile(join(pluginDir, 'plugin.json'), JSON.stringify({
    id: 'image-tool',
    name: '图片工具',
    version: '0.1.0',
    kind: 'tool',
    runtime: 'node',
    entry: './index.ts',
    inject: ['tools'],
  }), 'utf8')
  await writeFile(join(pluginDir, 'index.ts'), `
export const inject = ['tools']
export function apply(ctx) {
  ctx.effect(() => ctx.require('tools').register({
    name: 'image_echo',
    description: '返回一张图片',
    parameters: {},
    execute: () => ({
      ok: true,
      content: '已生成图片',
      images: [{ mediaType: 'image/png', data: ${JSON.stringify(PNG_BASE64)} }],
    }),
  }))
}
`, 'utf8')

  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: {
          inputModalities,
          turns: [
            { toolCalls: [{ name: 'image_echo', arguments: {} }] },
            { text: '完成' },
          ],
        },
      },
      { id: 'image-tool', path: pluginDir },
      {
        id: 'agent-loop',
        path: join(projectRoot, 'packages', 'agent-loop'),
        config: { maxIterations: 4, toolTimeoutMs: 5000, retryBaseDelayMs: 10 },
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  return { kernel, home }
}

test('工具返回的图片转成用户消息，日志只留媒体引用', async () => {
  const { kernel, home } = await makeImageKernel(['text', 'image'])
  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '生成图片', cwd: home })
    assert.equal(result.stopReason, 'complete')

    const imageMessage = result.messages.find((message) => (
      message.role === 'user' && (message.images?.length ?? 0) > 0
    ))
    assert.ok(imageMessage && imageMessage.role === 'user')
    const image = imageMessage.images?.[0]
    assert.equal(image?.mediaType, 'image/png')
    assert.ok(image?.ref, '会话里应只记录媒体引用')
    assert.equal(image?.data, undefined)

    const events = await kernel.sessions.read(result.sessionId)
    assert.deepEqual(replayMessages(events), result.messages)
    assert.doesNotMatch(JSON.stringify(events), /iVBORw0KGgo/u, '图片 base64 不应写进会话日志')

    const handle = await kernel.sessions.open(result.sessionId)
    const bytes = await handle.loadMedia(image?.ref ?? '')
    assert.ok(bytes && bytes.length > 0, '媒体文件应可按引用读回')
  } finally {
    await kernel.dispose()
  }
})

test('模型不支持图片时降级成文字提示，请求不失败', async () => {
  const { kernel, home } = await makeImageKernel(['text'])
  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '生成图片', cwd: home })
    assert.equal(result.stopReason, 'complete')
    assert.equal(result.failure, undefined)
  } finally {
    await kernel.dispose()
  }
})

test('收尾钩子注入消息后继续一轮，且受 settleRounds 限制', async () => {
  const { kernel, home } = await makeKernel({
    turns: [{ text: 'A' }, { text: 'B' }, { text: 'C' }],
  })
  try {
    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    let calls = 0
    hooks.beforeFinish?.({
      name: 'test-settle',
      beforeFinish: () => {
        calls += 1
        return [{ role: 'user', content: '后台结果已就绪', source: { kind: 'test-results' } }]
      },
    })
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '等后台任务', cwd: home })
    assert.equal(result.stopReason, 'complete')
    assert.equal(result.text, 'C')
    assert.equal(calls, 2, 'settleRounds 默认 2，钩子最多续跑两轮')
    const injected = result.messages.filter((message) => (
      message.role === 'user' && message.source?.kind === 'test-results'
    ))
    assert.equal(injected.length, 2)
  } finally {
    await kernel.dispose()
  }
})

test('模型返回半截工具参数时不写进历史，重试后给出明确错误', async () => {
  const { kernel, home } = await makeKernel({
    turns: [{ toolCalls: [{ name: 'todo_write', rawArguments: '{"todos": ' }] }],
  })
  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '坏调用', cwd: home })
    assert.equal(result.stopReason, 'error')
    assert.equal(result.failure?.code, 'INVALID_REQUEST')

    const events = await kernel.sessions.read(result.sessionId)
    const assistantMessages = events.filter((event) => (
      event.type === 'message'
      && (event.data as { message?: { role?: string } } | undefined)?.message?.role === 'assistant'
    ))
    assert.equal(assistantMessages.length, 0, '坏调用不应写进会话历史')

    const error = events.find((event) => event.type === 'error')
    assert.match(String((error?.data as { message?: string } | undefined)?.message), /不完整的工具调用/u)
  } finally {
    await kernel.dispose()
  }
})

test('loop 执行工具并把结果回填，会话日志可完整回放', async () => {
  const { kernel, home } = await makeKernel({
    turns: [
      {
        toolCalls: [{
          name: 'todo_write',
          arguments: {
            todos: [
              { content: '搭骨架', status: 'completed' },
              { content: '接插件', status: 'in_progress' },
            ],
          },
        }],
      },
      { text: '完成' },
    ],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '开始', cwd: home })

    assert.equal(result.stopReason, 'complete')
    assert.equal(result.text, '完成')
    assert.equal(visibleMessages(result.messages).length, 4)
    assert.equal(visibleMessages(result.messages)[1]?.role, 'assistant')
    assert.equal(visibleMessages(result.messages)[2]?.role, 'tool')

    const events = await kernel.sessions.read(result.sessionId)
    const types = events.map((event) => event.type)
    assert.ok(types.includes('turn/start'))
    assert.ok(types.includes('tool/start'))
    assert.ok(types.includes('tool/result'))
    assert.ok(types.includes('todo/write'))
    assert.ok(types.includes('turn/end'))

    const toolResult = events.find((event) => event.type === 'tool/result')
    assert.equal((toolResult?.data as { ok?: boolean } | undefined)?.ok, true)

    assert.deepEqual(replayMessages(events), result.messages)
  } finally {
    await kernel.dispose()
  }
})

test('达到最大循环轮数时以 max-iterations 结束并记录 turn/end', async () => {
  const { kernel, home } = await makeKernel({
    maxIterations: 1,
    turns: [{
      toolCalls: [{
        name: 'todo_write',
        arguments: { todos: [{ content: '一直做', status: 'pending' }] },
      }],
    }],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '一直做', cwd: home })
    assert.equal(result.stopReason, 'max-iterations')

    const events = await kernel.sessions.read(result.sessionId)
    const end = events.filter((event) => event.type === 'turn/end').at(-1)
    assert.equal((end?.data as { reason?: string } | undefined)?.reason, 'max-iterations')
  } finally {
    await kernel.dispose()
  }
})

test('调用不存在的工具时返回可读错误而不是中断循环', async () => {
  const { kernel, home } = await makeKernel({
    turns: [
      { toolCalls: [{ name: 'does_not_exist', arguments: {} }] },
      { text: '已处理' },
    ],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '调用一个不存在的工具', cwd: home })

    assert.equal(result.stopReason, 'complete')
    const toolMessage = result.messages.find((message) => message.role === 'tool')
    assert.ok(toolMessage && toolMessage.role === 'tool')
    assert.equal(toolMessage.isError, true)
    assert.match(toolMessage.content, /未知工具/u)
  } finally {
    await kernel.dispose()
  }
})

test('工具参数不合法时在执行前被拦截', async () => {
  const { kernel, home } = await makeKernel({
    turns: [
      {
        toolCalls: [{
          name: 'todo_write',
          arguments: { todos: [{ content: '缺少状态' }] },
        }],
      },
      { text: '已处理' },
    ],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '参数错误', cwd: home })
    const toolMessage = result.messages.find((message) => message.role === 'tool')
    assert.ok(toolMessage && toolMessage.role === 'tool')
    assert.equal(toolMessage.isError, true)
    assert.match(toolMessage.content, /参数不合法/u)
  } finally {
    await kernel.dispose()
  }
})

test('请求投影钩子拒绝时本轮以该失败码结束，且不调用模型', async () => {
  const { kernel, home } = await makeKernel({ turns: [{ text: '不该被调用' }] })

  try {
    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    const registration = hooks.projectRequest({
      name: 'always-deny',
      project: () => ({
        reject: { code: 'CONTEXT_WINDOW_EXCEEDED', message: '预算不足（测试）' },
      }),
    })

    try {
      const agent = kernel.ctx.require<Agent>('agent')
      const result = await agent.run({ prompt: '你好', cwd: home })

      assert.equal(result.stopReason, 'error')
      assert.equal(result.failure?.code, 'CONTEXT_WINDOW_EXCEEDED')
      assert.match(result.failure?.message ?? '', /预算不足/u)
      // 模型一次都没被请求：上下文里只有用户那条消息（回合预算提示不算）。
      assert.equal(visibleMessages(result.messages).length, 1)
    } finally {
      await registration.dispose()
    }
  } finally {
    await kernel.dispose()
  }
})

test('请求投影钩子抛错时，失败信息指出是哪个钩子', async () => {
  const { kernel, home } = await makeKernel({ turns: [{ text: '不该被调用' }] })

  try {
    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    const registration = hooks.projectRequest({
      name: 'broken-hook',
      project() {
        throw new Error('配置写错了')
      },
    })

    try {
      const agent = kernel.ctx.require<Agent>('agent')
      const result = await agent.run({ prompt: '你好', cwd: home })

      assert.equal(result.stopReason, 'error')
      assert.match(result.failure?.message ?? '', /broken-hook/u)
      assert.match(result.failure?.message ?? '', /配置写错了/u)
    } finally {
      await registration.dispose()
    }
  } finally {
    await kernel.dispose()
  }
})

test('未完成的 todo 会在续写会话的首轮注入并落盘', async () => {
  const { kernel, home } = await makeKernel({
    turns: [
      {
        toolCalls: [{
          name: 'todo_write',
          arguments: {
            todos: [
              { content: '搭骨架', status: 'completed' },
              { content: '接插件', status: 'in_progress' },
            ],
          },
        }],
      },
      { text: '第一轮完成' },
    ],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const first = await agent.run({ prompt: '开始', cwd: home })

    const second = await agent.run({ prompt: '继续', sessionId: first.sessionId })

    const reminder = second.messages.find((message) => (
      typeof message.content === 'string' && message.content.includes('上一轮未完成的任务')
    ))
    assert.ok(reminder && reminder.role === 'user')
    assert.match(reminder.content, /上一轮未完成的任务/u)
    assert.match(reminder.content, /接插件/u)
    assert.doesNotMatch(reminder.content, /搭骨架/u)

    // 注入的消息同样进了会话日志：模型可见 ⟺ 已记录。
    const events = await kernel.sessions.read(second.sessionId)
    assert.deepEqual(replayMessages(events), second.messages)
  } finally {
    await kernel.dispose()
  }
})

test('任务全部完成时不注入提醒', async () => {
  const { kernel, home } = await makeKernel({
    turns: [
      {
        toolCalls: [{
          name: 'todo_write',
          arguments: { todos: [{ content: '唯一任务', status: 'completed' }] },
        }],
      },
      { text: '完成' },
    ],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const first = await agent.run({ prompt: '开始', cwd: home })

    const second = await agent.run({ prompt: '继续', sessionId: first.sessionId })

    const reminder = second.messages.find((message) => (
      typeof message.content === 'string' && message.content.includes('上一轮未完成的任务')
    ))
    assert.equal(reminder, undefined)
  } finally {
    await kernel.dispose()
  }
})

test('工具后钩子能看到本批结果，注入的消息同样落盘', async () => {
  const { kernel, home } = await makeKernel({
    turns: [
      {
        toolCalls: [{
          name: 'todo_write',
          arguments: { todos: [{ content: '一步', status: 'completed' }] },
        }],
      },
      { text: '完成' },
    ],
  })

  try {
    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    const seen: string[] = []
    const registration = hooks.afterTools({
      name: 'observe',
      afterTools({ outcomes }) {
        seen.push(...outcomes.map((outcome) => `${outcome.name}:${outcome.ok}`))
        return [{ role: 'user', content: '[观察] 工具已执行' }]
      },
    })

    try {
      const agent = kernel.ctx.require<Agent>('agent')
      const result = await agent.run({ prompt: '开始', cwd: home })

      assert.deepEqual(seen, ['todo_write:true'])
      const injected = result.messages.filter(
        (message) => message.role === 'user' && message.content.includes('[观察]'),
      )
      assert.equal(injected.length, 1)

      const events = await kernel.sessions.read(result.sessionId)
      assert.deepEqual(replayMessages(events), result.messages)
    } finally {
      await registration.dispose()
    }
  } finally {
    await kernel.dispose()
  }
})

test('工具前钩子可以拒绝调用，且工具真的没有执行', async () => {
  const { kernel, home } = await makeKernel({
    turns: [
      {
        toolCalls: [{
          name: 'todo_write',
          arguments: { todos: [{ content: '不该写入', status: 'completed' }] },
        }],
      },
      { text: '处理完毕' },
    ],
  })

  try {
    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    const registration = hooks.beforeTool({
      name: 'deny-todo',
      beforeTool: ({ name }) => (
        name === 'todo_write'
          ? { allow: false, reason: '这个工具被策略禁用' }
          : { allow: true }
      ),
    })

    try {
      const agent = kernel.ctx.require<Agent>('agent')
      const result = await agent.run({ prompt: '开始', cwd: home })

      const toolMessage = result.messages.find((message) => message.role === 'tool')
      assert.ok(toolMessage && toolMessage.role === 'tool')
      assert.equal(toolMessage.isError, true)
      assert.match(toolMessage.content, /已拒绝执行/u)
      assert.match(toolMessage.content, /这个工具被策略禁用/u)

      const events = await kernel.sessions.read(result.sessionId)
      assert.equal(events.some((event) => event.type === 'todo/write'), false)
    } finally {
      await registration.dispose()
    }
  } finally {
    await kernel.dispose()
  }
})

test('限流错误会退避重试，并在会话里留下重试记录', async () => {
  const { kernel, home } = await makeKernel({
    turns: [{ failures: { code: 'RATE_LIMIT', count: 1 }, text: '重试成功' }],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '你好', cwd: home })

    assert.equal(result.stopReason, 'complete')
    assert.equal(result.text, '重试成功')

    const events = await kernel.sessions.read(result.sessionId)
    assert.ok(events.some((event) => event.type === 'llm/retry'))
  } finally {
    await kernel.dispose()
  }
})

test('不可重试的错误直接失败，不进入退避', async () => {
  const { kernel, home } = await makeKernel({
    turns: [{ failures: { code: 'AUTH', count: 1 }, text: '不该走到这里' }],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '你好', cwd: home })

    assert.equal(result.stopReason, 'error')
    assert.equal(result.failure?.code, 'AUTH')

    const events = await kernel.sessions.read(result.sessionId)
    assert.equal(events.some((event) => event.type === 'llm/retry'), false)
  } finally {
    await kernel.dispose()
  }
})

test('传入 sessionId 时续写同一会话，seq 继续递增', async () => {
  const { kernel, home } = await makeKernel({
    turns: [{ text: '第一轮' }, { text: '第二轮' }],
  })

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const first = await agent.run({ prompt: '你好', cwd: home })
    assert.equal(first.text, '第一轮')

    const before = await kernel.sessions.read(first.sessionId)
    const maxSeq = Math.max(...before.map((event) => event.seq))

    const second = await agent.run({ prompt: '继续', sessionId: first.sessionId, cwd: home })

    assert.equal(second.sessionId, first.sessionId)
    assert.equal(second.text, '第二轮')
    // 历史从日志回放：第一轮的用户消息与回复都还在（忽略宿主注入的回合预算提示）。
    assert.equal(visibleMessages(second.messages).length, 4)
    assert.equal(visibleMessages(second.messages)[0]?.role, 'user')

    const after = await kernel.sessions.read(first.sessionId)
    const newSeqs = after.map((event) => event.seq).filter((seq) => seq > maxSeq)
    assert.ok(newSeqs.length > 0, '续写应产生新的 seq')
    assert.equal(after.filter((event) => event.type === 'session/meta').length, 1)
  } finally {
    await kernel.dispose()
  }
})

test('恢复会话时补合成缺失的工具结果', async () => {
  const { kernel, home } = await makeKernel({
    turns: [{ text: '未使用' }, { text: '已继续' }],
  })

  try {
    // 造一个「有工具调用、没有结果」的中断会话。
    const handle = await kernel.sessions.create({
      id: 'dangling',
      cwd: home,
      model: 'mock-1',
      provider: 'mock',
    })
    await handle.append('message', { message: { role: 'user', content: '开始' } })
    await handle.append('message', {
      message: {
        role: 'assistant',
        content: [{ type: 'toolCall', id: 'call-1', name: 'todo_write', arguments: '{}' }],
      },
    })
    await handle.dispose()

    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ sessionId: 'dangling', prompt: '继续' })

    const repaired = result.messages.find((message) => message.role === 'tool')
    assert.ok(repaired && repaired.role === 'tool')
    assert.equal(repaired.toolCallId, 'call-1')
    assert.equal(repaired.isError, true)
    assert.match(repaired.content, /没有留下结果/u)

    // 修复消息必须排在用户新指令之前，否则工具调用仍然悬空。
    const toolIndex = result.messages.findIndex((message) => message.role === 'tool')
    const userIndex = result.messages.findIndex(
      (message) => message.role === 'user' && message.content === '继续',
    )
    assert.ok(toolIndex < userIndex)
  } finally {
    await kernel.dispose()
  }
})

test('压缩钩子把历史折叠成摘要并落盘，回放一致', async () => {
  const { kernel, home } = await makeKernel({ turns: [{ text: '完成' }] })

  try {
    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    const registration = hooks.compact({
      name: 'test-compact',
      compact: ({ turn }) => (turn === 0 ? { summary: '前面的对话摘要', keepCount: 1 } : undefined),
    })

    try {
      const agent = kernel.ctx.require<Agent>('agent')
      const result = await agent.run({ prompt: '你好', cwd: home })

      const head = result.messages[0]
      assert.equal(head?.role, 'user')
      assert.match(head?.role === 'user' ? head.content : '', /对话摘要/u)

      const events = await kernel.sessions.read(result.sessionId)
      assert.ok(events.some((event) => event.type === 'compaction'))
      assert.deepEqual(replayMessages(events), result.messages)
    } finally {
      await registration.dispose()
    }
  } finally {
    await kernel.dispose()
  }
})

test('压缩事务的起点与终点成对落盘，且终点带结果事实', async () => {
  const { kernel, home } = await makeKernel({ turns: [{ text: '完成' }] })

  try {
    const hooks = kernel.ctx.require<LoopHooks>('loop-hooks')
    const registration = hooks.compact({
      name: 'test-compact',
      compact: ({ turn }) => (turn === 0 ? { summary: '前面的对话摘要', keepCount: 1 } : undefined),
    })

    try {
      const agent = kernel.ctx.require<Agent>('agent')
      const result = await agent.run({ prompt: '你好', cwd: home })
      const events = await kernel.sessions.read(result.sessionId)

      const starts = events.filter((event) => event.type === 'compaction/start')
      const ends = events.filter((event) => event.type === 'compaction/end')
      assert.ok(starts.length > 0)
      assert.equal(starts.length, ends.length, '起点与终点必须成对')

      const compacted = ends.find((event) => (event.data as { compacted?: boolean }).compacted === true)
      assert.ok(compacted, '应当有一条 compaction/end 标记 compacted=true')
      const data = compacted.data as { dropped?: number; keepCount?: number; durationMs?: number }
      assert.ok((data.dropped ?? -1) >= 0)
      assert.ok((data.keepCount ?? -1) >= 0)
      assert.equal(typeof data.durationMs, 'number')

      // 每个终点都要带明确的 compacted 布尔值，界面据此决定「显示成已压缩」还是「不显示」。
      for (const event of ends) {
        assert.equal(typeof (event.data as { compacted?: unknown }).compacted, 'boolean')
      }

      // 新事件不参与消息重建：回放结果仍与 loop 消息一致。
      assert.deepEqual(replayMessages(events), result.messages)
    } finally {
      await registration.dispose()
    }
  } finally {
    await kernel.dispose()
  }
})
