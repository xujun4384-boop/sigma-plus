import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger } from '@sigma-plus/core'
import { nextCronOccurrence, parseCron } from '../src/cron.ts'
import { nextOccurrence, normalizeTiming, type ScheduleTask } from '../src/domain.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

function makeDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

test('Cron：五段表达式计算下一次发生时点', () => {
  const monday = new Date(2026, 0, 5, 10, 7, 30)
  const fields = parseCron('*/15 9-17 * * 1-5')
  const next = nextCronOccurrence(fields, monday)
  assert.ok(next)
  assert.equal(next.getHours(), 10)
  assert.equal(next.getMinutes(), 15)
  assert.equal(next.getDate(), 5)

  const weekend = new Date(2026, 0, 3, 12, 0, 0)
  const future = nextCronOccurrence(parseCron('0 9 * * 1-5'), weekend)
  assert.ok(future)
  assert.equal(future.getDay(), 1)
  assert.equal(future.getHours(), 9)
})

test('Cron：日与周同时受限时取并集', () => {
  const fields = parseCron('0 12 1 * 1')
  const base = new Date(2026, 0, 6, 13, 0, 0)
  const next = nextCronOccurrence(fields, base)
  assert.ok(next)
  const isFirstDay = next.getDate() === 1
  const isMonday = next.getDay() === 1
  assert.ok(isFirstDay || isMonday)
})

test('Cron：非法表达式给出可读错误', () => {
  assert.throws(() => parseCron('* * *'), /五段/u)
  assert.throws(() => parseCron('61 * * * *'), /范围/u)
  assert.throws(() => parseCron('* * * * 8'), /范围/u)
})

test('daily / weekly / every / at 的下一次发生时点', () => {
  const base = new Date(2026, 0, 5, 10, 0, 30)

  const daily = nextOccurrence(normalizeTiming({ kind: 'daily', time: '09:00' }, base), base)
  assert.ok(daily)
  assert.equal(daily.getDate(), 6)
  assert.equal(daily.getHours(), 9)

  const weekly = nextOccurrence(
    normalizeTiming({ kind: 'weekly', time: '09:00', weekdays: [1] }, base),
    base,
  )
  assert.ok(weekly)
  assert.equal(weekly.getDay(), 1)
  assert.equal(weekly.getDate(), 12)

  const every = normalizeTiming({ kind: 'every', everySeconds: 60 }, base)
  const tick = nextOccurrence(every, new Date(base.getTime() + 30_000))
  assert.ok(tick)
  assert.equal(tick.getTime(), base.getTime() + 60_000)

  const at = normalizeTiming({ kind: 'at', at: new Date(base.getTime() + 3600_000).toISOString() }, base)
  assert.ok(nextOccurrence(at, base))
  assert.equal(nextOccurrence(at, new Date(base.getTime() + 7200_000)), undefined)
})

