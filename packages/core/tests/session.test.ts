import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createLogger } from '../src/logger.ts'
import { SessionStore } from '../src/session.ts'
import { replayMessages } from '../src/session-types.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

test('会话日志追加、落盘、回放', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-session-'))
  const store = new SessionStore({ dir, logger: silent })
  const session = await store.create({ cwd: dir, model: 'mock' })

  await session.append('message', { message: { role: 'user', content: 'hi' } })
  await session.append('message', {
    message: { role: 'assistant', content: 'hello' },
  })

  const events = await store.read(session.id)
  assert.equal(events[0]?.type, 'session/meta')
  assert.deepEqual(replayMessages(events), [
    { role: 'user', content: 'hi' },
    { role: 'assistant', content: 'hello' },
  ])

  const reopened = await store.open(session.id)
  await reopened.append('message', { message: { role: 'user', content: 'again' } })
  const after = await store.read(session.id)
  assert.equal(after.at(-1)?.seq, 4)
})

test('并发 append 仍然保持递增且唯一的 seq', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-session-'))
  const store = new SessionStore({ dir, logger: silent })
  const session = await store.create({ cwd: dir })

  await Promise.all(
    Array.from({ length: 20 }, (_, index) => session.append('probe', { index })),
  )

  const events = (await store.read(session.id)).filter((event) => event.type === 'probe')
  const seqs = events.map((event) => event.seq)
  assert.equal(seqs.length, 20)
  assert.equal(new Set(seqs).size, 20)
  assert.deepEqual(seqs, [...seqs].sort((a, b) => a - b))
})
