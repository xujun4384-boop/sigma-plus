import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLogger, type ToolExecutionContext } from '@sigma-plus/core'
import { FS_DEFAULTS, createFsTools } from '../src/tools.ts'
import { FsSnapshotStore } from '../src/snapshots.ts'
import { DEFAULT_IGNORED } from '../src/paths.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

function context(cwd: string, sessionId = 'local-session'): ToolExecutionContext {
  const events: Array<{ type: string; data: unknown }> = []
  return {
    sessionId,
    cwd,
    signal: new AbortController().signal,
    logger,
    progress: () => undefined,
    emit: async (type, data) => {
      return { seq: events.length + 1, ts: '', sessionId, type, data }
    },
  }
}

test('无 Git 仓库时保留首次修改前快照，连续编辑仍对比初始版本', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-local-diff-'))
  const events: Array<{ type: string; data: unknown }> = []
  const store = new FsSnapshotStore(
    { read: async () => events },
    { projectRoot: dir, homeDir: join(dir, '.sigma-plus') },
  )
  const tools = createFsTools({
    maxReadBytes: FS_DEFAULTS.maxReadBytes,
    maxImageBytes: FS_DEFAULTS.maxImageBytes,
    maxReadLines: FS_DEFAULTS.maxReadLines,
    maxSearchResults: FS_DEFAULTS.maxSearchResults,
    allowedRoots: [],
    ignored: new Set(DEFAULT_IGNORED),
  }, store)
  const edit = tools.find((tool) => tool.name === 'edit')
  assert.ok(edit)
  const full = join(dir, 'demo.ts')
  await writeFile(full, 'const a = 1\nconst b = 2\n', 'utf8')

  const exec = context(dir)
  const originalEmit = exec.emit
  exec.emit = async (type, data) => {
    events.push({ type, data })
    return originalEmit(type, data)
  }
  const first = await edit.execute({ file_path: 'demo.ts', old_string: 'const a = 1', new_string: 'const a = 3' }, exec)
  assert.equal(first.ok, true)
  await writeFile(full, 'const a = 4\nconst b = 2\n', 'utf8')
  await store.capture({ sessionId: exec.sessionId, path: full, before: await readFile(full, 'utf8') })

  const snapshot = await store.load(exec.sessionId, full)
  assert.equal(snapshot?.content, 'const a = 1\nconst b = 2\n')
  assert.equal(events.filter((event) => event.type === 'fs/snapshot').length, 1)
  const recovered = new FsSnapshotStore(
    { read: async () => events },
    { projectRoot: dir, homeDir: join(dir, '.sigma-plus') },
  )
  assert.equal((await recovered.load(exec.sessionId, full))?.content, snapshot?.content)
})
