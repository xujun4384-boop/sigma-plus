import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolResult,
} from '@sigma-plus/core'
import { DEFAULT_IGNORED } from '../src/paths.ts'
import { FS_DEFAULTS, createFsTools, type FsSettings } from '../src/tools.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

function settings(overrides: Partial<FsSettings> = {}): FsSettings {
  return {
    maxReadBytes: FS_DEFAULTS.maxReadBytes,
    maxImageBytes: FS_DEFAULTS.maxImageBytes,
    maxReadLines: FS_DEFAULTS.maxReadLines,
    maxSearchResults: FS_DEFAULTS.maxSearchResults,
    allowedRoots: [],
    ignored: new Set(DEFAULT_IGNORED),
    ...overrides,
  }
}

function fsTool(name: string, overrides: Partial<FsSettings> = {}): ToolDefinition {
  const tool = createFsTools(settings(overrides)).find((item) => item.name === name)
  assert.ok(tool, `缺少工具 ${name}`)
  return tool
}

function execFor(cwd: string): ToolExecutionContext {
  return {
    sessionId: 'test-session',
    cwd,
    signal: new AbortController().signal,
    logger,
    progress: () => undefined,
    emit: async (type, data) => ({
      seq: 0,
      ts: new Date().toISOString(),
      sessionId: 'test-session',
      type,
      data,
    }),
  }
}

async function call(
  name: string,
  args: Record<string, unknown>,
  cwd: string,
  overrides: Partial<FsSettings> = {},
): Promise<ToolResult> {
  return fsTool(name, overrides).execute(args, execFor(cwd))
}

function makeDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'sigma-fs-'))
}

test('read 带行号返回，并按 offset/limit 分页', async () => {
  const dir = await makeDir()
  await writeFile(join(dir, 'notes.txt'), 'a\nb\nc\nd\ne', 'utf8')

  const result = await call('read', { file_path: 'notes.txt', offset: 2, limit: 2 }, dir)

  assert.equal(result.ok, true)
  assert.match(result.content, /    2→b/u)
  assert.match(result.content, /    3→c/u)
  assert.doesNotMatch(result.content, /→d/u)
  assert.match(result.content, /共 5 行/u)
})

test('read 可以读取工作区之外的文件', async () => {
  const dir = await makeDir()
  const outside = await makeDir()
  const outsideFile = join(outside, 'outside.txt')
  await writeFile(outsideFile, 'external', 'utf8')
  const sibling = join(dir, '..', `${basename(dir)}-outside.txt`)
  await writeFile(sibling, 'traversal', 'utf8')

  const absolute = await call('read', { file_path: outsideFile }, dir)
  const relative = await call('read', { file_path: `../${basename(dir)}-outside.txt` }, dir)

  assert.equal(absolute.ok, true)
  assert.match(absolute.content, /external/u)
  assert.equal(relative.ok, true)
  assert.match(relative.content, /traversal/u)
})

test('read 拒绝二进制文件', async () => {
  const dir = await makeDir()
  await writeFile(join(dir, 'blob.bin'), Buffer.from([0x61, 0x00, 0x62]))

  const result = await call('read', { file_path: 'blob.bin' }, dir)

  assert.equal(result.ok, false)
  assert.match(result.content, /二进制/u)
})

test('read 把图片作为视觉附件返回', async () => {
  const dir = await makeDir()
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  )
  await writeFile(join(dir, 'shot.png'), png)

  const result = await call('read', { file_path: 'shot.png' }, dir)

  assert.equal(result.ok, true)
  assert.match(result.content, /图片已读取/u)
  assert.equal(result.images?.length, 1)
  assert.equal(result.images?.[0]?.mediaType, 'image/png')
  assert.equal(result.images?.[0]?.data, png.toString('base64'))
})

test('read 对不支持的图片格式给出转换提示', async () => {
  const dir = await makeDir()
  await writeFile(join(dir, 'icon.bmp'), Buffer.from('BMfake-bmp', 'ascii'))

  const result = await call('read', { file_path: 'icon.bmp' }, dir)

  assert.equal(result.ok, false)
  assert.match(result.content, /BMP 图片.*PNG\/JPEG\/WebP\/GIF/u)
})

