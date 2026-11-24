import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { listDirectory, readTextFile, resolveWithin } from '../src/fs.ts'

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'sigma-fs-'))
  await mkdir(join(root, 'sub'), { recursive: true })
  await mkdir(join(root, 'node_modules'), { recursive: true })
  await mkdir(join(root, '.git'), { recursive: true })
  await writeFile(join(root, 'b.txt'), 'hello', 'utf8')
  await writeFile(join(root, 'sub', 'a.txt'), 'world', 'utf8')
  await writeFile(join(root, 'node_modules', 'x.js'), '', 'utf8')
  await writeFile(join(root, '.git', 'config'), '', 'utf8')
  await writeFile(join(root, 'binary.bin'), Buffer.from([0, 1, 2, 3]))
  return root
}

test('resolveWithin 拒绝 ../ 和根目录外的绝对路径', async () => {
  const root = await makeRoot()
  assert.throws(() => resolveWithin(root, '../escape'), /路径越界/u)
  assert.throws(() => resolveWithin(root, join(root, '..', 'escape')), /路径越界/u)
  assert.equal(resolveWithin(root, 'sub/a.txt'), join(root, 'sub', 'a.txt'))
})

test('listDirectory 过滤默认忽略项并按目录优先排序', async () => {
  const root = await makeRoot()
  const entries = await listDirectory(root)
  assert.deepEqual(entries.map((entry) => entry.name), ['sub', 'b.txt', 'binary.bin'])
  assert.equal(entries[0]?.type, 'directory')
  assert.equal(entries[0]?.path, 'sub')
})

test('readTextFile 读取文本并拒绝二进制与超限文件', async () => {
  const root = await makeRoot()

  const file = await readTextFile(root, 'sub/a.txt')
  assert.equal(file.content, 'world')
  assert.equal(file.path, 'sub/a.txt')
  assert.equal(file.extension, 'txt')

  await assert.rejects(() => readTextFile(root, 'binary.bin'), /二进制/u)
  await assert.rejects(
    () => readTextFile(root, 'b.txt', { maxBytes: 2 }),
    /预览上限/u,
  )
  await assert.rejects(() => readTextFile(root, '../escape'), /路径越界/u)
})
