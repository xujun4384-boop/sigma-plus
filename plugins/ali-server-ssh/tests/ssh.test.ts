import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type {
  ApprovalBroker,
  Context,
  GuardDecision,
  GuardRegistry,
  PluginOperation,
  ToolDefinition,
  ToolExecutionContext,
  ToolResult,
} from '@sigma-plus/core'
import { createLogger } from '@sigma-plus/core'
import { apply } from '../src/index.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

interface Harness {
  tools: Map<string, ToolDefinition<never>>
  calls: string[]
  approveDecision: GuardDecision
  approvalAnswer: string
}

/** 最小假上下文：guards/approval 只记录判定，不真正弹窗。 */
function makeHarness(decision: GuardDecision = { kind: 'allow' }): Harness {
  const tools = new Map<string, ToolDefinition<never>>()
  const calls: string[] = []
  const harness: Harness = { tools, calls, approveDecision: decision, approvalAnswer: 'allowed-once' }

  const guards = {
    check: async (input: { action: string }) => {
      calls.push(`guard:${input.action}`)
      return harness.approveDecision
    },
  } as unknown as GuardRegistry
  const approval = {
    request: async (input: { title: string }) => {
      calls.push(`approval:${input.title}`)
      return harness.approvalAnswer
    },
  } as unknown as ApprovalBroker

  const ctx = {
    logger,
    get: (name: string) => (name === 'guards' ? guards : name === 'approval' ? approval : undefined),
    require: (name: string) => {
      if (name === 'tools') {
        return {
          register: (definition: ToolDefinition<never>) => {
            tools.set(definition.name, definition)
            return { dispose: () => tools.delete(definition.name) }
          },
        }
      }
      throw new Error(`服务未就绪: ${name}`)
    },
    effect: (fn: () => unknown) => { fn() },
  } as unknown as Context

  apply(ctx, {
    timeoutMs: 5000,
    servers: [{
      id: 'prod',
      label: '生产 ECS',
      host: '47.0.0.1',
      user: 'ops',
      keyPath: 'C:/keys/id_rsa',
    }],
  })
  return harness
}

function execOf(harness: Harness, name: string) {
  const tool = harness.tools.get(name) as ToolDefinition<Record<string, unknown>> | undefined
  if (!tool) throw new Error(`工具未注册: ${name}`)
  return (args: Record<string, unknown>): Promise<ToolResult> | ToolResult => tool.execute(args, {
    sessionId: 's1',
    cwd: process.cwd(),
    signal: new AbortController().signal,
    logger,
    progress: () => undefined,
    emit: async () => ({}) as never,
  } as ToolExecutionContext)
}

test('注册 ali_ssh_exec 与 ali_ssh_put 两个工具', () => {
  const harness = makeHarness()
  assert.ok(harness.tools.has('ali_ssh_exec'))
  assert.ok(harness.tools.has('ali_ssh_put'))
})

test('未配置的服务器标识会被拒绝', async () => {
  const harness = makeHarness()
  const result = await execOf(harness, 'ali_ssh_exec')({ server: 'unknown', command: 'ps -ef' })
  assert.equal(result.ok, false)
  assert.match(result.content, /未配置的服务器/u)
})

test('审批拒绝时不会发起任何远程命令', async () => {
  const harness = makeHarness({ kind: 'deny', reason: '用户不允许' })
  const result = await execOf(harness, 'ali_ssh_exec')({ server: 'prod', command: 'ps -ef' })
  assert.equal(result.ok, false)
  assert.match(result.content, /用户不允许/u)
  assert.deepEqual(harness.calls, ['guard:ali-ssh-exec'])
})

test('需要批准时会走统一审批弹窗', async () => {
  const harness = makeHarness({ kind: 'ask', reason: '远程执行需确认' })
  harness.approvalAnswer = 'rejected'
  const result = await execOf(harness, 'ali_ssh_exec')({ server: 'prod', command: 'ps -ef' })
  assert.equal(result.ok, false)
  assert.match(result.content, /未获批准/u)
  assert.deepEqual(harness.calls, ['guard:ali-ssh-exec', 'approval:远程操作需要批准'])
})

test('推送文件要求本机与远端都是绝对路径', async () => {
  const harness = makeHarness()
  const put = execOf(harness, 'ali_ssh_put')
  const relative = await put({ server: 'prod', localPath: 'a.txt', remotePath: '/tmp/a.txt' })
  assert.equal(relative.ok, false)
  assert.match(relative.content, /绝对路径/u)

  const remoteRelative = await put({ server: 'prod', localPath: 'C:/a.txt', remotePath: 'a.txt' })
  assert.equal(remoteRelative.ok, false)
  assert.match(remoteRelative.content, /远端绝对路径/u)
})

test('本机文件不存在时直接报错', async () => {
  const harness = makeHarness()
  const result = await execOf(harness, 'ali_ssh_put')({
    server: 'prod',
    localPath: join(tmpdir(), 'definitely-not-exist-ali-ssh.txt'),
    remotePath: '/tmp/a.txt',
  })
  assert.equal(result.ok, false)
  assert.match(result.content, /不存在/u)
})

test('命令为空时报缺少 command', async () => {
  const harness = makeHarness()
  const result = await execOf(harness, 'ali_ssh_exec')({ server: 'prod', command: '  ' })
  assert.equal(result.ok, false)
  assert.match(result.content, /缺少 command/u)
})
