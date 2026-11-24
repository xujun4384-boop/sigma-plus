import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type Agent,
  type LlmMessage,
  type SkillRegistry,
  type SkillSummary,
  type StepContext,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@sigma-plus/core'
import { createCatalogHook } from '../src/index.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function makeKernel(): Promise<Kernel> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-tool-skill-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(process.cwd(), 'plugins', 'provider-mock'),
        config: { turns: [{ text: '完成' }] },
      },
      {
        id: 'skill-filesystem',
        path: join(process.cwd(), 'plugins', 'skill-filesystem'),
        // 测试只关心项目内技能，不读取开发机上的全局技能目录。
        config: { userDirs: [] },
      },
      { id: 'tool-skill', path: join(process.cwd(), 'plugins', 'tool-skill') },
      {
        id: 'agent-loop',
        path: join(process.cwd(), 'packages', 'agent-loop'),
        config: { maxIterations: 2 },
      },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({
    projectRoot: process.cwd(),
    profilePath,
    homeDir: home,
    logger: silent,
  })
  await kernel.load()
  return kernel
}

async function makeProjectWithSkill(): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), 'sigma-project-'))
  const baseDir = join(cwd, '.sigma-plus', 'skills', 'pdf')
  await mkdir(baseDir, { recursive: true })
  await writeFile(
    join(baseDir, 'SKILL.md'),
    '---\ndescription: 处理 PDF 文件\nwhenToUse: 用户提到 PDF\n---\n# 用法\n先读文件再改',
    'utf8',
  )
  return cwd
}

function execFor(cwd: string): ToolExecutionContext {
  return {
    sessionId: 'test-session',
    cwd,
    signal: new AbortController().signal,
    logger: silent,
    progress: () => undefined,
    emit: () => Promise.reject(new Error('测试不应写会话事件')),
  }
}

function textOf(message: LlmMessage | undefined): string {
  if (!message) return ''
  if (message.role === 'system' || message.role === 'user') return message.content
  return ''
}

test('会话首轮注入技能目录，system 里带上技能分段', async () => {
  const projectDir = await makeProjectWithSkill()
  const kernel = await makeKernel()

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '帮我看看', cwd: projectDir })

    assert.equal(result.messages[0]?.role, 'system')
    assert.match(textOf(result.messages[0]), /技能说明是权威来源/u)

    // 目录消息紧跟在用户输入之后，并由 loop 落盘。
    const catalog = result.messages[2]
    assert.equal(catalog?.role, 'user')
    assert.equal(catalog?.source?.kind, 'skill-catalog')
    assert.match(textOf(catalog), /技能目录/u)
    assert.match(textOf(catalog), /available_skills/u)
    assert.match(textOf(catalog), /pdf: 处理 PDF 文件/u)
  } finally {
    await kernel.dispose()
  }
})

test('skill 工具加载完整说明，未知技能给出可用列表', async () => {
  const projectDir = await makeProjectWithSkill()
  const kernel = await makeKernel()

  try {
    const tool = kernel.tools.get('skill')
    assert.ok(tool)
    const execute = (tool as unknown as ToolDefinition<Record<string, unknown>>).execute
    const exec = execFor(projectDir)

    const loaded = await execute({ name: 'pdf' }, exec)
    assert.equal(loaded.ok, true)
    assert.match(loaded.content, /# 用法/u)
    assert.doesNotMatch(loaded.content, /description:/u)

    const missing = await execute({ name: 'nope' }, exec)
    assert.equal(missing.ok, false)
    assert.match(missing.content, /未知技能/u)
    assert.match(missing.content, /pdf/u)
  } finally {
    await kernel.dispose()
  }
})

test('没有技能时不注入目录消息', async () => {
  const emptyProject = await mkdtemp(join(tmpdir(), 'sigma-empty-project-'))
  const kernel = await makeKernel()

  try {
    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '你好', cwd: emptyProject })

    const visible = result.messages.filter((message) => message.source?.kind === undefined)
    assert.equal(visible[1]?.role, 'user')
    assert.doesNotMatch(textOf(visible[1]), /技能目录/u)
    assert.equal(visible[2]?.role, 'assistant')
  } finally {
    await kernel.dispose()
  }
})

function fakeSkills(items: SkillSummary[]): SkillRegistry {
  return {
    list: async () => items,
    load: async () => undefined,
  }
}

function step(overrides: Partial<StepContext> = {}): StepContext {
  return {
    sessionId: 's1',
    cwd: process.cwd(),
    turn: 0,
    messages: [],
    logger: silent,
    ...overrides,
  }
}

test('技能目录变化后才重新注入，未变化时不重复占上下文', async () => {
  const items: SkillSummary[] = []
  const hook = createCatalogHook(fakeSkills(items), 200)

  // 首次就是空目录：不打扰模型。
  assert.equal(await hook.beforeStep(step()), undefined)

  items.push({ name: 'pdf', description: '处理 PDF 文件' })
  const first = await hook.beforeStep(step({ turn: 1 }))
  assert.match(textOf(first?.[0]), /技能目录/u)
  assert.match(textOf(first?.[0]), /pdf/u)

  // 目录没变：不再注入。
  assert.equal(await hook.beforeStep(step({ turn: 2 })), undefined)

  items.push({ name: 'sheet', description: '处理表格' })
  const updated = await hook.beforeStep(step({ turn: 3 }))
  assert.match(textOf(updated?.[0]), /已更新/u)
  assert.match(textOf(updated?.[0]), /sheet/u)
})

test('不可由模型调用的技能不进目录，目录清空时告知失效', async () => {
  const items: SkillSummary[] = [{ name: 'hidden', description: '只给用户用', modelInvocable: false }]
  const hook = createCatalogHook(fakeSkills(items), 200)

  assert.equal(await hook.beforeStep(step()), undefined)

  items.push({ name: 'open', description: '正常技能' })
  const shown = await hook.beforeStep(step({ turn: 1 }))
  assert.match(textOf(shown?.[0]), /open/u)
  assert.doesNotMatch(textOf(shown?.[0]), /hidden/u)

  items.length = 0
  const gone = await hook.beforeStep(step({ turn: 2 }))
  assert.match(textOf(gone?.[0]), /没有可用技能/u)
})
