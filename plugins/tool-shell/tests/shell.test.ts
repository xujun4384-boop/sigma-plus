import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type StepContext,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@sigma-plus/core'
import {
  ShellRegistry,
  createCompletionHook,
  createShellTools,
  resolveSettings,
  type ShellConfig,
} from '../src/index.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

async function makeCwd(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'sigma-shell-'))
}

function execFor(cwd: string, signal?: AbortSignal): ToolExecutionContext {
  return {
    sessionId: 'test-session',
    cwd,
    signal: signal ?? new AbortController().signal,
    logger,
    progress: () => undefined,
    emit: () => Promise.reject(new Error('测试不应写会话事件')),
  }
}

interface Suite {
  shell: ToolDefinition<Record<string, unknown>>
  wait: ToolDefinition<Record<string, unknown>>
  kill: ToolDefinition<Record<string, unknown>>
  registry: ShellRegistry
  hook: ReturnType<typeof createCompletionHook>
}

function makeSuite(overrides: ShellConfig = {}): Suite {
  const registry = new ShellRegistry(resolveSettings(overrides))
  const tools = createShellTools(registry)
  const pick = (name: string): ToolDefinition<Record<string, unknown>> => {
    const tool = tools.find((item) => item.name === name)
    assert.ok(tool, `缺少工具 ${name}`)
    return tool as ToolDefinition<Record<string, unknown>>
  }
  return {
    shell: pick('shell'),
    wait: pick('shell_wait'),
    kill: pick('shell_kill'),
    registry,
    hook: createCompletionHook(registry),
  }
}

function idOf(result: { data?: unknown }): string {
  const id = (result.data as { id?: string } | undefined)?.id
  assert.ok(id, '结果里应带进程 id')
  return id
}

test('执行命令返回输出与退出码', async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite()

  const result = await shell.execute({ command: 'node -e "console.log(42)"' }, execFor(cwd))

  assert.equal(result.ok, true)
  assert.match(result.content, /42/u)
  assert.match(result.content, /\[exit code: 0\]/u)
})

test('非零退出是结果而不是工具失败', async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite()

  const result = await shell.execute({ command: 'node -e "process.exit(3)"' }, execFor(cwd))

  assert.equal(result.ok, true)
  assert.match(result.content, /\[exit code: 3\]/u)
})

test('stderr 单独成段返回', async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite()

  const result = await shell.execute({ command: 'node -e "console.error(\'boom\')"' }, execFor(cwd))

  assert.equal(result.ok, true)
  assert.match(result.content, /\[stderr\]/u)
  assert.match(result.content, /boom/u)
})

test('小输出不落盘，只有溢出才写 spill 文件', async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite()

  const result = await shell.execute({ command: 'node -e "console.log(1)"' }, execFor(cwd))
  const data = result.data as { stdoutSpill?: string } | undefined

  assert.equal(result.ok, true)
  assert.equal(data?.stdoutSpill, undefined)
  assert.doesNotMatch(result.content, /已截断/u)
})

test('输出超过内存上限时保留尾部，完整内容写入 spill 文件', async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite({ maxOutputBytes: 1024 })

  const result = await shell.execute({
    command: 'node -e "process.stdout.write(\'x\'.repeat(10000))"',
  }, execFor(cwd))

  const data = result.data as { stdoutSpill?: string; truncated?: { stdout: boolean } } | undefined
  assert.equal(result.ok, true)
  assert.equal(data?.truncated?.stdout, true)
  assert.match(result.content, /已截断/u)

  const spillPath = data?.stdoutSpill
  assert.ok(spillPath, '应给出 spill 文件路径')
  assert.equal((await readFile(spillPath, 'utf8')).length, 10000)
})

test('长命令到点返回进程 id，shell_wait 继续等待直到结束', async () => {
  const cwd = await makeCwd()
  const { shell, wait } = makeSuite()

  const first = await shell.execute({
    command: 'node -e "setTimeout(() => console.log(\'done\'), 1200)"',
    waitMs: 200,
  }, execFor(cwd))

  assert.equal(first.ok, true)
  assert.match(first.content, /still running/u)
  const id = idOf(first)

  const next = await wait.execute({ id, waitMs: 8000 }, execFor(cwd))

  assert.equal(next.ok, true)
  assert.match(next.content, /done/u)
  assert.match(next.content, /\[exit code: 0\]/u)
})

