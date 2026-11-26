import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { isUploadId, sanitizeFileName, uploadPath, writeUploadChunk } from '../src/uploads.ts'

test('文件名只保留最后一段并去掉非法字符', () => {
  assert.equal(sanitizeFileName('C:\\Users\\me\\报告.pdf'), '报告.pdf')
  assert.equal(sanitizeFileName('../../etc/passwd'), 'passwd')
  assert.equal(sanitizeFileName('a<b>c|d?.png'), 'abcd.png')
  assert.equal(sanitizeFileName('   '), 'file')
  assert.equal(sanitizeFileName(undefined), 'file')
})

test('截断长文件名时保留扩展名', () => {
  const name = sanitizeFileName(`${'x'.repeat(200)}.docx`)
  assert.ok(name.endsWith('.docx'))
  assert.ok(name.length <= 120)
})

test('uploadId 必须是安全标识，上传路径固定在 uploads 目录', () => {
  assert.equal(isUploadId('a1b2c3d4e5f6'), true)
  assert.equal(isUploadId('../../etc'), false)
  assert.equal(isUploadId('short'), false)
  assert.equal(uploadPath('C:\\home', 'a1b2c3d4', '../evil.txt'), join('C:\\home', 'uploads', 'a1b2c3d4', 'evil.txt'))
})

test('分块写入按 offset 续传，顺序错误直接报错', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-upload-'))
  const file = uploadPath(home, 'upload0001', '报告.pdf')
  try {
    await writeUploadChunk(file, 0, Buffer.from('hello '))
    await writeUploadChunk(file, 6, Buffer.from('world'))
    assert.equal(await readFile(file, 'utf8'), 'hello world')

    await assert.rejects(() => writeUploadChunk(file, 100, Buffer.from('x')), /分块顺序错误/u)

    // offset 0 视为重新开始，覆盖旧内容。
    await writeUploadChunk(file, 0, Buffer.from('new'))
    assert.equal(await readFile(file, 'utf8'), 'new')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
