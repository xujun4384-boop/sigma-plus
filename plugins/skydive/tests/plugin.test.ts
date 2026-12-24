import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type PluginRpcRegistry } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

test('skydive 插件注册控制 RPC，状态可读、非法模型选择会被拒绝', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-skydive-plugin-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{
      id: 'skydive',
      path: join(projectRoot, 'plugins', 'skydive'),
      config: {
        enabled: true,
        port: 8790,
        audioDevice: '3',
        model: { provider: 'deepseek', model: 'deepseek-flash' },
      },
    }],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    const rpc = kernel.ctx.require<PluginRpcRegistry>('rpc')
    const operations = rpc.describe('skydive').map((item) => item.name)
    for (const name of [
      'status', 'checkEnv', 'start', 'stop', 'enterMode', 'leaveMode', 'setModel',
      'listAudioDevices', 'setAudioDevice',
    ]) {
      assert.ok(operations.includes(name), `应注册 ${name}`)
    }

    const status = await rpc.invoke('skydive', 'status') as {
      state?: string
      env?: { issues?: string[] }
      model?: { provider?: string; model?: string }
      audioDevice?: string
      logsDir?: string
    }
    assert.equal(status.state, 'stopped')
    assert.ok(Array.isArray(status.env?.issues))
    assert.equal(status.model?.provider, 'deepseek')
    assert.equal(status.model?.model, 'deepseek-flash')
    assert.equal(status.audioDevice, '3')
    assert.match(status.logsDir ?? '', /skydive/u)

    await assert.rejects(
      () => rpc.invoke('skydive', 'setModel', { provider: 'deepseek', model: 'deepseek-flash' }),
      /provider=deepseek|没有|缺少/u,
    )

    // 设置麦克风设备会写回插件配置并反映到 status。
    const saved = await rpc.invoke('skydive', 'setAudioDevice', { device: '5' }) as {
      ok?: boolean
      audioDevice?: string
    }
    assert.equal(saved.ok, true)
    assert.equal(saved.audioDevice, '5')
    const next = await rpc.invoke('skydive', 'status') as { audioDevice?: string }
    assert.equal(next.audioDevice, '5')
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})