test('定时任务：创建、列表、暂停、删除与立即执行', async () => {
  const home = await makeDir('sigma-schedule-home-')
  const workspace = await makeDir('sigma-schedule-ws-')
  const profilePath = join(home, 'profile.json')
  const projectRoot = process.cwd()
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'provider-mock', path: join(projectRoot, 'plugins', 'provider-mock'), config: {
        turns: [{ text: '定时任务执行完成' }],
      } },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
      { id: 'schedule', path: join(projectRoot, 'plugins', 'schedule') },
      { id: 'llm-selection', path: join(projectRoot, 'plugins', 'llm-selection') },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger })
  await kernel.load()
  try {
    assert.ok(kernel.tools.get('schedule_create'))
    assert.ok(kernel.tools.get('schedule_list'))
    assert.ok(kernel.tools.get('schedule_view'))
    assert.ok(kernel.tools.get('schedule_edit'))
    await kernel.rpc.invoke('llm-selection', 'set', {
      provider: 'mock',
      model: 'mock-1',
      reasoning: 'high',
    })

    const future = new Date(Date.now() + 3600_000).toISOString()
    const created = await kernel.rpc.invoke('schedule', 'create', {
      title: '检查部署',
      prompt: '检查部署状态',
      kind: 'at',
      at: future,
      targetKind: 'new_once',
      cwd: workspace,
      provider: 'ignored-provider',
      model: 'ignored-model',
    }) as ScheduleTask
    assert.equal(created.status, 'active')
    assert.equal(created.title, '检查部署')
    // 定时任务不再保存模型快照。
    assert.equal((created as unknown as Record<string, unknown>).provider, undefined)
    assert.equal((created as unknown as Record<string, unknown>).model, undefined)

    const page = await kernel.rpc.invoke('schedule', 'list', {}) as { total: number; items: ScheduleTask[] }
    assert.equal(page.total, 1)
    assert.equal(page.items[0]?.id, created.id)

    const stored = JSON.parse(await readFile(join(home, 'schedule.json'), 'utf8')) as {
      tasks: ScheduleTask[]
    }
    assert.equal(stored.tasks.length, 1)

    const paused = await kernel.rpc.invoke('schedule', 'edit', {
      id: created.id,
      action: 'update',
      active: false,
    }) as ScheduleTask
    assert.equal(paused.status, 'paused')

    const started: string[] = []
    const finished: string[] = []
    const offStart = kernel.events.on('schedule/delivering', (payload) => {
      const data = payload as { sessionId?: string } | undefined
      if (data?.sessionId) started.push(data.sessionId)
    })
    const offDone = kernel.events.on('schedule/delivered', (payload) => {
      const data = payload as { sessionId?: string } | undefined
      if (data?.sessionId) finished.push(data.sessionId)
    })

    const ran = await kernel.rpc.invoke('schedule', 'run', { id: created.id }) as ScheduleTask
    assert.equal(ran.lastRun?.ok, true, JSON.stringify(ran.lastRun))
    assert.ok(ran.lastRun?.sessionId)
    // 事件必须走内核 events 服务，界面才能收到刷新通知。
    assert.ok(started.includes(String(ran.lastRun?.sessionId)))
    assert.ok(finished.includes(String(ran.lastRun?.sessionId)))
    offStart.dispose()
    offDone.dispose()

    const sessions = await kernel.sessions.list()
    assert.ok(sessions.includes(String(ran.lastRun?.sessionId)))
    const events = await kernel.sessions.read(String(ran.lastRun?.sessionId))
    const start = events.find((event) => event.type === 'turn/start')
    const startData = start?.data as { provider?: string; model?: string; reasoning?: string } | undefined
    assert.equal(startData?.provider, 'mock')
    assert.equal(startData?.model, 'mock-1')
    assert.equal(startData?.reasoning, 'high')
    const messages = events.filter((event) => event.type === 'message')
    assert.ok(messages.length > 0)
    assert.match(JSON.stringify(messages), /定时任务/u)
    assert.match(JSON.stringify(messages), /检查部署状态/u)

    // 相对延迟：after 换算成绝对时间，适合“到点回来看看”的长任务。
    const before = Date.now()
    const later = await kernel.rpc.invoke('schedule', 'create', {
      title: '稍后回看',
      prompt: '回看构建进度',
      kind: 'after',
      afterSeconds: 1800,
      targetKind: 'session',
      sessionId: created.target.kind === 'session' ? created.target.sessionId : 'x',
    }) as ScheduleTask
    assert.equal(later.timing.kind, 'at')
    const delay = Date.parse(later.nextRun ?? '') - before
    assert.ok(delay >= 1_790_000 && delay <= 1_810_000, `delay=${delay}`)
    await kernel.rpc.invoke('schedule', 'edit', { id: later.id, action: 'delete' })

    // 非法延迟必须被拒绝。
    await assert.rejects(
      () => kernel.rpc.invoke('schedule', 'create', {
        title: '非法延迟', prompt: 'x', kind: 'after', afterSeconds: 0,
      }),
      /after_seconds/u,
    )

    // 全局模型选择指向不存在的 provider 时，投递必须标记失败，不能显示“执行成功”。
    await kernel.rpc.invoke('llm-selection', 'set', {
      provider: 'no-such-provider',
      model: 'no-such-model',
    })
    const broken = await kernel.rpc.invoke('schedule', 'create', {
      title: '错误模型',
      prompt: '这条应该失败',
      kind: 'at',
      at: new Date(Date.now() + 3600_000).toISOString(),
      targetKind: 'new',
      cwd: workspace,
    }) as ScheduleTask
    const failed = await kernel.rpc.invoke('schedule', 'run', { id: broken.id }) as ScheduleTask
    assert.equal(failed.lastRun?.ok, false)
    assert.ok(failed.lastRun?.error)

    const deleted = await kernel.rpc.invoke('schedule', 'edit', {
      id: created.id,
      action: 'delete',
    }) as { deleted: true }
    assert.equal(deleted.deleted, true)
    await kernel.rpc.invoke('schedule', 'edit', { id: broken.id, action: 'delete' })
    const empty = await kernel.rpc.invoke('schedule', 'list', {}) as { total: number }
    assert.equal(empty.total, 0)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('定时任务：加载时清除旧任务里的模型快照', async () => {
  const projectRoot = process.cwd()
  const home = await makeDir('sigma-schedule-legacy-')
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'workspace', path: join(projectRoot, 'plugins', 'workspace') },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
      { id: 'schedule', path: join(projectRoot, 'plugins', 'schedule') },
    ],
  }), 'utf8')
  await writeFile(join(home, 'schedule.json'), JSON.stringify({
    version: 1,
    tasks: [{
      id: 'legacy-task',
      title: '旧任务',
      prompt: '旧任务内容',
      timing: { kind: 'at', at: new Date(Date.now() + 3600_000).toISOString() },
      target: { kind: 'new' },
      status: 'active',
      nextRun: new Date(Date.now() + 3600_000).toISOString(),
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      provider: 'workbuddy-local',
      model: 'hy4flash-free',
      reasoning: 'high',
    }],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger })
  await kernel.load()
  try {
    const page = await kernel.rpc.invoke('schedule', 'list', {}) as {
      items: Array<Record<string, unknown>>
    }
    assert.equal(page.items.length, 1)
    assert.equal(page.items[0]?.provider, undefined)
    assert.equal(page.items[0]?.model, undefined)
    assert.equal(page.items[0]?.reasoning, undefined)
    const stored = JSON.parse(await readFile(join(home, 'schedule.json'), 'utf8')) as {
      tasks: Array<Record<string, unknown>>
    }
    assert.equal(stored.tasks[0]?.provider, undefined)
    assert.equal(stored.tasks[0]?.model, undefined)
    assert.equal(stored.tasks[0]?.reasoning, undefined)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})
