import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { ChildProcess } from 'node:child_process'
import { createLogger } from '@sigma-plus/core'
import {
  normalizeOpenAiBaseUrl,
  resolveSkydiveModelRoute,
  toSkydiveConfigPayload,
  type SigmaOpenAiRoute,
} from '../src/model.ts'
import { parseInputDevicesOutput } from '../src/devices.ts'
import { candidateInstallDirs, probeInstall, resolveInstall, SkydiveRuntime } from '../src/runtime.ts'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

const routes: SigmaOpenAiRoute[] = [{
  providerId: 'deepseek',
  baseUrl: 'https://api.deepseek.com',
  apiKeyEnv: 'DEEPSEEK_API_KEY',
  models: [
    { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', inputModalities: ['text', 'image'] },
    { id: 'deepseek-text-only', inputModalities: ['text'] },
  ],
}]

test('模型路由解析：补齐 /v1 基址、读取凭据并拒绝不支持视觉的模型', () => {
  assert.equal(normalizeOpenAiBaseUrl('https://api.deepseek.com'), 'https://api.deepseek.com/v1')
  assert.equal(normalizeOpenAiBaseUrl('https://api.deepseek.com/v1/'), 'https://api.deepseek.com/v1')

  const ok = resolveSkydiveModelRoute(
    routes,
    { provider: 'deepseek', model: 'deepseek-flash', reasoning: 'low' },
    (ref) => (ref.env === 'DEEPSEEK_API_KEY' ? 'sk-test' : undefined),
  )
  assert.equal(ok.ok, true)
  if (!ok.ok) return
  assert.equal(ok.route.url, 'https://api.deepseek.com/v1')
  assert.equal(ok.route.model, 'deepseek-flash')
  assert.equal(ok.route.token, 'sk-test')

  const payload = toSkydiveConfigPayload(ok.route)
  assert.deepEqual(payload, {
    dialect: 'deepseek',
    url: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    token: 'sk-test',
    virtual_cursor: true,
    asr: { mode: 'local' },
  })

  const noProvider = resolveSkydiveModelRoute(routes, { provider: 'missing', model: 'x' }, () => 'k')
  assert.equal(noProvider.ok, false)
  const textOnly = resolveSkydiveModelRoute(routes, { provider: 'deepseek', model: 'deepseek-text-only' }, () => 'k')
  assert.equal(textOnly.ok, false)
  if (!textOnly.ok) assert.match(textOnly.error, /图片/u)
  const noKey = resolveSkydiveModelRoute(routes, { provider: 'deepseek', model: 'deepseek-flash' }, () => undefined)
  assert.equal(noKey.ok, false)
})

test('模型路由解析：仅配置 apiKeyEnv 的路由也能命中托管凭据仓库', () => {
  const minimax: SigmaOpenAiRoute[] = [{
    providerId: 'minimax-openai',
    baseUrl: 'https://api.minimax.cn/v1',
    apiKeyEnv: 'MINIMAX_API_KEY',
    models: [{ id: 'MiniMax-M3.1-Flash', inputModalities: ['text', 'image'] }],
  }]
  const refs: Array<{ key?: string; env?: string }> = []
  // 模拟 CredentialStore：Key 存在托管 values['MINIMAX_API_KEY']，只有 ref.key 能命中；
  // 环境变量与 .env 都没有，所以只传 env 会返回 undefined。
  const credential = (ref: { key?: string; env?: string }) => {
    refs.push(ref)
    return ref.key === 'MINIMAX_API_KEY' ? 'hosted-key' : undefined
  }
  const resolved = resolveSkydiveModelRoute(
    minimax,
    { provider: 'minimax-openai', model: 'MiniMax-M3.1-Flash' },
    credential,
  )
  assert.equal(resolved.ok, true)
  if (!resolved.ok) return
  assert.equal(resolved.route.token, 'hosted-key')
  assert.equal(resolved.route.url, 'https://api.minimax.cn/v1')
  assert.deepEqual(refs, [{ key: 'MINIMAX_API_KEY', env: 'MINIMAX_API_KEY' }])
})

test('安装目录探测：识别虚拟环境、悬浮条脚本与配置文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-skydive-install-'))
  try {
    const empty = probeInstall(dir, 'win32')
    assert.equal(empty.ok, false)
    assert.match(empty.issues.join('；'), /虚拟环境/u)

    await mkdir(join(dir, '.venv', 'Scripts'), { recursive: true })
    await mkdir(join(dir, 'windows'), { recursive: true })
    await writeFile(join(dir, '.venv', 'Scripts', 'python.exe'), '', 'utf8')
    await writeFile(join(dir, 'windows', 'miniskydive_win.py'), '', 'utf8')
    await writeFile(join(dir, 'config.toml'), '', 'utf8')

    const ready = resolveInstall(dir, 'win32', {})
    assert.equal(ready.ok, true)
    assert.equal(ready.installDir, dir)

    const candidates = candidateInstallDirs(undefined, 'win32', { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' })
    assert.ok(candidates.some((item) => item.endsWith(join('Programs', 'MiniSkydive'))))
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

class FakeChild extends EventEmitter {
  pid: number
  killed = false
  exitCode: number | null = null
  constructor(pid: number) {
    super()
    this.pid = pid
  }
  kill(): boolean {
    this.killed = true
    this.exitCode = 0
    this.emit('exit', 0, null)
    return true
  }
}

test('麦克风设备列表解析：只保留带标记行的有效输入设备', () => {
  const output = [
    'some noise',
    'SKYDIVE_DEVICES_JSON:[{"index":1,"name":"虚拟声卡","hostapi":0,"channels":2,"defaultSampleRate":44100,"isDefault":true},{"index":3,"name":"麦克风阵列","hostapi":0,"channels":1,"defaultSampleRate":48000,"isDefault":false},{"index":9,"name":""}]',
  ].join('\n')
  const devices = parseInputDevicesOutput(output)
  assert.equal(devices.length, 2)
  assert.equal(devices[0]?.index, 1)
  assert.equal(devices[0]?.isDefault, true)
  assert.equal(devices[1]?.name, '麦克风阵列')
})

test('运行时：端口被残留实例占用时明确报错而不是挂到旧实例上', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-skydive-busy-'))
  try {
    await mkdir(join(dir, '.venv', 'bin'), { recursive: true })
    await mkdir(join(dir, 'windows'), { recursive: true })
    await writeFile(join(dir, '.venv', 'bin', 'python'), '', 'utf8')
    await writeFile(join(dir, 'windows', 'miniskydive_win.py'), '', 'utf8')
    await writeFile(join(dir, 'config.toml'), '', 'utf8')
    const runtime = new SkydiveRuntime(silent, {
      platform: 'linux',
      spawn: (() => { throw new Error('不应启动进程') }) as unknown as typeof import('node:child_process').spawn,
      fetch: (async () => new Response('{}', { status: 200 })) as typeof fetch,
      sleep: async () => undefined,
      probePort: async () => true,
    })
    await assert.rejects(
      () => runtime.start({ installDir: dir, port: 8790, payload: {}, launchUi: false }),
      /已被占用/u,
    )
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('运行时：启动引擎与悬浮条、下发模型配置，关闭悬浮条后自动收尾', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-skydive-runtime-'))
  try {
    await mkdir(join(dir, '.venv', 'bin'), { recursive: true })
    await mkdir(join(dir, 'windows'), { recursive: true })
    await writeFile(join(dir, '.venv', 'bin', 'python'), '', 'utf8')
    await writeFile(join(dir, 'windows', 'miniskydive_win.py'), '', 'utf8')
    await writeFile(join(dir, 'config.toml'), '', 'utf8')

    const children: FakeChild[] = []
    const spawnCalls: Array<{ command: string; args: string[] }> = []
    const spawnImpl = ((command: string, args: string[]) => {
      const child = new FakeChild(children.length + 1)
      children.push(child)
      spawnCalls.push({ command, args })
      return child as unknown as ChildProcess
    }) as unknown as typeof import('node:child_process').spawn

    const requests: Array<{ url: string; method: string; body?: string }> = []
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      requests.push({ url, method, ...(typeof init?.body === 'string' ? { body: init.body } : {}) })
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
    }) as typeof fetch

    const runtime = new SkydiveRuntime(silent, {
      platform: 'linux',
      spawn: spawnImpl,
      fetch: fetchImpl,
      sleep: async () => undefined,
      probePort: async () => false,
    })
    const payload = { dialect: 'deepseek', url: 'https://api.deepseek.com/v1', model: 'deepseek-flash', token: 'k' }
    const status = await runtime.start({ installDir: dir, port: 8790, payload, launchUi: true })
    assert.equal(status.state, 'running')
    assert.equal(children.length, 2)
    assert.match(spawnCalls[0]!.args.join(' '), /skydive_agent\.cli serve --config .*config\.toml .*--port 8790/u)
    assert.deepEqual(spawnCalls[1]!.args, [
      join(dir, 'windows', 'miniskydive_win.py'),
      '--url',
      'ws://127.0.0.1:8790/v1/session',
    ])
    const post = requests.find((item) => item.method === 'POST')
    assert.ok(post)
    assert.match(post.url, /\/v1\/config$/u)
    assert.deepEqual(JSON.parse(post.body ?? '{}'), payload)

    // 用户关掉悬浮条（UI 进程退出）→ 后台引擎被收尾，状态回到 stopped。
    children[1]!.exitCode = 0
    children[1]!.emit('exit', 0, null)
    assert.equal(runtime.status().state, 'stopped')
    assert.equal(children[0]!.killed, true)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})
