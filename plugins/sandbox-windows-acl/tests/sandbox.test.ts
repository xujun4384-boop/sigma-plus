import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import test from 'node:test'
import {
  Kernel,
  SELF_WORKSPACE_TAG_FILE,
  createLogger,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@sigma-plus/core'
import { buildShellSandboxPlan } from '../src/index.ts'
import { assertTempRootOutsideWorkspace } from '../src/acl/path-boundary.ts'
import { tempWriteSid, workspaceWriteSid } from '../src/acl/workspace-sid.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })
const runner = fileURLToPath(new URL('../src/acl/runner.ts', import.meta.url))
const WINDOWS = process.platform === 'win32'

function makeDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix))
}

function execFor(cwd: string): ToolExecutionContext {
  return {
    sessionId: 'sandbox-test',
    cwd,
    signal: new AbortController().signal,
    logger,
    progress: () => undefined,
    emit: async (type, data) => ({
      seq: 0,
      ts: new Date().toISOString(),
      sessionId: 'sandbox-test',
      type,
      data,
    }),
  }
}

function runRunner(args: string[], cwd: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { cwd, windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk) => { stdout += chunk.toString() })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString() })
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function runnerArgs(workspace: string, tempRoot: string, command: string[], mode = 'workspace-write'): string[] {
  return [
    runner,
    '--workspace', workspace,
    '--temp', tempRoot,
    '--mode', mode,
    '--',
    process.execPath,
    '-e', command[0] ?? '',
    ...command.slice(1),
  ]
}

test('工作区 SID 由路径确定性派生，临时 SID 与之区分', () => {
  const workspace = 'C:\\work\\demo'
  assert.equal(workspaceWriteSid(workspace), workspaceWriteSid(workspace))
  assert.notEqual(workspaceWriteSid(workspace), workspaceWriteSid('C:\\work\\other'))
  assert.notEqual(workspaceWriteSid(workspace), tempWriteSid(workspace))
  assert.match(workspaceWriteSid(workspace), /^S-1-4-\d+-\d+$/u)
})

