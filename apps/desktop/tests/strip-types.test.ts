import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'

const run = promisify(execFile)
const projectRoot = process.cwd()

/**
 * 桌面主进程用 Electron 内置 Node 的 strip-only 模式加载插件源码。
 * 那条路径不做类型转译，`constructor(private x)` 这类参数属性会让插件导入失败，
 * 进而把整个内核加载拖垮。这里用同样的方式预检所有内置插件入口。
 */
test('内置插件入口都能被 strip-only 模式加载', async () => {
  const pluginRoot = join(projectRoot, 'plugins')
  const directories = (await readdir(pluginRoot, { withFileTypes: true }))
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
  const entries: string[] = []
  for (const name of directories) {
    const dir = join(pluginRoot, name)
    let manifest: { kind?: string; runtime?: string; inject?: string[]; entry?: string; dependencies?: string[] }
    try {
      manifest = JSON.parse(await readFile(join(dir, 'plugin.json'), 'utf8')) as typeof manifest
    } catch {
      continue
    }
    const runtime = manifest.runtime ?? 'node'
    if (runtime !== 'node' || manifest.kind === 'ui') continue
    entries.push(join(dir, manifest.entry ?? './src/index.ts'))
  }
  assert.ok(entries.length > 20, '应找到大部分内置插件')

  const probe = join(projectRoot, 'apps', 'desktop', 'tests', 'fixtures', 'strip-types-probe.mjs')
  try {
    await run(process.execPath, ['--experimental-strip-types', '--no-warnings', probe, ...entries], {
      cwd: projectRoot,
      timeout: 120_000,
    })
  } catch (error) {
    const output = (error as { stdout?: string; stderr?: string }).stdout
      ?? (error as { stderr?: string }).stderr
      ?? String(error)
    assert.fail(`有插件无法被 strip-only 加载：\n${output}`)
  }
})
