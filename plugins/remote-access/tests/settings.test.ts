import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CredentialStore } from '@sigma-plus/core'
import { resolveSetting } from '../src/settings.ts'

const home = await mkdtemp(join(tmpdir(), 'sigma-remote-settings-'))
const credentials = new CredentialStore({
  file: join(home, 'credentials.json'),
  env: { SIGMA_RELAY_HOST_KEY: 'from-env', SIGMA_RELAY_URL: 'wss://env.example.com' },
  dotenvFile: join(home, '.env'),
})
await credentials.set('relay.hostKey', 'from-managed')
await credentials.load()

test.after(async () => {
  await rm(home, { recursive: true, force: true })
})

test('配置里的字面值优先于凭据与环境变量', () => {
  const value = resolveSetting('  literal-key  ', { key: 'relay.hostKey', env: 'SIGMA_RELAY_HOST_KEY' }, credentials)
  assert.equal(value, 'literal-key')
})

test('留空时先查托管凭据，再回落到环境变量', () => {
  const managed = resolveSetting('', { key: 'relay.hostKey', env: 'SIGMA_RELAY_HOST_KEY' }, credentials)
  assert.equal(managed, 'from-managed')

  const envOnly = resolveSetting(undefined, { key: 'missing.key', env: 'SIGMA_RELAY_URL' }, credentials)
  assert.equal(envOnly, 'wss://env.example.com')
})

test('三处都没有时返回空串，交给调用方决定报错还是跳过', () => {
  const missing = resolveSetting('   ', { env: 'MISSING_VAR' }, credentials)
  assert.equal(missing, '')
})

test('没有配置引用名时只认字面值，不会误读同名变量', () => {
  assert.equal(resolveSetting('wss://literal.example.com', {}, credentials), 'wss://literal.example.com')
  assert.equal(resolveSetting('', {}, credentials), '')
})
