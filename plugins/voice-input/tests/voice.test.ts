import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function makeKernel(): Promise<{ kernel: Kernel; dir: string }> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-voice-'))
  const pluginDir = join(home, 'plugins', 'fake-voice')
  await mkdir(pluginDir, { recursive: true })
  await writeFile(join(pluginDir, 'plugin.json'), JSON.stringify({
    id: 'fake-voice',
    name: '假语音后端',
    version: '0.1.0',
    kind: 'tool',
    entry: './index.ts',
    inject: ['voice-input'],
  }), 'utf8')
  await writeFile(join(pluginDir, 'index.ts'), `
export const inject = ['voice-input']
export function apply(ctx) {
  let recording = false
  ctx.effect(() => ctx.require('voice-input').registerProvider({
    id: 'fake',
    start: async () => { recording = true },
    stop: async () => ({ text: '测试文本' }),
    cancel: async () => { recording = false },
    status: () => ({ recording }),
    snapshot: () => ({ recording, final: '已确认', partial: '临时', preview: '已确认临时' }),
  }))
}
`, 'utf8')

  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'voice-input', path: join(process.cwd(), 'plugins', 'voice-input') },
      { id: 'fake-voice', path: pluginDir },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot: process.cwd(), profilePath, homeDir: home, logger: silent })
  await kernel.load()
  return { kernel, dir: home }
}

test('voice-input 把稳定的 RPC 转发给已注册的平台后端', async () => {
  const { kernel } = await makeKernel()
  try {
    await kernel.rpc.invoke('voice-input', 'start')
    const status = await kernel.rpc.invoke('voice-input', 'status') as { recording?: boolean; provider?: string }
    assert.equal(status.recording, true)
    assert.equal(status.provider, 'fake')

    const polled = await kernel.rpc.invoke('voice-input', 'poll') as {
      recording?: boolean
      text?: string
      partial?: string
      preview?: string
    }
    assert.equal(polled.recording, true)
    assert.equal(polled.text, '已确认')
    assert.equal(polled.partial, '临时')
    assert.equal(polled.preview, '已确认临时')

    const stopped = await kernel.rpc.invoke('voice-input', 'stop') as { text?: string }
    assert.equal(stopped.text, '测试文本')

    const cancelled = await kernel.rpc.invoke('voice-input', 'cancel') as { recording?: boolean }
    assert.equal(cancelled.recording, false)
  } finally {
    await kernel.dispose()
  }
})

test('没有平台后端时 RPC 给出可操作错误', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-voice-empty-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{ id: 'voice-input', path: join(process.cwd(), 'plugins', 'voice-input') }],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot: process.cwd(), profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    await assert.rejects(
      () => kernel.rpc.invoke('voice-input', 'start'),
      /没有可用的语音识别后端/u,
    )
  } finally {
    await kernel.dispose()
  }
})
