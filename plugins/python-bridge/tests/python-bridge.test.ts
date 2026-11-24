import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type Agent } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

test('Python 插件通过桥接被加载、配置并调用', async (t) => {
  const python = process.env.SIGMA_PYTHON ?? 'python'
  const probe = spawnSync(python, ['--version'], { stdio: 'ignore' })
  if (probe.status !== 0) {
    t.skip(`未找到可用的 Python: ${python}`)
    return
  }

  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-python-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      {
        id: 'provider-mock',
        path: join(projectRoot, 'plugins', 'provider-mock'),
        config: {
          turns: [
            {
              toolCalls: [
                { name: 'py_echo', arguments: { text: 'hello' } },
                { name: 'py_config', arguments: {} },
              ],
            },
            { text: '完成' },
          ],
        },
      },
      {
        id: 'python-bridge',
        path: join(projectRoot, 'plugins', 'python-bridge'),
        config: { command: python },
      },
      {
        id: 'python-echo',
        path: join(projectRoot, 'plugins', 'python-echo'),
        config: { greeting: 'from-profile' },
      },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })

  try {
    await kernel.load()

    assert.ok(kernel.tools.get('py_echo'), '应注册 py_echo')
    assert.ok(kernel.tools.get('py_config'), '应注册 py_config')

    // 外部运行时同样可以贡献 RPC 操作，并沿用同一套权限校验。
    const greeting = await kernel.rpc.invoke('python-echo', 'greet', { text: 'hi' }) as {
      text?: string
    }
    assert.equal(greeting?.text, 'from-profile hi')
    await assert.rejects(
      () => kernel.rpc.invoke('python-echo', 'greet', { text: 'x' }, kernel.ctx.child('ui')),
      /rpc:python-echo:greet/u,
    )
    const caller = kernel.ctx.child('ui-authorized', ['rpc:python-echo:greet'])
    const authorized = await kernel.rpc.invoke('python-echo', 'greet', { text: 'ok' }, caller) as {
      text?: string
    }
    assert.equal(authorized?.text, 'from-profile ok')
    await assert.rejects(
      () => kernel.rpc.invoke('python-echo', 'greet', {}),
      /参数不合法/u,
    )

    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({ prompt: '调用 python 工具', cwd: home })
    assert.equal(result.stopReason, 'complete')

    const events = await kernel.sessions.read(result.sessionId)
    const results = events
      .filter((event) => event.type === 'tool/result')
      .map((event) => event.data as { ok?: boolean; content?: string })

    assert.ok(
      results.some((item) => item.content?.includes('py-echo: hello')),
      `缺少 echo 结果: ${JSON.stringify(results)}`,
    )
    assert.ok(
      results.some((item) => item.content === 'from-profile'),
      `配置未传到 Python 侧: ${JSON.stringify(results)}`,
    )
  } finally {
    await kernel.dispose()
  }

  assert.equal(kernel.tools.size, 0, '卸载后 Python 工具应被移除')
})