test('允许根目录只约束写入，读取不受限制', async () => {
  const dir = await makeDir()
  const extra = await makeDir()
  await writeFile(join(extra, 'ok.txt'), 'hello', 'utf8')

  const allowedRead = await call('read', { file_path: join(extra, 'ok.txt') }, dir, { allowedRoots: [extra] })
  const outsideRead = await call('read', { file_path: join(extra, 'ok.txt') }, dir)
  const allowedWrite = await call(
    'write',
    { file_path: join(extra, 'written.txt'), content: 'ok' },
    dir,
    { allowedRoots: [extra] },
  )
  const deniedWrite = await call('write', { file_path: join(extra, 'denied.txt'), content: 'no' }, dir)
  const deniedEdit = await call(
    'edit',
    { file_path: join(extra, 'ok.txt'), old_string: 'hello', new_string: 'bye' },
    dir,
  )

  assert.equal(allowedRead.ok, true)
  assert.equal(outsideRead.ok, true)
  assert.equal(allowedWrite.ok, true)
  assert.equal(deniedWrite.ok, false)
  assert.match(deniedWrite.content, /路径越界/u)
  assert.equal(deniedEdit.ok, false)
  assert.match(deniedEdit.content, /路径越界/u)
})

test('write 拒绝在工作区之外创建文件', async () => {
  const dir = await makeDir()
  const outside = await makeDir()

  const result = await call('write', { file_path: join(outside, 'new.txt'), content: 'x' }, dir)

  assert.equal(result.ok, false)
  assert.match(result.content, /路径越界/u)
})

test('运行时附加目录（extraRoots）同样可读写', async () => {
  const dir = await makeDir()
  const extra = await makeDir()
  await writeFile(join(extra, 'ok.txt'), 'shared', 'utf8')

  const result = await call('read', { file_path: join(extra, 'ok.txt') }, dir, {
    extraRoots: () => [extra],
  })

  assert.equal(result.ok, true)
  assert.match(result.content, /shared/u)
})

test('write 自动创建父目录并覆盖原内容', async () => {
  const dir = await makeDir()

  const result = await call('write', { file_path: 'nested/dir/file.txt', content: 'hello' }, dir)

  assert.equal(result.ok, true)
  assert.equal(await readFile(join(dir, 'nested/dir/file.txt'), 'utf8'), 'hello')
})

test('write / edit 回报按行的改动统计，供界面显示 +N / -N', async () => {
  const dir = await makeDir()

  const created = await call('write', { file_path: 'note.txt', content: 'a\nb\nc\n' }, dir)
  assert.equal(created.ok, true)
  assert.deepEqual(created.data, {
    path: 'note.txt',
    bytes: 6,
    lines: 4,
    changes: [{
      path: 'note.txt',
      full: resolve(dir, 'note.txt'),
      added: 3,
      removed: 0,
      created: true,
    }],
  })

  const replaced = await call('edit', { file_path: 'note.txt', old_string: 'b\n', new_string: 'B\nB2\n' }, dir)
  assert.equal(replaced.ok, true)
  assert.deepEqual(replaced.data, {
    replaced: 1,
    path: 'note.txt',
    changes: [{
      path: 'note.txt',
      full: resolve(dir, 'note.txt'),
      added: 2,
      removed: 1,
      created: false,
    }],
  })
})

test('edit 只允许唯一匹配，replace_all 才能批量替换', async () => {
  const dir = await makeDir()
  const file = join(dir, 'code.ts')
  await writeFile(file, 'foo()\nfoo()\nbar()\n', 'utf8')

  const multi = await call('edit', { file_path: 'code.ts', old_string: 'foo()', new_string: 'baz()' }, dir)
  assert.equal(multi.ok, false)
  assert.match(multi.content, /匹配到 2 处/u)

  const all = await call(
    'edit',
    { file_path: 'code.ts', old_string: 'foo()', new_string: 'baz()', replace_all: true },
    dir,
  )
  assert.equal(all.ok, true)
  assert.equal(await readFile(file, 'utf8'), 'baz()\nbaz()\nbar()\n')

  const missing = await call('edit', { file_path: 'code.ts', old_string: 'nope', new_string: 'x' }, dir)
  assert.equal(missing.ok, false)
  assert.match(missing.content, /未找到/u)
})

