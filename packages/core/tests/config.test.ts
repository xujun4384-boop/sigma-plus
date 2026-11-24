import assert from 'node:assert/strict'
import test from 'node:test'
import { applyDefaults, deepMerge, validateConfig, type JsonSchema } from '../src/config.ts'

test('deepMerge 递归合并对象，数组整体替换', () => {
  const merged = deepMerge(
    { a: 1, nested: { x: 1, y: 2 }, list: [1, 2] },
    { nested: { y: 3 }, list: [9] },
  )
  assert.deepEqual(merged, {
    a: 1,
    nested: { x: 1, y: 3 },
    list: [9],
  })
})

test('applyDefaults 递归填充默认值且不覆盖显式值', () => {
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      mode: { type: 'string', default: 'auto' },
      nested: {
        type: 'object',
        properties: {
          limit: { type: 'integer', default: 10 },
        },
      },
    },
  }
  const value = applyDefaults(schema, { nested: { limit: 3 } })
  assert.deepEqual(value, { mode: 'auto', nested: { limit: 3 } })
})

test('validateConfig 报告缺失、类型、枚举与额外字段', () => {
  const schema: JsonSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['name', 'mode'],
    properties: {
      name: { type: 'string', pattern: '^[a-z]+$' },
      mode: { type: 'string', enum: ['fast', 'safe'] },
      count: { type: 'integer', minimum: 1 },
    },
  }

  const issues = validateConfig(schema, { name: 'Bad', mode: 'other', count: 0, extra: true })
  const paths = issues.map((issue) => issue.path).sort()
  assert.deepEqual(paths, ['$.count', '$.extra', '$.mode', '$.name'])
})

test('validateConfig 接受合法数字与数组', () => {
  const schema: JsonSchema = {
    type: 'object',
    properties: {
      values: { type: 'array', items: { type: 'number' } },
      ratio: { type: 'number' },
    },
  }
  assert.deepEqual(validateConfig(schema, { values: [1, 2.5], ratio: 1 }), [])
})
