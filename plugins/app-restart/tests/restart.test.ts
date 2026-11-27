import assert from 'node:assert/strict'
import test from 'node:test'
import {
  createLogger,
  type Agent,
  type AgentRunOptions,
  type AgentRunResult,
  type Context,
  type PluginOperation,
  type SessionEvent,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolResult,
} from '@sigma-plus/core'
import { attach, loadRestartHost, scheduleRestart, type RestartHost } from '../src/index.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

/** 跑一轮就按给定 reason 收尾的假 agent。 */
function makeAgent(reason = 'complete'): Agent {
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

interface Harness {
  ctx: Context
  agent: Agent
  runTool: (args: { reason?: string }, overrides?: Partial<ToolExecutionContext>) => Promise<ToolResult>
  invokeRpc: (payload: unknown) => Promise<unknown>
}

/** 用最小假 Context 装配插件；只实现 attach 真正用到的几个接口。 */
function makeHarness(options: { withAgent?: boolean } = {}): Harness {
  const agent = makeAgent()
  const tools = new Map<string, ToolDefinition<never>>()
  const operations = new Map<string, PluginOperation>()

  const ctx = {
    logger,
    get: (name: string) => (name === 'agent' && options.withAgent !== false ? agent : undefined),
    require: (name: string) => {
      if (name === 'tools') {
        return {
          register: (definition: ToolDefinition<never>) => {
            tools.set(definition.name, definition)
            return { dispose: () => tools.delete(definition.name) }
          },
        }
      }
      if (name === 'rpc') {
        return {
          register: (_caller: unknown, operation: string, definition: PluginOperation) => {
            operations.set(operation, definition)
            return { dispose: () => operations.delete(operation) }
          },
        }
      }
      throw new Error(`服务未就绪: ${name}`)
    },
    effect: (fn: () => unknown) => { fn() },
  } as unknown as Context

  const runTool: Harness['runTool'] = async (args, overrides = {}) => {
    const tool = tools.get('app_restart') as ToolDefinition<{ reason?: string }> | undefined
    if (!tool) throw new Error('app_restart 未注册')
    const exec = {
      sessionId: 'session-1',
      cwd: process.cwd(),
      signal: new AbortController().signal,
      logger,
      progress: () => undefined,
      emit: async () => ({}) as SessionEvent,
      ...overrides,
    } as ToolExecutionContext
    return tool.execute(args, exec)
  }

  const invokeRpc: Harness['invokeRpc'] = async (payload) => {
    const operation = operations.get('restart')
    if (!operation) throw new Error('restart 未注册')
    return operation.execute(payload)
  }

  return { ctx, agent, runTool, invokeRpc }
}

function fakeHost(calls: string[]): RestartHost {
  return {
    relaunch: () => calls.push('relaunch'),
    quit: () => calls.push('quit'),
    exit: () => calls.push('exit'),
  }
}

function flush(ms = 20): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

test('非 Electron 宿主没有重启能力', () => {
  assert.equal(loadRestartHost(), undefined)
})

test('到点后先请求重开，再走正常退出', async () => {
  const calls: string[] = []
  scheduleRestart(fakeHost(calls), 0)
  await flush()
  assert.deepEqual(calls.slice(0, 2), ['relaunch', 'quit'])
})

test('退出被拦住时兜底强退', async () => {
  const calls: string[] = []
  scheduleRestart(fakeHost(calls), 0, undefined, 10)
  await flush(60)
  assert.equal(calls.includes('exit'), true)
})

test('无宿主：app_restart 返回失败而不是抛错', async () => {
  const harness = makeHarness()
  attach(harness.ctx, {}, undefined)
  const result = await harness.runTool({ reason: '测试' })
  assert.equal(result.ok, false)
  assert.match(result.content, /不支持应用重启/u)
})

test('模型触发：本轮结束后才重启', async () => {
  const calls: string[] = []
  const harness = makeHarness()
  attach(harness.ctx, { graceMs: 0 }, fakeHost(calls))
  const result = await harness.runTool({ reason: '装完插件' })
  assert.equal(result.ok, true)
  assert.deepEqual(calls, [])

  await harness.agent.run({ prompt: '重启一下' })
  await flush()
  assert.deepEqual(calls.slice(0, 2), ['relaunch', 'quit'])
})

test('子代理不能重启应用，也不会打断父级任务', async () => {
  const calls: string[] = []
  const harness = makeHarness()
  attach(harness.ctx, { graceMs: 0 }, fakeHost(calls))
  const result = await harness.runTool({ reason: '子任务' }, { delegated: true })
  assert.equal(result.ok, false)
  assert.match(result.content, /主代理/u)

  await harness.agent.run({ prompt: 'x', delegated: true, parentSessionId: 'parent-1' })
  await flush()
  assert.deepEqual(calls, [])
})

test('关闭等待本轮结束：收到请求就重启', async () => {
  const calls: string[] = []
  const harness = makeHarness()
  attach(harness.ctx, { waitForTurnEnd: false, graceMs: 0 }, fakeHost(calls))
  const result = await harness.runTool({})
  assert.equal(result.ok, true)
  await flush()
  assert.deepEqual(calls.slice(0, 2), ['relaunch', 'quit'])
})

test('界面 RPC 立即重启', async () => {
  const calls: string[] = []
  const harness = makeHarness()
  attach(harness.ctx, { graceMs: 0 }, fakeHost(calls))
  const result = await harness.invokeRpc({ reason: '设置页' })
  assert.deepEqual(result, { ok: true })
  await flush()
  assert.deepEqual(calls.slice(0, 2), ['relaunch', 'quit'])
})

test('没有 agent 服务时仍然注册工具与操作', async () => {
  const harness = makeHarness({ withAgent: false })
  attach(harness.ctx, {}, fakeHost([]))
  const result = await harness.runTool({})
  assert.equal(result.ok, true)
})
