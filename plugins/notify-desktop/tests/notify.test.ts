import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createLogger,
  type Agent,
  type AgentRunOptions,
  type AgentRunResult,
  type Context,
  type SessionEvent,
  type SessionStore,
} from '@sigma-plus/core'
import { apply, attach, type ElectronApi } from '../src/index.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

const USER_MESSAGE: SessionEvent = {
  seq: 1,
  ts: new Date().toISOString(),
  sessionId: 'session-1',
  type: 'message',
  data: { message: { role: 'user', content: '上海明天的天气预报' } },
} as SessionEvent

function makeSessions(events: SessionEvent[] = [USER_MESSAGE]): SessionStore {
  return { read: async () => events } as unknown as SessionStore
}

/** 假 agent：跑一轮就按给定 reason 收尾。 */
function makeAgent(reason: string): Agent {
  return {
    async run(options: AgentRunOptions): Promise<AgentRunResult> {
      options.onEvent?.({
        seq: 2,
        ts: new Date().toISOString(),
        sessionId: 'session-1',
        type: 'turn/end',
        data: { reason },
      } as SessionEvent)
      return {
        sessionId: 'session-1',
        text: '',
        messages: [],
        stopReason: reason === 'error' ? 'error' : 'complete',
      } as AgentRunResult
    },
  }
}

interface FakeElectron {
  api: ElectronApi
  shown: Array<{ title: string; body: string }>
  /** 触发最近一条通知的点击回调，用来验证「点击直达会话」。 */
  clickAll(): void
}

