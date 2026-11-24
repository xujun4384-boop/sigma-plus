import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Context, Kernel, createLogger, type SkillRegistry } from '@sigma-plus/core'
import SkillFilesystem from '../src/index.ts'
import { parseSkillFile } from '../src/frontmatter.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

function makeCwd(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'sigma-skill-'))
}

function makeRegistry(
  config: { defaultDirs?: string[]; dirs?: string[]; userDirs?: string[] } = {},
): SkillFilesystem {
  // 测试默认不扫真实用户目录，避免依赖开发机上的技能。
  return new SkillFilesystem(new Context({ scope: 'test' }), { userDirs: [], ...config })
}

test('解析 frontmatter 并剥离正文', () => {
  const parsed = parseSkillFile(
    '---\nname: pdf\ndescription: "处理 PDF"\nwhenToUse: 用户提到 PDF 时\n---\n# 标题\n正文',
  )

  assert.equal(parsed.data.name, 'pdf')
  assert.equal(parsed.data.description, '处理 PDF')
  assert.equal(parsed.body, '# 标题\n正文')
})

test('没有 frontmatter 时整篇都是正文', () => {
  const parsed = parseSkillFile('# 直接写正文')

  assert.deepEqual(parsed.data, {})
  assert.equal(parsed.body, '# 直接写正文')
})

test('frontmatter 支持 | / > 块状描述', () => {
  const literal = parseSkillFile('---\nname: x\ndescription: |\n  第一行\n  第二行\n---\n正文')
  assert.equal(literal.data.description, '第一行\n第二行')
  assert.equal(literal.body, '正文')

  const folded = parseSkillFile('---\ndescription: >\n  第一行\n  第二行\n---\n正文')
  assert.equal(folded.data.description, '第一行 第二行')
})

