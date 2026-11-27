import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger } from '@sigma-plus/core'
import { metersOf, readPath } from '../src/paths.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })
const repoRoot = process.cwd()

test('readPath 支持对象、数组下标与缺失路径', () => {
  const payload = { a: { b: [{ c: 7 }] }, list: [{ name: 'x' }] }
  assert.equal(readPath(payload, 'a.b[0].c'), 7)
  assert.equal(readPath(payload, 'list[0].name'), 'x')
  assert.equal(readPath(payload, 'a.missing.c'), undefined)
  assert.equal(readPath(payload, 'a.b[3].c'), undefined)
  assert.deepEqual(readPath(payload, ''), payload)
})

test('余额类：金额与币种按路径提取', () => {
  const meters = metersOf([
    { label: '余额', amount: 'balance_infos[0].total_balance', currency: 'balance_infos[0].currency' },
  ], { balance_infos: [{ currency: 'CNY', total_balance: '12.34' }] })
  assert.deepEqual(meters, [{ label: '余额', kind: 'amount', amount: 12.34, currency: 'CNY' }])
})

test('配额类：上限 + 剩余换算成已用，支持 scope', () => {
  const meters = metersOf([
    { label: '本周', scope: 'usage', limit: 'limit', remaining: 'remaining', resetAt: 'resetTime' },
  ], { usage: { limit: 100, remaining: 30, resetTime: '2026-01-01T00:00:00.000Z' } })
  assert.equal(meters.length, 1)
  assert.equal(meters[0]?.used, 70)
  assert.equal(meters[0]?.limit, 100)
  assert.equal(meters[0]?.resetAt, '2026-01-01T00:00:00.000Z')
})

test('数组按字段筛选，命中不到时退回全集', () => {
  const config = [{
    items: 'balance_infos',
    where: { path: 'currency', equals: 'CNY' },
    labelPath: 'currency',
    amount: 'total_balance',
    currency: 'currency',
  }]
  const both = metersOf(config, {
    balance_infos: [
      { currency: 'USD', total_balance: '2.00' },
      { currency: 'CNY', total_balance: '110.00' },
    ],
  })
  assert.deepEqual(both, [{ label: 'CNY', kind: 'amount', amount: 110, currency: 'CNY' }])

  // 账号只有美元时不应一片空白：筛选为空就退回全集。
  const onlyUsd = metersOf(config, { balance_infos: [{ currency: 'USD', total_balance: '2.00' }] })
  assert.equal(onlyUsd.length, 1)
  assert.equal(onlyUsd[0]?.label, 'USD')
  assert.equal(onlyUsd[0]?.amount, 2)
})

test('百分比类：数组每项各生成一条，标题取字段并拼后缀', () => {
  const meters = metersOf([{
    items: 'rows',
    labelPath: 'name',
    labelSuffix: ' · 周',
    remainingPercent: 'left',
    resetInMs: 'ms',
  }], { rows: [{ name: 'm1', left: 90, ms: 3600000 }, { name: 'm2', left: 40, ms: 0 }] }, Date.parse('2026-01-01T00:00:00.000Z'))
  assert.equal(meters.length, 2)
  assert.equal(meters[0]?.label, 'm1 · 周')
  assert.equal(meters[0]?.limit, 100)
  assert.equal(meters[0]?.used, 10)
  assert.equal(meters[0]?.percentOnly, true)
  assert.equal(meters[0]?.resetAt, '2026-01-01T01:00:00.000Z')
  assert.equal(meters[1]?.used, 60)
})

test('同时声明计数与百分比时优先用计数，计数为 0 才退回百分比', () => {
  const config = [{
    items: 'rows',
    labelPath: 'name',
    used: 'used',
    limit: 'total',
    remainingPercent: 'left',
  }]
  const withCounts = metersOf(config, { rows: [{ name: 'a', used: 12, total: 40, left: 70 }] })
  assert.deepEqual(withCounts, [{ label: 'a', kind: 'quota', used: 12, limit: 40 }])

  const percentOnly = metersOf(config, { rows: [{ name: 'b', used: 0, total: 0, left: 25 }] })
  assert.deepEqual(percentOnly, [{ label: 'b', kind: 'quota', used: 75, limit: 100, percentOnly: true }])
})

/** 起一个本地 HTTP 服务，模拟厂商返回；同时校验 Authorization。 */
async function startFakeProvider(): Promise<{ server: Server; port: number; seen: string[] }> {
  const seen: string[] = []
  const server = createServer((request, response) => {
    seen.push(String(request.headers.authorization ?? ''))
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ balance_infos: [{ currency: 'CNY', total_balance: '88.50' }] }))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  const port = typeof address === 'object' && address !== null ? address.port : 0
  return { server, port, seen }
}

async function makeKernel(providers: unknown[]): Promise<{ kernel: Kernel; home: string }> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-usage-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{
      id: 'provider-usage',
      path: join(repoRoot, 'plugins', 'provider-usage'),
      config: { providers, timeoutMs: 5000, cacheSeconds: 0 },
    }],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot: repoRoot, homeDir: home, profilePath, logger })
  await kernel.load()
  return { kernel, home }
}

interface Snapshot {
  fetchedAt: string
  items: Array<{
    id: string
    ok: boolean
    missingKey?: boolean
    error?: string
    meters: Array<{ kind: string; amount?: number; currency?: string; used?: number; limit?: number }>
  }>
}

test('内核插件按配置请求接口并归一化读数', async () => {
  const { server, port, seen } = await startFakeProvider()
  process.env.SIGMA_USAGE_TEST_KEY = 'test-key'
  const { kernel, home } = await makeKernel([{
    id: 'demo',
    label: '演示',
    url: `http://127.0.0.1:${port}/balance`,
    keyRef: 'SIGMA_USAGE_TEST_KEY',
    meters: [{ label: '余额', amount: 'balance_infos[0].total_balance', currency: 'balance_infos[0].currency' }],
  }])
  try {
    const snapshot = await kernel.rpc.invoke('provider-usage', 'query', {}) as Snapshot
    assert.equal(snapshot.items.length, 1)
    assert.equal(snapshot.items[0]?.ok, true)
    assert.deepEqual(snapshot.items[0]?.meters, [
      { label: '余额', kind: 'amount', amount: 88.5, currency: 'CNY' },
    ])
    assert.deepEqual(seen, ['Bearer test-key'])
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
    server.close()
    delete process.env.SIGMA_USAGE_TEST_KEY
  }
})

test('缺少凭据时标记 missingKey，而不是抛错', async () => {
  const { kernel, home } = await makeKernel([{
    id: 'demo',
    url: 'http://127.0.0.1:1/never',
    keyRef: 'SIGMA_USAGE_ABSENT_KEY',
    meters: [{ label: '余额', amount: 'x' }],
  }])
  try {
    const snapshot = await kernel.rpc.invoke('provider-usage', 'query', {}) as Snapshot
    assert.equal(snapshot.items[0]?.ok, false)
    assert.equal(snapshot.items[0]?.missingKey, true)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

test('未配置厂商时返回空列表', async () => {
  const { kernel, home } = await makeKernel([])
  try {
    const snapshot = await kernel.rpc.invoke('provider-usage', 'query', {}) as Snapshot
    assert.deepEqual(snapshot.items, [])
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
  }
})
