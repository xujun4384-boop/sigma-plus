import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { UserProfileStore } from '../src/user-profile.ts'

test('用户 profile 保存启停与配置，并保留已有字段', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-user-profile-'))
  const file = join(dir, 'profile.json')
  await writeFile(file, JSON.stringify({
    plugins: [{ id: 'tool-todo', path: 'plugins/tool-todo' }],
  }), 'utf8')

  const store = new UserProfileStore(file)
  await store.load()
  await store.setEnabled('tool-todo', false)
  await store.setConfig('agent-loop', { maxIterations: 3 })

  const reloaded = new UserProfileStore(file)
  await reloaded.load()
  assert.equal(reloaded.get('tool-todo')?.path, 'plugins/tool-todo')
  assert.equal(reloaded.get('tool-todo')?.enabled, false)
  assert.deepEqual(reloaded.get('agent-loop')?.config, { maxIterations: 3 })
})
