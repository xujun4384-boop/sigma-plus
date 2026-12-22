import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type SessionStore } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

test('App Operator 模型配置写回 app.json 的 session，并影响后续运行', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-app-operator-model-'))
  const appsDir = await mkdtemp(join(tmpdir(), 'sigma-app-operator-model-apps-'))
  const appDir = join(appsDir, 'demo-app')
  const previousAppsDir = process.env.SIGMA_APPS_DIR
  await mkdir(appDir, { recursive: true })
  const manifestPath = join(appDir, 'app.json')
  await writeFile(manifestPath, JSON.stringify({
    id: 'demo-app',
    name: 'Demo App',
    version: '0.1.0',
    runtime: 'node',
    entry: 'index.mjs',
    session: {
      system: '你是 Demo App 的 Operator。',
      tools: [],
      provider: 'mock',
      model: 'mock-1',
      reasoning: 'low',
    },
  }, null, 2), 'utf8')
  await writeFile(join(appDir, 'index.mjs'), '', 'utf8')
  process.env.SIGMA_APPS_DIR = appsDir

  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: { model: 'mock-1', turns: [{ text: 'Operator 完成' }] },
      },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
      { id: 'app-runtime', path: join(projectRoot, 'plugins', 'app-runtime') },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    const rpc = kernel.ctx.require<{ invoke(plugin: string, operation: string, payload: unknown): Promise<unknown> }>('rpc')

    // 指定模型：写入 app.json 的 session，保留 system/tools 等其它字段。
    await rpc.invoke('app-runtime', 'set_operator_model', {
      appId: 'demo-app',
      provider: 'mock',
      model: 'mock-1',
      reasoning: 'high',
    })
    const updated = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      session?: { system?: string; tools?: string[]; provider?: string; model?: string; reasoning?: string }
    }
    assert.equal(updated.session?.provider, 'mock')
    assert.equal(updated.session?.model, 'mock-1')
    assert.equal(updated.session?.reasoning, 'high')
    assert.equal(updated.session?.system, '你是 Demo App 的 Operator。')
    assert.deepEqual(updated.session?.tools, [])

    // 新配置立刻作用于下一轮 Operator 运行。
    const send = await rpc.invoke('app-runtime', 'operator_send', {
      appId: 'demo-app',
      message: '确认模型配置',
    }) as { ok?: boolean; runId?: string; seq?: number }
    assert.equal(send.ok, true)
    const opened = await rpc.invoke('app-runtime', 'operator_open', { appId: 'demo-app' }) as { sessionId?: string }
    const sessions = kernel.ctx.require<SessionStore>('session')
    const events = await sessions.read(opened.sessionId ?? '')
    const turnStart = events.find((event) => event.type === 'turn/start')
    const data = turnStart?.data as { model?: string; reasoning?: string } | undefined
    assert.equal(data?.model, 'mock-1')
    assert.equal(data?.reasoning, 'high')

    // 清空模型：删除 session 里的 provider/model/reasoning，改为跟随全局模型，其它字段保留。
    await rpc.invoke('app-runtime', 'set_operator_model', {
      appId: 'demo-app',
      provider: '',
      model: '',
      reasoning: '',
    })
    const cleared = JSON.parse(await readFile(manifestPath, 'utf8')) as {
      session?: { system?: string; tools?: string[]; provider?: string; model?: string; reasoning?: string }
    }
    assert.equal(cleared.session?.provider, undefined)
    assert.equal(cleared.session?.model, undefined)
    assert.equal(cleared.session?.reasoning, undefined)
    assert.equal(cleared.session?.system, '你是 Demo App 的 Operator。')
    assert.deepEqual(cleared.session?.tools, [])
  } finally {
    if (previousAppsDir === undefined) delete process.env.SIGMA_APPS_DIR
    else process.env.SIGMA_APPS_DIR = previousAppsDir
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(appsDir, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('应用面板插件声明了设置 Operator 模型的 RPC 权限', async () => {
  const manifest = JSON.parse(
    await readFile(join(process.cwd(), 'plugins', 'ui-apps', 'plugin.json'), 'utf8'),
  ) as { permissions?: string[] }
  assert.ok(
    (manifest.permissions ?? []).includes('rpc:app-runtime:set_operator_model'),
    '缺少 rpc:app-runtime:set_operator_model 时界面保存模型会被拒绝',
  )
})
