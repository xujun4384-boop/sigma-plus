import assert from 'node:assert/strict'
import test from 'node:test'
import { diffLineStats, splitLines } from '../src/diff.ts'

test('相同内容没有增删', () => {
  assert.deepEqual(diffLineStats('a\nb\nc', 'a\nb\nc'), { added: 0, removed: 0 })
  assert.deepEqual(diffLineStats('', ''), { added: 0, removed: 0 })
})

test('空文件写入视为整体新增，清空视为整体删除', () => {
  assert.deepEqual(diffLineStats('', 'a\nb\n'), { added: 2, removed: 0 })
  assert.deepEqual(diffLineStats('a\nb\n', ''), { added: 0, removed: 2 })
})

test('只替换中间一段：只算替换涉及的行', () => {
  const before = 'one\ntwo\nthree\nfour\nfive'
  const after = 'one\nTWO\nTHREE\nfour\nfive'
  assert.deepEqual(diffLineStats(before, after), { added: 2, removed: 2 })
})

test('分散的多处修改按 LCS 分别统计', () => {
  const before = 'a\nb\nc\nd\ne\nf'
  const after = 'a\nc\nd\nE\nf\ng'
  // b 被删、e→E 替换、末尾新增 g
  assert.deepEqual(diffLineStats(before, after), { added: 2, removed: 2 })
})

test('换行符差异不算改动，行尾换行也不额外算一行', () => {
  assert.deepEqual(splitLines('a\r\nb\r\n'), ['a', 'b'])
  assert.deepEqual(diffLineStats('a\nb', 'a\r\nb\r\n'), { added: 0, removed: 0 })
})

test('新增末尾空行会体现为一行增加', () => {
  assert.deepEqual(diffLineStats('a\n', 'a\n\n'), { added: 1, removed: 0 })
})
