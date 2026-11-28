import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type AgentPresetService,
  type PluginRpcRegistry,
} from '@sigma-plus/core'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function makeKernel(homeDir?: string): Promise<{ kernel: Kernel; home: string }> {
  const home = homeDir ?? await mkdtemp(join(tmpdir(), 'sigma-agents-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{ id: 'agent-presets', path: join(process.cwd(), 'plugins', 'agent-presets') }],
  }), 'utf8')
  const kernel = await Kernel.create({
    projectRoot: process.cwd(),
    profilePath,
    homeDir: home,
    logger,
  })
  await kernel.load()
  return { kernel, home }
}

function serviceOf(kernel: Kernel): AgentPresetService {
  return kernel.ctx.require<AgentPresetService>('agent-presets')
}

test('保存时归一化条目：去空白、丢弃无 id 与重复项，未知默认值被忽略', async () => {
  const { kernel, home } = await makeKernel()
  const service = serviceOf(kernel)
  let changes = 0
  const subscription = service.onChange(() => {
    changes += 1
  })

  try {
    await service.save({
      agents: [
        { id: ' reviewer ', name: ' 代码审查 ', tools: [' read ', 'read', '', 42], maxIterations: 4 },
        { id: '   ' },
        { id: 'reviewer', name: '后出现' },
      ],
      defaultAgent: 'nope',
    })

    const agents = service.list()
    assert.equal(agents.length, 1)
    assert.equal(agents[0]?.id, 'reviewer')
    assert.equal(agents[0]?.name, '代码审查')
    assert.deepEqual(agents[0]?.tools, ['read'])
    assert.equal(agents[0]?.maxIterations, 4)
    assert.equal(service.defaultId(), undefined)
    assert.equal(changes, 1)

    const saved = JSON.parse(await readFile(join(home, 'agents.json'), 'utf8')) as {
      agents: unknown[]
      defaultAgent?: string
    }
    assert.equal(saved.agents.length, 1)
    assert.equal(saved.defaultAgent, undefined)
  } finally {
    subscription.dispose()
    await kernel.dispose()
  }
})

test('重启后从 agents.json 恢复列表与默认项', async () => {
  const first = await makeKernel()
  try {
    await serviceOf(first.kernel).save({
      agents: [{ id: 'reviewer', system: '只审查' }, { id: 'planner' }],
      defaultAgent: 'planner',
    })
  } finally {
    await first.kernel.dispose()
  }

  const second = await makeKernel(first.home)
  try {
    const service = serviceOf(second.kernel)
    assert.deepEqual(service.list().map((agent) => agent.id), ['reviewer', 'planner'])
    assert.equal(service.get('reviewer')?.system, '只审查')
    assert.equal(service.defaultId(), 'planner')
  } finally {
    await second.kernel.dispose()
  }
})

test('rpc state/save 供设置页读写，并对非法参数给出可读错误', async () => {
  const { kernel } = await makeKernel()
  const rpc = kernel.ctx.require<PluginRpcRegistry>('rpc')

  try {
    await rpc.invoke('agent-presets', 'save', {
      agents: [{ id: 'reviewer', model: 'deepseek-chat' }],
      defaultAgent: 'reviewer',
    })
    const state = await rpc.invoke('agent-presets', 'state') as {
      agents: Array<{ id: string }>
      defaultAgent?: string
    }
    assert.equal(state.agents.length, 1)
    assert.equal(state.agents[0]?.id, 'reviewer')
    assert.equal(state.defaultAgent, 'reviewer')

    await assert.rejects(
      () => rpc.invoke('agent-presets', 'save', { agents: 'x' }),
      /参数不合法/u,
    )
  } finally {
    await kernel.dispose()
  }
})

test('没有用户文件时载入仓库内置默认智能体', async () => {
  const { kernel } = await makeKernel()

  try {
    const ids = serviceOf(kernel).list().map((agent) => agent.id)
    assert.ok(ids.includes('enterprise-search'), '应包含内置的企业查询智能体')
    assert.ok(ids.length >= 7, '内置默认应提供整套预置智能体')
  } finally {
    await kernel.dispose()
  }
})

test('用户文件优先于内置默认：保存后不再回落到默认', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-agents-'))
  await writeFile(join(home, 'agents.json'), JSON.stringify({
    version: 1,
    agents: [{ id: 'mine' }],
  }), 'utf8')
  const { kernel } = await makeKernel(home)

  try {
    assert.deepEqual(serviceOf(kernel).list().map((agent) => agent.id), ['mine'])
  } finally {
    await kernel.dispose()
  }
})

test('损坏的 agents.json 不阻断启动，回落到内置默认', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-agents-'))
  await writeFile(join(home, 'agents.json'), '{ not json', 'utf8')
  const { kernel } = await makeKernel(home)

  try {
    const ids = serviceOf(kernel).list().map((agent) => agent.id)
    assert.ok(ids.includes('enterprise-search'), '坏文件应回落到内置默认而不是空列表')
  } finally {
    await kernel.dispose()
  }
})
