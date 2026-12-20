import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger } from '@sigma-plus/core'
import type { LlmSelection, LlmSelectionService } from '../src/index.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })
const projectRoot = process.cwd()

async function makeKernel(home: string): Promise<Kernel> {
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'llm-selection', path: join(projectRoot, 'plugins', 'llm-selection') },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger })
  await kernel.load()
  return kernel
}

test('全局模型选择：从旧 ui-state.json 迁移并持久化', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-llm-selection-'))
  await writeFile(join(home, 'ui-state.json'), JSON.stringify({
    llmSelection: { provider: 'mock', model: 'mock-1', reasoning: 'high' },
    reasoningByModel: { 'mock/mock-1': 'high' },
  }), 'utf8')

  const kernel = await makeKernel(home)
  try {
    const service = kernel.ctx.require<LlmSelectionService>('llm-selection')
    assert.deepEqual(service.get(), { provider: 'mock', model: 'mock-1', reasoning: 'high' })
    assert.deepEqual(service.reasoningEfforts(), { 'mock/mock-1': 'high' })
    const migrated = JSON.parse(await readFile(join(home, 'llm-selection.json'), 'utf8')) as {
      selection: LlmSelection | null
    }
    assert.deepEqual(migrated.selection, { provider: 'mock', model: 'mock-1', reasoning: 'high' })
  } finally {
    await kernel.dispose()
  }
})

test('全局模型选择：修改后广播事件、记忆思考档位并可重载恢复', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-llm-selection-'))
  const kernel = await makeKernel(home)
  const events: Array<LlmSelection | null> = []
  const off = kernel.events.on<LlmSelection | null>('llm-selection/changed', (payload) => {
    events.push(payload)
  })
  try {
    const service = kernel.ctx.require<LlmSelectionService>('llm-selection')
    await service.set({ provider: 'mock', model: 'mock-2', reasoning: 'low' })
    assert.deepEqual(service.get(), { provider: 'mock', model: 'mock-2', reasoning: 'low' })
    assert.deepEqual(events.at(-1), { provider: 'mock', model: 'mock-2', reasoning: 'low' })
    assert.equal(service.reasoningEfforts()['mock/mock-2'], 'low')

    await service.setReasoningEffort('mock', 'mock-2', 'high')
    assert.deepEqual(service.get(), { provider: 'mock', model: 'mock-2', reasoning: 'high' })
    assert.equal(service.reasoningEfforts()['mock/mock-2'], 'high')

    await assert.rejects(() => service.set({ provider: '', model: 'mock-2' }))
    await assert.rejects(() => service.set({ provider: 'mock', model: '' }))
  } finally {
    off.dispose()
    await kernel.dispose()
  }

  const reopened = await makeKernel(home)
  try {
    const service = reopened.ctx.require<LlmSelectionService>('llm-selection')
    assert.deepEqual(service.get(), { provider: 'mock', model: 'mock-2', reasoning: 'high' })
    assert.equal(service.reasoningEfforts()['mock/mock-2'], 'high')
  } finally {
    await reopened.dispose()
  }
})
