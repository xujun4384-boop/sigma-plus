import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type PluginRpcRegistry } from '@sigma-plus/core'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function kernelWith(command: string): Promise<{ kernel: Kernel; home: string }> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-parser-kernel-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'knowledge-office-parser',
        path: join(process.cwd(), 'plugins', 'knowledge-office-parser'),
        config: { command, timeoutMs: 5000 },
      },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot: process.cwd(), profilePath, homeDir: home, logger })
  await kernel.load()
  return { kernel, home }
}

test('解释器缺失时解析器插件仍能加载，不阻断内核启动', async () => {
  const { kernel, home } = await kernelWith('sigma-command-that-does-not-exist')
  try {
    const rpc = kernel.ctx.require<PluginRpcRegistry>('rpc')
    await assert.rejects(
      () => rpc.invoke('knowledge-office-parser', 'capabilities', {}),
      (error: Error) => /无法启动 Python/u.test(error.message) && /解释器/u.test(error.message),
    )
    const parse = kernel.ctx.require<PluginRpcRegistry>('rpc')
    await assert.rejects(
      () => parse.invoke('knowledge-office-parser', 'parse', { path: 'x.docx' }),
      /无法启动 Python/u,
    )
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

test('缺失文件被解释执行前的参数校验拦下', async () => {
  const { kernel, home } = await kernelWith('python')
  try {
    const rpc = kernel.ctx.require<PluginRpcRegistry>('rpc')
    await assert.rejects(
      () => rpc.invoke('knowledge-office-parser', 'parse', {}),
      /参数不合法|path/u,
    )
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
  }
})
