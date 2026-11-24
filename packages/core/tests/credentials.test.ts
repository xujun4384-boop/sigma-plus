import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CredentialStore } from '../src/credentials.ts'

test('凭据优先级：托管存储 > 环境变量 > .env，且不写回 process.env', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-cred-'))
  const file = join(dir, 'credentials.json')
  const dotenvFile = join(dir, '.env')
  await writeFile(dotenvFile, 'MAIL_AUTH=from-dotenv\n', 'utf8')

  const env: NodeJS.ProcessEnv = { MAIL_AUTH: 'from-env' }
  const store = new CredentialStore({ file, env, dotenvFile })
  await store.load()

  assert.equal(store.get({ key: 'mail.auth', env: 'MAIL_AUTH' }), 'from-env')

  await store.set('mail.auth', 'managed')
  assert.equal(store.get({ key: 'mail.auth', env: 'MAIL_AUTH' }), 'managed')
  assert.equal(store.get({ env: 'MAIL_AUTH' }), 'from-env')
  assert.equal(store.get({ env: 'MISSING' }), undefined)

  // 托管文件持久化后重新加载仍然生效。
  const reloaded = new CredentialStore({ file, env, dotenvFile })
  await reloaded.load()
  assert.equal(reloaded.get('mail.auth'), 'managed')

  // 凭据解析不能污染进程环境。
  assert.equal(env.MAIL_AUTH, 'from-env')
})

test('只有 .env 时回退到 .env 文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-cred-'))
  const file = join(dir, 'credentials.json')
  const dotenvFile = join(dir, '.env')
  await writeFile(dotenvFile, '# comment\nexport API_TOKEN="abc"\n', 'utf8')

  const store = new CredentialStore({ file, env: {}, dotenvFile })
  await store.load()
  assert.equal(store.get({ env: 'API_TOKEN' }), 'abc')
})
