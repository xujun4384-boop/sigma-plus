import assert from 'node:assert/strict'
import test from 'node:test'
import { createLogger, type Agent, type AgentRunOptions } from '@sigma-plus/core'
import { AgentBridge, SessionBusyError, type WorkspaceService } from '../src/agent-bridge.ts'
import { RemoteHub } from '../src/hub.ts'

/**
 * 并行度以会话为单位：不同会话可以同时跑，同一会话仍然互斥。
 * 这里用可控的假 agent 验证锁的粒度，不依赖真实 loop。
 */

interface Pending {
  sessionId: string
  finish: () => void
}

function harness(): {
  bridge: AgentBridge
  pending: Pending[]
  release: (sessionId: string) => void
} {
  const pending: Pending[] = []
  const agent: Agent = {
    run(options: AgentRunOptions) {
      const sessionId = options.sessionId ?? `new-${pending.length + 1}`
      return new Promise((resolve) => {
        pending.push({
          sessionId,
          finish: () => resolve({ sessionId, text: '', messages: [], stopReason: 'complete' as const }),
        })
      })
    },
  }
  const workspace: WorkspaceService = {
    root: () => process.cwd(),
    extras: () => [],
    roots: () => [process.cwd()],
  }
  const bridge = new AgentBridge(new RemoteHub(), workspace, createLogger('test'))
  bridge.bind(agent)
  return {
    bridge,
    pending,
    release: (sessionId) => {
      const index = pending.findIndex((entry) => entry.sessionId === sessionId)
      if (index < 0) return
      const [item] = pending.splice(index, 1)
      item?.finish()
    },
  }
}

test('不同会话可以同时运行', async () => {
  const { bridge, pending, release } = harness()
  const first = bridge.runRemote({ prompt: 'a', sessionId: 'session-a' })
  const second = bridge.runRemote({ prompt: 'b', sessionId: 'session-b' })
  assert.deepEqual(pending.map((item) => item.sessionId).sort(), ['session-a', 'session-b'])

  release('session-a')
  release('session-b')
  const results = await Promise.all([first, second])
  assert.deepEqual(results.map((result) => result.sessionId).sort(), ['session-a', 'session-b'])
  bridge.unbind()
})

test('同一会话已有运行时拒绝新回合', async () => {
  const { bridge, release } = harness()
  const running = bridge.runRemote({ prompt: 'a', sessionId: 'session-a' })
  const rejected = await bridge.runRemote({ prompt: 'b', sessionId: 'session-a' })
    .then(() => undefined, (error: unknown) => error)
  assert.ok(rejected instanceof SessionBusyError)

  release('session-a')
  await running
  bridge.unbind()
})

test('会话结束后锁会释放', async () => {
  const { bridge, release } = harness()
  const first = bridge.runRemote({ prompt: 'a', sessionId: 'session-a' })
  release('session-a')
  await first

  const again = bridge.runRemote({ prompt: 'b', sessionId: 'session-a' })
  release('session-a')
  await again
  bridge.unbind()
})

test('没有 sessionId 的新会话允许并发创建', async () => {
  const { bridge, pending, release } = harness()
  const first = bridge.runRemote({ prompt: 'a' })
  const second = bridge.runRemote({ prompt: 'b' })
  assert.equal(pending.length, 2)

  release('new-1')
  release('new-2')
  await Promise.all([first, second])
  bridge.unbind()
})