test('临时目录不能落在工作区内部', async () => {
  const workspace = await makeDir('sigma-sandbox-boundary-')
  const sibling = await makeDir('sigma-sandbox-temp-')
  const inside = join(workspace, 'tmp')
  try {
    await mkdir(inside, { recursive: true })
    await assert.rejects(
      async () => assertTempRootOutsideWorkspace(workspace, workspace),
      /outside the workspace/u,
    )
    await assert.rejects(
      async () => assertTempRootOutsideWorkspace(workspace, inside),
      /outside the workspace/u,
    )
    assertTempRootOutsideWorkspace(workspace, sibling)
  } finally {
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    await rm(sibling, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('沙箱计划把工作区、附加目录与原始 shell 参数一起交给 runner', async () => {
  const tempRoot = await makeDir('sigma-sandbox-plan-')
  try {
    const plan = buildShellSandboxPlan(
      'workspace-write',
      ['C:\\work\\a', 'C:\\work\\b'],
      { shellPath: 'powershell.exe', args: ['-NoProfile', '-Command', 'Get-Location'] },
      tempRoot,
    )
    assert.equal(plan.command, process.execPath)
    assert.deepEqual(plan.args.slice(0, 9), [
      runner,
      '--workspace', 'C:\\work\\a',
      '--workspace', 'C:\\work\\b',
      '--temp', tempRoot,
      '--mode', 'workspace-write',
    ])
    assert.deepEqual(plan.args.slice(9), [
      '--',
      'powershell.exe', '-NoProfile', '-Command', 'Get-Location',
    ])
  } finally {
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('runner 允许写工作区、拒绝写外部，外部读取不受限', { skip: !WINDOWS }, async () => {
  const workspace = await makeDir('sigma-sandbox-ws-')
  const outside = await makeDir('sigma-sandbox-out-')
  const tempRoot = await makeDir('sigma-sandbox-tmp-')
  try {
    const inside = await runRunner(
      runnerArgs(workspace, tempRoot, ["require('fs').writeFileSync('inside.txt', 'inside')"]),
      workspace,
    )
    assert.equal(inside.code, 0, inside.stderr)
    assert.equal((await readFile(join(workspace, 'inside.txt'), 'utf8')).trim(), 'inside')

    const outsideFile = join(outside, 'outside.txt')
    const blocked = await runRunner(
      runnerArgs(workspace, tempRoot, [
        "require('fs').writeFileSync(process.argv[1], 'outside')",
        outsideFile,
      ]),
      workspace,
    )
    assert.notEqual(blocked.code, 0)
    assert.match(blocked.stderr, /EPERM|EACCES/u)
    assert.equal(existsSync(outsideFile), false)

    const readOutside = await runRunner(
      runnerArgs(workspace, tempRoot, [
        "console.log(require('fs').readFileSync(process.argv[1], 'utf8').trim())",
        join(workspace, 'inside.txt'),
      ]),
      workspace,
    )
    assert.equal(readOutside.code, 0, readOutside.stderr)
    assert.equal(readOutside.stdout.trim(), 'inside')
  } finally {
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    await rm(outside, { recursive: true, force: true }).catch(() => undefined)
    await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('启用沙箱插件后 shell 工具无法写工作区之外', { skip: !WINDOWS }, async () => {
  const home = await makeDir('sigma-sandbox-home-')
  const workspace = await makeDir('sigma-sandbox-kws-')
  const outside = await makeDir('sigma-sandbox-kout-')
  const projectRoot = process.cwd()
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'tool-shell', path: join(projectRoot, 'plugins', 'tool-shell') },
      { id: 'sandbox-windows-acl', path: join(projectRoot, 'plugins', 'sandbox-windows-acl') },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger })
  await kernel.load()
  try {
    const shell = kernel.tools.get('shell') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(shell)

    const inside = await shell.execute({
      command: `node -e "require('fs').writeFileSync('inside.txt', 'inside')"`,
      waitMs: 60_000,
    }, execFor(workspace))
    assert.equal(inside.ok, true)
    assert.equal((await readFile(join(workspace, 'inside.txt'), 'utf8')).trim(), 'inside')

    const outsideFile = join(outside, 'outside.txt')
    const blocked = await shell.execute({
      command: `node -e "require('fs').writeFileSync(process.argv[1], 'outside')" ${JSON.stringify(outsideFile)}`,
      waitMs: 60_000,
    }, execFor(workspace))
    assert.match(String(blocked.content), /EPERM|EACCES/u)
    assert.equal(existsSync(outsideFile), false)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(workspace, { recursive: true, force: true }).catch(() => undefined)
    await rm(outside, { recursive: true, force: true }).catch(() => undefined)
  }
})

test('工作区带自身目录标签时沙箱自动退出，不限制写入', { skip: !WINDOWS }, async () => {
  const home = await makeDir('sigma-sandbox-self-home-')
  const selfRoot = await makeDir('sigma-sandbox-self-root-')
  const outside = await makeDir('sigma-sandbox-self-out-')
  const projectRoot = process.cwd()
  const profilePath = join(home, 'profile.json')
  await writeFile(join(selfRoot, SELF_WORKSPACE_TAG_FILE), '{}\n', 'utf8')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'tool-shell', path: join(projectRoot, 'plugins', 'tool-shell') },
      { id: 'sandbox-windows-acl', path: join(projectRoot, 'plugins', 'sandbox-windows-acl') },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot: selfRoot, profilePath, homeDir: home, logger })
  await kernel.load()
  try {
    const shell = kernel.tools.get('shell') as ToolDefinition<Record<string, unknown>> | undefined
    assert.ok(shell)

    const outsideFile = join(outside, 'outside.txt')
    const result = await shell.execute({
      command: `node -e "require('fs').writeFileSync(process.argv[1], 'outside')" ${JSON.stringify(outsideFile)}`,
      waitMs: 60_000,
    }, execFor(selfRoot))
    assert.equal(result.ok, true)
    assert.equal(existsSync(outsideFile), true)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
    await rm(selfRoot, { recursive: true, force: true }).catch(() => undefined)
    await rm(outside, { recursive: true, force: true }).catch(() => undefined)
  }
})
