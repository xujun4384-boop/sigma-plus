import assert from 'node:assert/strict'
import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { linkPackages } from '../src/link.ts'

async function makePackage(
  nodeModules: string,
  name: string,
  manifest: Record<string, unknown>,
  binFile?: string,
): Promise<void> {
  const dir = join(nodeModules, name)
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...manifest }), 'utf8')
  if (binFile !== undefined) {
    await mkdir(join(dir, 'bin'), { recursive: true })
    await writeFile(join(dir, 'bin', binFile), 'console.log("cli")\n', 'utf8')
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return true
  } catch {
    return false
  }
}

test('把共享包以目录联接接入工作区，并生成 .bin 入口', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'sigma-runtime-deps-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const shared = join(base, 'shared', 'node_modules')
  const workspace = join(base, 'workspace')
  await mkdir(workspace, { recursive: true })
  await makePackage(shared, 'remotion', { bin: { remotion: 'bin/cli.js' } }, 'cli.js')
  await makePackage(shared, '@remotion/cli', { bin: { 'remotion-cli': 'bin/cli.js' } }, 'cli.js')

  const outcome = await linkPackages(shared, workspace, ['remotion', '@remotion/cli', 'missing'])

  assert.deepEqual(outcome.linked, ['remotion', '@remotion/cli'])
  assert.deepEqual(outcome.missing, ['missing'])
  assert.deepEqual(outcome.skipped, [])
  assert.ok(outcome.bins.includes('remotion'))
  assert.ok(outcome.bins.includes('remotion-cli'))

  const info = await lstat(join(workspace, 'node_modules', 'remotion'))
  assert.equal(info.isSymbolicLink(), true)

  const shimName = process.platform === 'win32' ? 'remotion.cmd' : 'remotion'
  const shim = await readFile(join(workspace, 'node_modules', '.bin', shimName), 'utf8')
  assert.match(shim, /bin[\\/]cli\.js/)
})

test('工作区已有同名包时保持原样，重复链接不重复记录', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'sigma-runtime-deps-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const shared = join(base, 'shared', 'node_modules')
  const workspace = join(base, 'workspace')
  await makePackage(shared, 'react', {})
  await makePackage(join(workspace, 'node_modules'), 'react', { version: '19.0.0' })

  const first = await linkPackages(shared, workspace, ['react'])
  assert.deepEqual(first.skipped, ['react'])
  assert.deepEqual(first.linked, [])

  const other = join(base, 'other')
  await mkdir(other, { recursive: true })
  await linkPackages(shared, other, ['react'])
  const second = await linkPackages(shared, other, ['react'])
  assert.deepEqual(second.linked, [])
  assert.deepEqual(second.skipped, [])
  assert.equal(await exists(join(other, 'node_modules', 'react')), true)
})
