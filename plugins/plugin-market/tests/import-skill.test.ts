import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLogger } from '@sigma-plus/core'
import { importSkill } from '../../../scripts/import-skill.ts'
import { loadCatalogs } from '../src/catalog.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function writeSource(root: string, fileName: 'SKILL.md' | 'skill.md'): Promise<string> {
  const source = join(root, 'upstream')
  await mkdir(join(source, 'scripts'), { recursive: true })
  await mkdir(join(source, 'references'), { recursive: true })
  await mkdir(join(source, '__pycache__'), { recursive: true })
  await writeFile(join(source, fileName), `---
name: demo-skill
description: 用于验证上游技能导入
---

# Demo

按说明执行 scripts/hello.py。
`, 'utf8')
  await writeFile(join(source, 'scripts', 'hello.py'), 'print("hello")\n', 'utf8')
  await writeFile(join(source, 'references', 'guide.md'), '# Guide\n', 'utf8')
  await writeFile(join(source, '__pycache__', 'junk.pyc'), 'junk', 'utf8')
  return source
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

test('原样导入上游技能目录并合并市场清单', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-import-skill-'))
  const source = await writeSource(root, 'SKILL.md')
  const catalogPath = join(root, 'market', 'catalog.json')
  const skillsDir = join(root, 'market', 'skills')
  await mkdir(join(root, 'market'), { recursive: true })
  await writeFile(catalogPath, JSON.stringify({ version: 1, plugins: [] }), 'utf8')

  const result = await importSkill({ source, catalogPath, skillsDir, version: '1.2.3' })
  assert.equal(result.id, 'demo-skill')
  assert.equal(result.name, 'demo-skill')
  assert.equal(result.version, '1.2.3')
  assert.equal(result.dir, join(skillsDir, 'demo-skill'))

  assert.equal(await exists(join(result.dir, 'SKILL.md')), true)
  assert.equal(await exists(join(result.dir, 'scripts', 'hello.py')), true)
  assert.equal(await exists(join(result.dir, 'references', 'guide.md')), true)
  assert.equal(await exists(join(result.dir, '__pycache__')), false, '缓存目录不应被导入')

  const catalog = JSON.parse(await readFile(catalogPath, 'utf8')) as {
    plugins: Array<{ id: string; kind?: string; description?: string; components: unknown[] }>
  }
  const entry = catalog.plugins.find((item) => item.id === 'demo-skill')
  assert.ok(entry)
  assert.equal(entry.kind, 'skill')
  assert.equal(entry.description, '用于验证上游技能导入')
  assert.deepEqual(entry.components, [{
    type: 'skill',
    id: 'demo-skill',
    source: { dir: 'skills/demo-skill' },
  }])

  const loaded = await loadCatalogs([catalogPath], 5000, silent)
  const installed = loaded.find((item) => item.id === 'demo-skill')
  assert.ok(installed)
  assert.equal(installed.components[0]?.type, 'skill')
  if (installed.components[0]?.type === 'skill') {
    assert.equal(installed.components[0].source.dir, join(skillsDir, 'demo-skill'))
  }

  await assert.rejects(
    () => importSkill({ source, catalogPath, skillsDir }),
    /技能已存在/u,
  )
  await importSkill({ source, catalogPath, skillsDir, force: true })
})

test('小写 skill.md 会规范成 SKILL.md', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-import-lower-'))
  const source = await writeSource(root, 'skill.md')
  const catalogPath = join(root, 'market', 'catalog.json')
  const skillsDir = join(root, 'market', 'skills')

  const result = await importSkill({ source, catalogPath, skillsDir, id: 'lower-skill' })
  const entries = await readdir(result.dir)
  assert.ok(entries.includes('SKILL.md'))
  assert.equal(entries.includes('skill.md'), false)
})

test('非法 id 在复制前被拒绝', async () => {
  const root = await mkdtemp(join(tmpdir(), 'sigma-import-id-'))
  const source = await writeSource(root, 'SKILL.md')
  await assert.rejects(
    () => importSkill({
      source,
      id: 'Bad Id',
      catalogPath: join(root, 'market', 'catalog.json'),
      skillsDir: join(root, 'market', 'skills'),
    }),
    /id 不合法/u,
  )
})
