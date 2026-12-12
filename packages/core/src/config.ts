import { ConfigError } from './errors.ts'

/**
 * 一个刻意收敛的 JSON Schema 子集。
 * 插件配置、插件清单、profile 都用它校验；不追求覆盖完整规范，
 * 只覆盖"声明字段 + 类型/必填/枚举/默认值/嵌套对象数组"这些真实需要。
 */

export type JsonType = 'string' | 'number' | 'integer' | 'boolean' | 'array' | 'object' | 'null'

export interface JsonSchema {
  type?: JsonType | JsonType[]
  /** 显示名（设置表单的字段标题）；与 description 分开是为了让标题简短、说明完整。 */
  title?: string
  description?: string
  /**
   * 表单渲染提示，不影响校验：
   * - reasoning-efforts：思考档位多选
   * - reasoning-level：从同级 reasoningEfforts 里选一个档位
   * - reasoning-params：按同级 reasoningEfforts 逐个编辑档位请求参数
   * hidden=true 时表单不展示该字段，但仍会校验与原样保留。
   */
  format?: string
  hidden?: boolean
  properties?: Record<string, JsonSchema>
  required?: string[]
  additionalProperties?: boolean | JsonSchema
  items?: JsonSchema
  enum?: readonly unknown[]
  default?: unknown
  pattern?: string
  minimum?: number
  maximum?: number
  minItems?: number
  maxItems?: number
}

export interface ConfigIssue {
  path: string
  message: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 深合并：普通对象递归合并，数组与标量整体替换。 */
export function deepMerge(base: unknown, patch: unknown): unknown {
  if (patch === undefined) return base
  if (isPlainObject(base) && isPlainObject(patch)) {
    const output: Record<string, unknown> = { ...base }
    for (const [key, value] of Object.entries(patch)) {
      output[key] = deepMerge(output[key], value)
    }
    return output
  }
  return patch
}

/** 按 schema 填默认值；显式值永远优先。 */
export function applyDefaults(schema: JsonSchema | undefined, value: unknown): unknown {
  if (!schema) return value
  if (value === undefined && schema.default !== undefined) {
    return structuredClone(schema.default)
  }
  if (isPlainObject(value) && schema.properties) {
    const output: Record<string, unknown> = { ...value }
    for (const [key, property] of Object.entries(schema.properties)) {
      output[key] = applyDefaults(property, output[key])
    }
    return output
  }
  if (Array.isArray(value) && schema.items) {
    return value.map((item) => applyDefaults(schema.items, item))
  }
  return value
}

function valueType(value: unknown): JsonType {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number'
  return typeof value as JsonType
}

function typeMatches(expected: JsonType, actual: JsonType): boolean {
  if (expected === actual) return true
  // integer 是 number 的子集；number 声明也接受 integer 实际值。
  return expected === 'number' && actual === 'integer'
}

export function validateConfig(schema: JsonSchema, value: unknown, path = '$'): ConfigIssue[] {
  const issues: ConfigIssue[] = []
  const expected = schema.type === undefined
    ? undefined
    : (Array.isArray(schema.type) ? schema.type : [schema.type])

  if (expected && value !== undefined) {
    const actual = valueType(value)
    if (!expected.some((type) => typeMatches(type, actual))) {
      issues.push({ path, message: `期望类型 ${expected.join(' | ')}，实际为 ${actual}` })
      return issues
    }
  }

  if (value === undefined) return issues

  if (schema.enum && !schema.enum.some((option) => Object.is(option, value))) {
    issues.push({ path, message: `取值必须是 ${schema.enum.map((v) => JSON.stringify(v)).join(' | ')}` })
  }

  if (typeof value === 'string') {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      issues.push({ path, message: `不匹配模式 ${schema.pattern}` })
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push({ path, message: `不得小于 ${schema.minimum}` })
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push({ path, message: `不得大于 ${schema.maximum}` })
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push({ path, message: `至少需要 ${schema.minItems} 项` })
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push({ path, message: `最多 ${schema.maxItems} 项` })
    }
    if (schema.items) {
      value.forEach((item, index) => {
        issues.push(...validateConfig(schema.items as JsonSchema, item, `${path}[${index}]`))
      })
    }
  }

  if (isPlainObject(value)) {
    const properties = schema.properties ?? {}
    for (const key of schema.required ?? []) {
      const field = value[key]
      if (field === undefined || field === null || field === '') {
        issues.push({ path: `${path}.${key}`, message: '缺少必填字段' })
      }
    }
    for (const [key, field] of Object.entries(value)) {
      const property = properties[key]
      if (property) {
        issues.push(...validateConfig(property, field, `${path}.${key}`))
        continue
      }
      if (schema.additionalProperties === false) {
        issues.push({ path: `${path}.${key}`, message: '不允许的额外字段' })
      } else if (isPlainObject(schema.additionalProperties)) {
        issues.push(...validateConfig(schema.additionalProperties, field, `${path}.${key}`))
      }
    }
  }

  return issues
}

export function formatIssues(issues: ConfigIssue[]): string {
  return issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')
}

export function assertValidConfig(schema: JsonSchema, value: unknown, label: string): void {
  const issues = validateConfig(schema, value)
  if (issues.length > 0) {
    throw new ConfigError(`${label} 配置不合法 -> ${formatIssues(issues)}`)
  }
}
