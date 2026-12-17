import assert from 'node:assert/strict'
import test from 'node:test'
import { formatModelMultiplier } from '../src/index.ts'

test('模型倍率保留 0，表示免费', () => {
  assert.equal(formatModelMultiplier(0), '×0')
})

test('模型倍率按数值显示，不补零', () => {
  assert.equal(formatModelMultiplier(0.3), '×0.3')
  assert.equal(formatModelMultiplier(1), '×1')
  assert.equal(formatModelMultiplier(2), '×2')
})

test('缺失或非法倍率不显示', () => {
  assert.equal(formatModelMultiplier(undefined), '')
  assert.equal(formatModelMultiplier(-1), '')
  assert.equal(formatModelMultiplier(Number.NaN), '')
  assert.equal(formatModelMultiplier(Number.POSITIVE_INFINITY), '')
})