test('跟随符号链接 / junction 发现外部技能', async () => {
  const cwd = await makeCwd()
  const external = await makeCwd()
  await writeFile(join(external, 'SKILL.md'), '---\nname: linked\ndescription: 外部技能\n---\n正文', 'utf8')
  const skillsDir = join(cwd, '.sigma-plus', 'skills')
  await mkdir(skillsDir, { recursive: true })
  await symlink(external, join(skillsDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir')

  const list = await makeRegistry({ defaultDirs: ['.sigma-plus/skills'] }).list(cwd)

  assert.deepEqual(list.map((skill) => skill.name), ['linked'])
  assert.equal(list[0]?.description, '外部技能')
})

test('发现目录型与平铺型技能，名称与描述可以回退', async () => {
  const cwd = await makeCwd()
  await mkdir(join(cwd, '.sigma-plus', 'skills', 'pdf'), { recursive: true })
  await writeFile(
    join(cwd, '.sigma-plus', 'skills', 'pdf', 'SKILL.md'),
    '---\nname: pdf\ndescription: 处理 PDF 文件\nwhenToUse: 用户提到 PDF\n---\n正文一',
    'utf8',
  )
  await writeFile(
    join(cwd, '.sigma-plus', 'skills', 'quick.md'),
    '# 快速笔记\n内容',
    'utf8',
  )

  const list = await makeRegistry().list(cwd)

  assert.deepEqual(list.map((skill) => skill.name), ['pdf', 'quick'])
  assert.equal(list[0]?.description, '处理 PDF 文件')
  assert.equal(list[0]?.whenToUse, '用户提到 PDF')
  // 平铺文件没有 frontmatter：名字取文件名，描述回退到正文首行。
  assert.equal(list[1]?.description, '快速笔记')
})

test('load 返回剥离 frontmatter 的正文，未知名字返回 undefined', async () => {
  const cwd = await makeCwd()
  const baseDir = join(cwd, '.sigma-plus', 'skills', 'pdf')
  await mkdir(baseDir, { recursive: true })
  await writeFile(join(baseDir, 'SKILL.md'), '---\ndescription: 处理 PDF\n---\n# 用法\n先读文件', 'utf8')

  const registry = makeRegistry()
  const skill = await registry.load(cwd, 'pdf')

  assert.equal(skill?.body, '# 用法\n先读文件')
  assert.equal(skill?.baseDir, baseDir)
  assert.equal(await registry.load(cwd, 'nope'), undefined)
})

test('默认目录可以关闭，同名技能按根目录顺序先到先得', async () => {
  const cwd = await makeCwd()
  const extra = await makeCwd()
  await mkdir(join(cwd, '.sigma-plus', 'skills'), { recursive: true })
  await writeFile(join(cwd, '.sigma-plus', 'skills', 'shared.md'), '---\ndescription: 默认目录版本\n---\nA', 'utf8')
  await writeFile(join(extra, 'shared.md'), '---\ndescription: 额外目录版本\n---\nB', 'utf8')

  const both = await makeRegistry({ dirs: [extra] }).list(cwd)
  const onlyExtra = await makeRegistry({ defaultDirs: [], dirs: [extra] }).list(cwd)

  assert.equal(both[0]?.description, '默认目录版本')
  assert.equal(onlyExtra[0]?.description, '额外目录版本')
})

test('disable-model-invocation 标记为不可由模型调用', async () => {
  const cwd = await makeCwd()
  await mkdir(join(cwd, '.sigma-plus', 'skills'), { recursive: true })
  await writeFile(
    join(cwd, '.sigma-plus', 'skills', 'hidden.md'),
    '---\ndescription: 只给用户用\ndisable-model-invocation: true\n---\n正文',
    'utf8',
  )
  await writeFile(join(cwd, '.sigma-plus', 'skills', 'open.md'), '---\ndescription: 正常技能\n---\n正文', 'utf8')

  const list = await makeRegistry().list(cwd)
  const hidden = list.find((skill) => skill.name === 'hidden')
  const open = list.find((skill) => skill.name === 'open')

  assert.equal(hidden?.modelInvocable, false)
  assert.equal(open?.modelInvocable, undefined)
})

test('默认扫描 .agents/skills（dsh / 市场技能的安装位置）', async () => {
  const cwd = await makeCwd()
  const baseDir = join(cwd, '.agents', 'skills', 'market')
  await mkdir(baseDir, { recursive: true })
  await writeFile(join(baseDir, 'SKILL.md'), '---\ndescription: 来自市场\n---\n正文', 'utf8')

  const list = await makeRegistry().list(cwd)

  assert.deepEqual(list.map((skill) => skill.name), ['market'])
  assert.equal(list[0]?.path, join(baseDir, 'SKILL.md'))
})

test('目录不存在时返回空列表而不是报错', async () => {
  const cwd = await makeCwd()

  assert.deepEqual(await makeRegistry().list(cwd), [])
})

test('技能从最近的 .git 祖先目录扫描，而不是当前子目录', async () => {
  const root = await makeCwd()
  const nested = join(root, 'packages', 'app')
  await mkdir(join(root, '.git'), { recursive: true })
  await mkdir(join(root, '.agents', 'skills', 'repo-skill'), { recursive: true })
  await writeFile(
    join(root, '.agents', 'skills', 'repo-skill', 'SKILL.md'),
    '---\nname: repo-skill\ndescription: 仓库级技能\n---\n正文',
    'utf8',
  )
  await mkdir(nested, { recursive: true })

  const list = await makeRegistry().list(nested)

  assert.deepEqual(list.map((skill) => skill.name), ['repo-skill'])
})

test('用户目录参与扫描，同名时项目技能优先', async () => {
  const cwd = await makeCwd()
  const user = await makeCwd()
  await mkdir(join(cwd, '.sigma-plus', 'skills'), { recursive: true })
  await writeFile(
    join(cwd, '.sigma-plus', 'skills', 'shared.md'),
    '---\ndescription: 项目版本\n---\nA',
    'utf8',
  )
  await writeFile(join(user, 'shared.md'), '---\ndescription: 用户版本\n---\nB', 'utf8')
  await writeFile(join(user, 'only-user.md'), '---\ndescription: 只有用户目录\n---\nC', 'utf8')

  const list = await makeRegistry({ userDirs: [user] }).list(cwd)

  assert.equal(list.find((skill) => skill.name === 'shared')?.description, '项目版本')
  assert.ok(list.some((skill) => skill.name === 'only-user'))
})

test('停用的技能从目录与 load 中消失，并可通过 RPC 持久化', async () => {
  const cwd = await makeCwd()
  const skillsDir = join(cwd, 'skills')
  await mkdir(join(skillsDir, 'alpha'), { recursive: true })
  await writeFile(join(skillsDir, 'alpha', 'SKILL.md'), '---\ndescription: 甲\n---\nA', 'utf8')
  await writeFile(join(skillsDir, 'beta.md'), '---\ndescription: 乙\n---\nB', 'utf8')

  const home = await makeCwd()
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{
      id: 'skill-filesystem',
      path: join(process.cwd(), 'plugins', 'skill-filesystem'),
      config: { defaultDirs: [], dirs: [skillsDir], userDirs: [] },
    }],
  }), 'utf8')

  const persisted: Array<Record<string, unknown>> = []
  const kernel = await Kernel.create({
    projectRoot: process.cwd(),
    profilePath,
    homeDir: home,
    logger: silent,
    configWriter: async (pluginId, config) => {
      if (pluginId === 'skill-filesystem') persisted.push(config)
    },
  })
  await kernel.load()
  try {
    const before = await kernel.rpc.invoke('skill-filesystem', 'list', { cwd }) as Array<{
      name: string
      enabled: boolean
      managed: boolean
    }>
    assert.deepEqual(before.map((skill) => [skill.name, skill.enabled]), [
      ['alpha', true],
      ['beta', true],
    ])
    assert.ok(before.every((skill) => skill.managed === false), '项目目录里的技能不属于市场管理')

    await kernel.rpc.invoke('skill-filesystem', 'set-enabled', { name: 'beta', enabled: false })
    const after = await kernel.rpc.invoke('skill-filesystem', 'list', { cwd }) as Array<{
      name: string
      enabled: boolean
    }>
    assert.equal(after.find((skill) => skill.name === 'beta')?.enabled, false)
    // 设置页仍能看到停用项，否则用户没有入口把它加回来。
    assert.deepEqual(persisted.at(-1)?.disabled, ['beta'])

    const skills = kernel.ctx.get<SkillRegistry>('skills')
    assert.ok(skills)
    assert.deepEqual((await skills.list(cwd)).map((skill) => skill.name), ['alpha'])
    assert.equal(await skills.load(cwd, 'beta'), undefined)

    await kernel.rpc.invoke('skill-filesystem', 'set-enabled', { name: 'beta', enabled: true })
    assert.deepEqual((await skills.list(cwd)).map((skill) => skill.name), ['alpha', 'beta'])
    assert.deepEqual(persisted.at(-1)?.disabled, [])

    await kernel.rpc.invoke('skill-filesystem', 'remove', { name: 'beta', cwd })
    assert.deepEqual((await skills.list(cwd)).map((skill) => skill.name), ['alpha'])
    await assert.rejects(access(join(skillsDir, 'beta.md')), '删除后磁盘文件不应存在')
  } finally {
    await kernel.dispose()
  }
})

test('市场安装目录里的技能不能从设置页直接删除', async () => {
  const cwd = await makeCwd()
  const home = await makeCwd()
  const marketDir = join(home, 'skills')
  await mkdir(join(marketDir, 'mkt'), { recursive: true })
  await writeFile(join(marketDir, 'mkt', 'SKILL.md'), '---\ndescription: 市场技能\n---\nM', 'utf8')

  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{
      id: 'skill-filesystem',
      path: join(process.cwd(), 'plugins', 'skill-filesystem'),
      config: { defaultDirs: [], dirs: [], userDirs: [marketDir] },
    }],
  }), 'utf8')

  const kernel = await Kernel.create({
    projectRoot: process.cwd(),
    profilePath,
    homeDir: home,
    logger: silent,
  })
  await kernel.load()
  try {
    const [entry] = await kernel.rpc.invoke('skill-filesystem', 'list', { cwd }) as Array<{
      name: string
      managed: boolean
    }>
    assert.equal(entry?.name, 'mkt')
    assert.equal(entry?.managed, true)
    await assert.rejects(
      kernel.rpc.invoke('skill-filesystem', 'remove', { name: 'mkt', cwd }),
      /市场/u,
    )
  } finally {
    await kernel.dispose()
  }
})
