import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger, type ToolExecutionContext, type ToolResult } from '@sigma-plus/core'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })
const repoRoot = process.cwd()

interface Artifact {
  id: string
  name: string
  path: string
  size: number
  kind: string
  source: string
}

async function setup(): Promise<{ home: string; workspace: string; kernel: Kernel }> {
  const home = await mkdtemp(join(tmpdir(), 'sigma-deliver-'))
  const workspace = join(home, 'workspace')
  await mkdir(workspace, { recursive: true })
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'workspace', path: join(repoRoot, 'plugins', 'workspace'), config: { root: workspace } },
      { id: 'tool-deliver', path: join(repoRoot, 'plugins', 'tool-deliver') },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot: repoRoot, homeDir: home, profilePath, logger })
  await kernel.load()
  // 工作区根目录由宿主决定；测试里直接指向临时目录。
  kernel.ctx.get<{ setRoot(root: string): void }>('workspace')?.setRoot(workspace)
  return { home, workspace, kernel }
}

function execFor(cwd: string): ToolExecutionContext {
  return {
    sessionId: 'session-1',
    cwd,
    signal: new AbortController().signal,
    logger,
    progress: () => undefined,
  } as unknown as ToolExecutionContext
}

/** 内核注册的工具参数是 unknown，测试里按「路径字符串」这一实际形态调用。 */
function deliverTool(kernel: Kernel): {
  execute(args: Record<string, unknown>, exec: ToolExecutionContext): Promise<ToolResult>
} {
  const tool = kernel.tools.get('deliver_file')
  assert.ok(tool, '缺少 deliver_file 工具')
  return tool as unknown as {
    execute(args: Record<string, unknown>, exec: ToolExecutionContext): Promise<ToolResult>
  }
}

test('deliver_file 交付文档，并能在清单里读到', async () => {
  const { home, workspace, kernel } = await setup()
  try {
    const file = join(workspace, '报告.pdf')
    await writeFile(file, 'PDF-CONTENT', 'utf8')

    const tool = deliverTool(kernel)
    const result = await tool.execute({ path: file }, execFor(workspace))
    assert.equal(result.ok, true, result.content)

    const items = await kernel.rpc.invoke('tool-deliver', 'list', { sessionId: 'session-1' }) as Artifact[]
    assert.equal(items.length, 1)
    assert.equal(items[0]?.name, '报告.pdf')
    assert.equal(items[0]?.kind, 'document')
    assert.equal(items[0]?.source, 'delivered')
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

test('代码与 md/json 一律拒绝', async () => {
  const { home, workspace, kernel } = await setup()
  try {
    const tool = deliverTool(kernel)
    for (const name of ['main.ts', 'notes.md', 'data.json', 'config.yaml']) {
      const file = join(workspace, name)
      await writeFile(file, 'x', 'utf8')
      const result = await tool.execute({ path: file }, execFor(workspace))
      assert.equal(result.ok, false, `${name} 不应被接受`)
      assert.match(result.content, /不允许发到手机/u)
    }
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

test('工作区之外的文件被拒绝', async () => {
  const { home, workspace, kernel } = await setup()
  try {
    const outside = join(home, 'secret.pdf')
    await writeFile(outside, 'x', 'utf8')
    const tool = deliverTool(kernel)
    const result = await tool.execute({ path: outside }, execFor(workspace))
    assert.equal(result.ok, false)
    assert.match(result.content, /只能交付工作区内的文件/u)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
  }
})

test('read 按 offset 分块返回，最后一帧标记 done', async () => {
  const { home, workspace, kernel } = await setup()
  try {
    const file = join(workspace, 'clip.mp4')
    const bytes = Buffer.alloc(10, 7)
    await writeFile(file, bytes)
    const tool = deliverTool(kernel)
    await tool.execute({ path: file }, execFor(workspace))

    const first = await kernel.rpc.invoke('tool-deliver', 'read', { path: file, offset: 0, length: 4 }) as {
      data: string; length: number; done: boolean; size: number
    }
    const second = await kernel.rpc.invoke('tool-deliver', 'read', { path: file, offset: 4, length: 8 }) as {
      data: string; length: number; done: boolean
    }
    assert.equal(first.length, 4)
    assert.equal(first.done, false)
    assert.equal(first.size, 10)
    assert.equal(Buffer.from(first.data, 'base64').toString('hex'), '07070707')
    assert.equal(second.length, 6)
    assert.equal(second.done, true)
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
  }
})
