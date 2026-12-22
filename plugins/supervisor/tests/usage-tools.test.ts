import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type ToolDefinition, type ToolExecutionContext } from '@sigma-plus/core'
import { SUPERVISOR_SYSTEM_PROMPT } from '../src/judge.ts'
import { normalizeUsageSnapshot, renderUsageText, type UsageView } from '../src/usage-tools.ts'

const repoRoot = process.cwd()
const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

function execFor(cwd: string): ToolExecutionContext {
  return {
    sessionId: 'supervisor-test',
    cwd,
    signal: new AbortController().signal,
    logger: silent,
    progress: () => undefined,
    emit: async (type, data) => ({
      seq: 0,
      ts: new Date().toISOString(),
      sessionId: 'supervisor-test',
      type,
      data,
    }),
  }
}

async function startFakeUsage(): Promise<{ server: Server; port: number }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      balance: 3.5,
      quota: { used: 92, limit: 100, resetAt: '2026-12-19T00:00:00.000Z' },
    }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return { server, port }
}

async function makeKernel(plugins: unknown[]): Promise<{ kernel: Kernel; home: string }> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-supervisor-usage-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({ plugins }), 'utf8')
  const kernel = await Kernel.create({ projectRoot: repoRoot, homeDir: home, profilePath, logger: silent })
  await kernel.load()
  return { kernel, home }
}

function basePlugins(extra: unknown[] = []): unknown[] {
  return [
    ...extra,
    { id: 'provider-mock', path: join(repoRoot, 'plugins', 'provider-mock'), config: { turns: [{ text: 'ok' }] } },
    { id: 'agent-loop', path: join(repoRoot, 'packages', 'agent-loop') },
    {
      id: 'supervisor',
      path: join(repoRoot, 'plugins', 'supervisor'),
      config: { enabled: true, dailyAt: '22:00', model: { provider: 'mock', model: 'mock-1' }, report: { notifyChannels: false } },
    },
  ]
}

test('用量读数归一化：余额、配额、百分比与查询失败', () => {
  const view = normalizeUsageSnapshot({
    fetchedAt: '2026-12-18T15:00:00.000Z',
    items: [
      {
        id: 'a',
        label: '演示 A',
        ok: true,
        meters: [
          { label: '余额', kind: 'amount', amount: 88.5, currency: 'CNY' },
          { label: '配额', kind: 'quota', used: 92, limit: 100, resetAt: '2026-12-19T00:00:00.000Z' },
        ],
      },
      {
        id: 'b',
        label: '演示 B',
        ok: true,
        meters: [{ label: '周', kind: 'quota', used: 75, limit: 100, percentOnly: true }],
      },
      { id: 'c', label: '演示 C', ok: false, missingKey: true, error: '未配置凭据', meters: [] },
      { id: 'd', label: '演示 D', ok: false, error: 'HTTP 500', meters: [] },
    ],
  })
  assert.equal(view.providers.length, 4)
  const quota = view.providers[0]?.meters[1]
  assert.equal(quota?.usedPercent, 92)
  assert.equal(quota?.remaining, 8)
  assert.equal(quota?.remainingPercent, 8)
  const percentOnly = view.providers[1]?.meters[0]
  assert.equal(percentOnly?.usedPercent, 75)
  assert.equal(percentOnly?.remainingPercent, 25)

  const text = renderUsageText(view)
  assert.match(text, /演示 A · 余额：88\.5 CNY/u)
  assert.match(text, /演示 A · 配额：已用 92%（已用 92\/100），剩余 8，重置时间 2026-12-19T00:00:00\.000Z/u)
  assert.match(text, /演示 B · 周：已用 75%，剩余 25%/u)
  assert.match(text, /演示 C：未配置凭据，无法查询/u)
  assert.match(text, /演示 D：查询失败（HTTP 500）/u)

  const empty = normalizeUsageSnapshot(undefined)
  assert.equal(empty.providers.length, 0)
  assert.match(renderUsageText(empty), /没有任何可查询的用量来源/u)
})

test('巡检与对话提示词都要求使用 supervisor_usage', async () => {
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('supervisor_usage'))
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('每日定时巡检（输入不带 wakeReason）开始时必须先调用一次'))
  // 定向复核不应顺手拉取无关用量，避免复核汇报被用量噪音占据。
  assert.ok(SUPERVISOR_SYSTEM_PROMPT.includes('定向自主唤醒复核（输入带 wakeReason）时，只有复核目的本身涉及用量/余额/配额时才调用'))
})

test('supervisor_usage 工具转发厂商用量查询并返回可读读数', async () => {
  const { server, port } = await startFakeUsage()
  const { kernel, home } = await makeKernel(basePlugins([{
    id: 'provider-usage',
    path: join(repoRoot, 'plugins', 'provider-usage'),
    config: {
      providers: [{
        id: 'demo',
        label: '演示厂商',
        url: `http://127.0.0.1:${port}/usage`,
        auth: 'none',
        meters: [
          { label: '余额', amount: 'balance', currencyText: 'CNY' },
          { label: '配额', scope: 'quota', used: 'used', limit: 'limit', resetAt: 'resetAt' },
        ],
      }],
      timeoutMs: 5000,
      cacheSeconds: 0,
    },
  }]))
  try {
    const tool = kernel.tools.get('supervisor_usage') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(tool, 'supervisor_usage 工具应已注册')
    const result = await tool.execute({ refresh: true }, execFor(home))
    assert.equal(result.ok, true, String(result.content))
    const data = result.data as UsageView
    assert.equal(data.providers.length, 1)
    assert.equal(data.providers[0]?.ok, true)
    const quota = data.providers[0]?.meters.find((meter) => meter.kind === 'quota')
    assert.equal(quota?.usedPercent, 92)
    assert.equal(quota?.remaining, 8)
    assert.match(String(result.content), /演示厂商 · 余额：3\.5 CNY/u)
    assert.match(String(result.content), /演示厂商 · 配额：已用 92%/u)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    server.close()
  }
})

test('用量插件未启用时工具如实返回无法查询', async () => {
  const { kernel, home } = await makeKernel(basePlugins())
  try {
    const tool = kernel.tools.get('supervisor_usage') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(tool)
    const result = await tool.execute({}, execFor(home))
    assert.equal(result.ok, false)
    assert.match(String(result.content), /无法查询 token 用量/u)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})