function fakeElectron(options: { focused?: boolean; windows?: number } = {}): FakeElectron {
  const shown: Array<{ title: string; body: string }> = []
  const clicks: Array<() => void> = []
  class FakeNotification {
    static isSupported(): boolean {
      return true
    }
    readonly #options: { title: string; body: string }
    constructor(item: { title: string; body: string }) {
      this.#options = item
    }
    on(event: 'click', listener: () => void): void {
      if (event === 'click') clicks.push(listener)
    }
    show(): void {
      shown.push(this.#options)
    }
  }
  const win = {
    isDestroyed: () => false,
    isFocused: () => options.focused === true,
    isMinimized: () => false,
    restore: () => undefined,
    show: () => undefined,
    focus: () => undefined,
  }
  const count = options.windows ?? 1
  return {
    api: {
      Notification: FakeNotification,
      BrowserWindow: { getAllWindows: () => Array.from({ length: count }, () => win) },
    },
    shown,
    clickAll: () => {
      for (const click of clicks) click()
    },
  }
}

function makeCtx(
  agent: Agent,
  cleanups: Array<() => void> = [],
  options: { events?: SessionEvent[]; emitted?: Array<{ type: string; payload: unknown }> } = {},
): Context {
  const sessions = makeSessions(options.events)
  return {
    logger,
    require: (name: string) => (name === 'agent' ? agent : sessions),
    effect: (fn: () => () => void) => {
      cleanups.push(fn())
    },
    events: {
      emit: (type: string, payload: unknown) => options.emitted?.push({ type, payload }),
      on: () => () => undefined,
    },
  } as unknown as Context
}

/** 通知是异步拼标题的，等一个宏任务再断言。 */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

test('非 Electron 宿主：apply 不改动 agent.run', () => {
  const agent = makeAgent('complete')
  const original = agent.run
  apply(makeCtx(agent))
  assert.equal(agent.run, original)
})

test('通知标题带会话名，正文取该会话最后一条回复', async () => {
  const agent = makeAgent('complete')
  const { api, shown } = fakeElectron()
  const assistant: SessionEvent = {
    seq: 3,
    ts: new Date().toISOString(),
    sessionId: 'session-1',
    type: 'message',
    data: { message: { role: 'assistant', content: '报告已生成，共 3 页' } },
  } as SessionEvent
  attach(makeCtx(agent, [], { events: [USER_MESSAGE, assistant] }), api)
  await agent.run({ prompt: '做一份天气报告' })
  await flush()
  assert.equal(shown.length, 1)
  assert.equal(shown[0]?.title, '上海明天的天气预报 · 任务完成')
  assert.equal(shown[0]?.body, '报告已生成，共 3 页')
})

test('失败时标题标任务失败，正文给失败原因', async () => {
  const agent = makeAgent('error')
  const { api, shown } = fakeElectron()
  attach(makeCtx(agent), api)
  await agent.run({ prompt: '跑一个长任务' })
  await flush()
  assert.equal(shown.length, 1)
  assert.equal(shown[0]?.title, '上海明天的天气预报 · 任务失败')
  assert.equal(shown[0]?.body, '运行失败，点击查看原因')
})

test('取消与超步数不打扰', async () => {
  for (const reason of ['aborted', 'max-iterations']) {
    const agent = makeAgent(reason)
    const { api, shown } = fakeElectron()
    attach(makeCtx(agent), api)
    await agent.run({ prompt: 'x' })
    await flush()
    assert.equal(shown.length, 0, `${reason} 不应弹通知`)
  }
})

test('没有任何标题时退回提示词，并压成一行', async () => {
  const agent = makeAgent('complete')
  const { api, shown } = fakeElectron()
  attach(makeCtx(agent, [], { events: [] }), api)
  await agent.run({ prompt: '把  这段\n提示词 当成标题' })
  await flush()
  assert.equal(shown[0]?.title, '把 这段 提示词 当成标题 · 任务完成')
  assert.equal(shown[0]?.body, '点击查看结果')
})

test('点击通知让界面打开对应会话', async () => {
  const agent = makeAgent('complete')
  const { api, clickAll } = fakeElectron()
  const emitted: Array<{ type: string; payload: unknown }> = []
  attach(makeCtx(agent, [], { emitted }), api)
  await agent.run({ prompt: '做一份天气报告' })
  await flush()
  clickAll()
  assert.deepEqual(emitted, [{ type: 'notify/open-session', payload: { sessionId: 'session-1' } }])
})

test('窗口在前台时不弹', async () => {
  const agent = makeAgent('complete')
  const { api, shown } = fakeElectron({ focused: true })
  attach(makeCtx(agent), api)
  await agent.run({ prompt: 'x' })
  await flush()
  assert.equal(shown.length, 0)
})

test('子代理的子会话不弹', async () => {
  const agent = makeAgent('complete')
  const { api, shown } = fakeElectron()
  attach(makeCtx(agent), api)
  await agent.run({ prompt: 'x', delegated: true })
  await agent.run({ prompt: 'y', parentSessionId: 'parent-1' })
  await flush()
  assert.equal(shown.length, 0)
})

test('没有窗口时不抛错', async () => {
  const agent = makeAgent('complete')
  const { api, shown } = fakeElectron({ windows: 0 })
  attach(makeCtx(agent), api)
  await agent.run({ prompt: 'x' })
  await flush()
  assert.equal(shown.length, 0)
})

test('卸载后恢复 agent.run，且不会覆盖外层的包装', () => {
  const agent = makeAgent('complete')
  const original = agent.run
  const cleanups: Array<() => void> = []
  attach(makeCtx(agent, cleanups), fakeElectron().api)
  assert.notEqual(agent.run, original)
  cleanups.forEach((dispose) => dispose())
  assert.equal(agent.run, original)

  // 外层（如远程桥接）后包一层时，本插件卸载不能把它一起撤掉。
  const outer = async () => ({ sessionId: 's', text: '', messages: [], stopReason: 'complete' }) as AgentRunResult
  const agent2 = makeAgent('complete')
  const cleanups2: Array<() => void> = []
  attach(makeCtx(agent2, cleanups2), fakeElectron().api)
  agent2.run = outer
  cleanups2.forEach((dispose) => dispose())
  assert.equal(agent2.run, outer)
})
