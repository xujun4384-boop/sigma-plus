import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type GuardDecision } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function makeKernel(guardConfig: Record<string, unknown>): Promise<{ kernel: Kernel; root: string }> {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-guard-'))
  const root = await mkdtemp(join(tmpdir(), 'sigma-guard-workspace-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'workspace', path: join(projectRoot, 'plugins', 'workspace') },
      { id: 'tool-shell', path: join(projectRoot, 'plugins', 'tool-shell') },
      {
        id: 'shell-guard',
        path: join(projectRoot, 'plugins', 'shell-guard'),
        config: guardConfig,
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  const workspace = kernel.ctx.require<{ setRoot(root: string): void }>('workspace')
  workspace.setRoot(root)
  return { kernel, root }
}

async function decide(kernel: Kernel, cwd: string, origin: 'agent' | 'user' = 'agent'): Promise<GuardDecision> {
  return kernel.guards.check({ origin, action: 'shell', facts: { command: 'echo hi', cwd } })
}

test('workspace 预设：工作区内放行，越界要求批准', async () => {
  const { kernel, root } = await makeKernel({ preset: 'workspace' })
  try {
    assert.equal((await decide(kernel, root)).kind, 'allow')
    const outside = await decide(kernel, join(root, '..', 'elsewhere'))
    assert.equal(outside.kind, 'ask')
  } finally {
    await kernel.dispose()
  }
})

test('approval=never 时把本该询问的越界命令直接拒绝', async () => {
  const { kernel, root } = await makeKernel({ preset: 'workspace', approval: 'never' })
  try {
    const outside = await decide(kernel, join(root, '..', 'elsewhere'))
    assert.equal(outside.kind, 'deny')
    assert.match((outside as { reason: string }).reason, /不在允许范围内/u)
  } finally {
    await kernel.dispose()
  }
})

test('guarded 预设要求逐条批准，unrestricted 直接放行', async () => {
  const guarded = await makeKernel({ preset: 'guarded' })
  try {
    assert.equal((await decide(guarded.kernel, guarded.root, 'user')).kind, 'ask')
  } finally {
    await guarded.kernel.dispose()
  }

  const open = await makeKernel({ preset: 'unrestricted', approval: 'inherit' })
  try {
    assert.equal((await decide(open.kernel, '/definitely/outside')).kind, 'allow')
  } finally {
    await open.kernel.dispose()
  }
})

test('额外允许的目录可以在工作区之外执行', async () => {
  const extra = await mkdtemp(join(tmpdir(), 'sigma-guard-extra-'))
  const { kernel } = await makeKernel({ preset: 'workspace', allowedRoots: [extra] })
  try {
    assert.equal((await decide(kernel, extra)).kind, 'allow')
  } finally {
    await kernel.dispose()
  }
})
