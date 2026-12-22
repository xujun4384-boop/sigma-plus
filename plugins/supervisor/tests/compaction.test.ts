import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, SESSION_EVENT, createLogger, type SessionStore } from '@sigma-plus/core'
import {
  SUPERVISOR_DIALOG_SESSION_ID,
  type SupervisorChannel,
  type SupervisorChannelRegistry,
  type SupervisorInboundHandler,
} from '../src/index.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

test('管家的隐藏对话会话同样走全局上下文压缩机制', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-supervisor-compaction-'))
  const profilePath = join(home, 'profile.json')
  const shortReply = '【原始目标】收到\n【约束与偏好】无'
  const turns = Array.from({ length: 12 }, () => ({ text: shortReply }))
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: { model: 'mock-1', contextWindow: 6000, maxOutputTokens: 500, turns },
      },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
      { id: 'context-compaction', path: join(projectRoot, 'plugins', 'context-compaction') },
      {
        id: 'supervisor',
        path: join(projectRoot, 'plugins', 'supervisor'),
        config: {
          enabled: true,
          dailyAt: '22:00',
          model: { provider: 'mock', model: 'mock-1' },
          report: { notifyChannels: false },
        },
      },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    const channels = kernel.ctx.require<SupervisorChannelRegistry>('supervisor-channels')
    let handler: SupervisorInboundHandler | undefined
    const channel: SupervisorChannel = {
      id: 'test-channel',
      async send() {},
      onInbound(next) {
        handler = next
        return { dispose() { if (handler === next) handler = undefined } }
      },
    }
    const registration = channels.register(channel)
    try {
      assert.ok(handler)
      const first = await handler({ text: '第一轮：短消息', fromUserId: 'user-a' })
      assert.equal(typeof first, 'string')
      const second = await handler({ text: `第二轮：${'长文本'.repeat(1500)}`, fromUserId: 'user-a' })
      assert.equal(typeof second, 'string')
    } finally {
      registration.dispose()
    }

    const sessions = kernel.ctx.require<SessionStore>('session')
    const events = await sessions.read(SUPERVISOR_DIALOG_SESSION_ID)
    const compactions = events.filter((event) => event.type === SESSION_EVENT.compaction)
    assert.ok(compactions.length > 0, '隐藏对话会话应产生 compaction 事件')
    const data = compactions[0]?.data as { summary?: string; hook?: string }
    assert.ok(typeof data.summary === 'string' && data.summary.length > 0)
    assert.equal(data.hook, 'context-compaction')
    const ends = events.filter((event) => event.type === SESSION_EVENT.compactionEnd)
    assert.ok(ends.some((event) => (event.data as { compacted?: boolean }).compacted === true))
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})