test('glob 列出文件并跳过忽略目录', async () => {
  const dir = await makeDir()
  await mkdir(join(dir, 'src'), { recursive: true })
  await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(dir, 'src', 'a.ts'), 'export {}\n', 'utf8')
  await writeFile(join(dir, 'node_modules', 'pkg', 'b.ts'), 'export {}\n', 'utf8')
  await writeFile(join(dir, 'README.md'), '# x\n', 'utf8')

  const result = await call('glob', { pattern: '**/*.ts' }, dir)

  assert.equal(result.ok, true)
  assert.match(result.content, /src\/a\.ts/u)
  assert.doesNotMatch(result.content, /node_modules/u)
  assert.doesNotMatch(result.content, /README\.md/u)
})

test('glob / grep 可以扫描工作区之外的目录', async () => {
  const dir = await makeDir()
  const outside = await makeDir()
  await writeFile(join(outside, 'a.ts'), 'const needle = 1\n', 'utf8')

  const globbed = await call('glob', { pattern: '**/*.ts', path: outside }, dir)
  const grepped = await call('grep', { pattern: 'needle', path: outside }, dir)

  assert.equal(globbed.ok, true)
  assert.match(globbed.content, /a\.ts/u)
  assert.equal(grepped.ok, true)
  assert.match(grepped.content, /a\.ts:1:/u)
})

test('glob 拒绝越出根目录的模式', async () => {
  const dir = await makeDir()
  const result = await call('glob', { pattern: '../*.ts' }, dir)

  assert.equal(result.ok, false)
  assert.match(result.content, /相对模式/u)
})

test('grep 返回 路径:行号 并跳过忽略目录', async () => {
  const dir = await makeDir()
  await mkdir(join(dir, 'src'), { recursive: true })
  await mkdir(join(dir, 'node_modules', 'pkg'), { recursive: true })
  await writeFile(join(dir, 'src', 'a.ts'), 'const needle = 1\n', 'utf8')
  await writeFile(join(dir, 'node_modules', 'pkg', 'b.ts'), 'const needle = 2\n', 'utf8')

  const result = await call('grep', { pattern: 'needle' }, dir)

  assert.equal(result.ok, true)
  assert.match(result.content, /src\/a\.ts:1:/u)
  assert.doesNotMatch(result.content, /node_modules/u)
})

test('grep 支持 ignore_case 与 glob 过滤', async () => {
  const dir = await makeDir()
  await writeFile(join(dir, 'a.ts'), 'NEEDLE\n', 'utf8')
  await writeFile(join(dir, 'b.md'), 'NEEDLE\n', 'utf8')

  const insensitive = await call('grep', { pattern: 'needle', ignore_case: true }, dir)
  const filtered = await call('grep', { pattern: 'needle', ignore_case: true, glob: '**/*.md' }, dir)

  assert.match(insensitive.content, /a\.ts:1:/u)
  assert.match(insensitive.content, /b\.md:1:/u)
  assert.match(filtered.content, /b\.md:1:/u)
  assert.doesNotMatch(filtered.content, /a\.ts/u)
})

test('grep 对非法正则给出可操作错误', async () => {
  const dir = await makeDir()
  const result = await call('grep', { pattern: '(' }, dir)

  assert.equal(result.ok, false)
  assert.match(result.content, /正则表达式无效/u)
})

test('插件加载后注册五个文件工具', async () => {
  const home = await makeDir()
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{ id: 'tool-fs', path: join(process.cwd(), 'plugins', 'tool-fs') }],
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
      ['edit', 'glob', 'grep', 'read', 'write'],
    )
  } finally {
    await kernel.dispose()
  }
})