test('shell_wait 传 0 只查看进度，不杀进程', async () => {
  const cwd = await makeCwd()
  const { shell, wait, kill } = makeSuite()

  const started = await shell.execute({
    command: 'node -e "setTimeout(() => {}, 20000)"',
    waitMs: 100,
  }, execFor(cwd))
  const id = idOf(started)

  const peek = await wait.execute({ id, waitMs: 0 }, execFor(cwd))
  assert.match(peek.content, /still running/u)

  const killed = await kill.execute({ id }, execFor(cwd))
  assert.match(killed.content, /killed: 已结束进程/u)
})

test('shell_kill 结束进程并返回结束原因', async () => {
  const cwd = await makeCwd()
  const { shell, kill } = makeSuite()

  const started = await shell.execute({
    command: 'node -e "console.log(\'before\'); setTimeout(() => {}, 20000)"',
    waitMs: 800,
  }, execFor(cwd))
  const id = idOf(started)
  assert.match(started.content, /before/u)

  const result = await kill.execute({ id }, execFor(cwd))

  assert.equal(result.ok, true)
  assert.match(result.content, /killed: 已结束进程/u)
})

test('取消等待会结束进程树并迅速返回', async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite()
  const controller = new AbortController()
  const started = Date.now()

  setTimeout(() => controller.abort(), 300)
  const result = await shell.execute(
    { command: 'node -e "setTimeout(() => {}, 20000)"', waitMs: 15000 },
    execFor(cwd, controller.signal),
  )

  assert.equal(result.ok, true)
  assert.match(result.content, /killed: 用户取消/u)
  assert.ok(Date.now() - started < 10_000, '取消后应迅速返回')
})

test('没人取结果的进程结束后，下一步会把结果送回会话', async () => {
  const cwd = await makeCwd()
  const { shell, hook } = makeSuite()

  const started = await shell.execute({
    command: 'node -e "setTimeout(() => console.log(\'late\'), 400)"',
    waitMs: 100,
  }, execFor(cwd))
  assert.match(started.content, /still running/u)

  await new Promise((resolve) => setTimeout(resolve, 900))

  const step: StepContext = {
    sessionId: 'test-session',
    cwd,
    turn: 1,
    messages: [],
    logger,
  }
  const injected = await hook.beforeStep(step)

  assert.ok(injected && injected.length === 1)
  const notice = injected[0]
  const noticeText = notice?.role === 'user' ? notice.content : ''
  assert.match(noticeText, /命令已结束/u)
  assert.match(noticeText, /late/u)
  // 宿主注入的后台回执必须带来源标记：聊天界面靠它决定不画成用户气泡、不切断当前轮。
  assert.equal(notice?.source?.kind, 'shell-completion')
  // 用 system-reminder 包裹，模型不会把它误当成新的用户指令。
  assert.match(noticeText, /^<system-reminder>/u)
  assert.match(noticeText, /<\/system-reminder>$/u)
  // 已经送达过，不再重复注入。
  assert.equal(await hook.beforeStep(step), undefined)
})

test('workdir 越界被拒绝', async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite()

  const result = await shell.execute({ command: 'echo hi', workdir: '../' }, execFor(cwd))

  assert.equal(result.ok, false)
  assert.match(result.content, /workdir 越界/u)
})

test('空命令被拒绝', async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite()

  const result = await shell.execute({ command: '   ' }, execFor(cwd))

  assert.equal(result.ok, false)
  assert.match(result.content, /command 不能为空/u)
})

test('未知进程 id 给出可读错误', async () => {
  const cwd = await makeCwd()
  const { wait } = makeSuite()

  const result = await wait.execute({ id: 'sh-999', waitMs: 0 }, execFor(cwd))

  assert.equal(result.ok, false)
  assert.match(result.content, /未知进程/u)
})

test('PowerShell 的表格输出不会被 exit 吞掉', { skip: process.platform !== 'win32' }, async () => {
  const cwd = await makeCwd()
  const { shell } = makeSuite()

  const result = await shell.execute({ command: 'Get-Location' }, execFor(cwd))

  assert.equal(result.ok, true)
  assert.doesNotMatch(result.content, /无输出/u)
  assert.ok(result.content.includes(cwd), `应包含工作目录，实际: ${result.content}`)
})

test('插件通过 tools 注册三个 shell 工具', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-shell-home-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{ id: 'tool-shell', path: join(process.cwd(), 'plugins', 'tool-shell') }],
  }), 'utf8')

  const kernel = await Kernel.create({
    projectRoot: process.cwd(),
    profilePath,
    homeDir: home,
    logger,
  })
  await kernel.load()

  try {
    assert.deepEqual(
      kernel.tools.list().map((tool) => tool.name).sort(),
      ['shell', 'shell_kill', 'shell_wait'],
    )
  } finally {
    await kernel.dispose()
  }
})
