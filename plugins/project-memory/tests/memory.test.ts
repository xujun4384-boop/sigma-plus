import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  memoryPaths,
  recordTask,
  renderMemoryHint,
  scanIfMissing,
  scanProject,
  summarizeMemory,
  updateEntry,
} from '../src/memory.ts'

function makeCwd(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'sigma-memory-'))
}

test('扫描项目目录生成概览，并跳过依赖与隐藏目录', async () => {
  const cwd = await makeCwd()
  await mkdir(join(cwd, 'src'), { recursive: true })
  await writeFile(join(cwd, 'README.md'), 'x', 'utf8')
  await writeFile(join(cwd, 'src', 'index.ts'), 'x', 'utf8')
  await mkdir(join(cwd, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(cwd, 'node_modules', 'pkg', 'index.js'), 'x', 'utf8')
  await mkdir(join(cwd, '.git'), { recursive: true })

  const result = await scanProject(cwd)
  const overview = await readFile(result.overviewPath, 'utf8')

  assert.equal(result.count, 3)
  assert.match(overview, /# 项目概览/u)
  assert.match(overview, /📁 src\//u)
  assert.match(overview, /📄 README\.md/u)
  assert.match(overview, /📄 index\.ts/u)
  assert.doesNotMatch(overview, /node_modules/u)
  assert.doesNotMatch(overview, /\.git/u)
})

test('任务记录按日期分组，同一天追加在同一分组', async () => {
  const cwd = await makeCwd()
  await recordTask(cwd, '实现打开文件夹', 'src/main.ts', new Date(2026, 10, 19, 9, 5))
  await recordTask(cwd, '补充项目记忆', '', new Date(2026, 10, 19, 10, 30))

  const history = await readFile(memoryPaths(cwd).history, 'utf8')

  assert.match(history, /## 2026-11-19/u)
  assert.match(history, /- \[09:05\] 实现打开文件夹 \(涉及: src\/main\.ts\)/u)
  assert.match(history, /- \[10:30\] 补充项目记忆/u)
  const first = history.indexOf('## 2026-11-19')
  assert.equal(history.indexOf('## ', first + 3), -1)
})

test('概览条目可以补充用途标注', async () => {
  const cwd = await makeCwd()
  await mkdir(join(cwd, 'src'), { recursive: true })
  await writeFile(join(cwd, 'README.md'), 'x', 'utf8')
  await scanProject(cwd)

  await updateEntry(cwd, 'src', '源码目录')
  await updateEntry(cwd, 'README.md', '项目说明')
  const overview = await readFile(memoryPaths(cwd).overview, 'utf8')

  assert.match(overview, /📁 src\/ → 源码目录/u)
  assert.match(overview, /📄 README\.md → 项目说明/u)
  await assert.rejects(() => updateEntry(cwd, 'nope', 'x'), /未找到条目/u)
})

test('记忆提示只在有记忆时生成，并统计任务条数', async () => {
  const cwd = await makeCwd()
  assert.equal(renderMemoryHint(await summarizeMemory(cwd)), undefined)

  await scanProject(cwd)
  await recordTask(cwd, '做了一次改动', '', new Date())
  const summary = await summarizeMemory(cwd)
  const hint = renderMemoryHint(summary)

  assert.equal(summary.taskCount, 1)
  assert.match(hint ?? '', /1 条历史任务记录/u)
  assert.match(hint ?? '', /项目结构概览/u)
  assert.match(hint ?? '', /memory_read/u)
})

test('scanIfMissing 只在没有概览时扫描', async () => {
  const cwd = await makeCwd()
  await writeFile(join(cwd, 'a.md'), 'x', 'utf8')

  assert.equal(await scanIfMissing(cwd), true)
  assert.equal(await scanIfMissing(cwd), false)
})
