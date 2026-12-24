/**
 * 用量读数的提取规则。
 *
 * 设计目标：**代码不认识任何厂商**。每个厂商在配置里声明「请求什么地址、怎么鉴权、
 * 从返回 JSON 的哪个路径取值」，这里只实现通用的路径读取与归一化。
 */

/** 数组筛选：只有满足条件的元素才生成读数；不写则不过滤。 */
export interface MeterFilter {
  path: string
  equals?: string | number
  /** 命中任意一个即可 */
  oneOf?: Array<string | number>
}

/** 一条用量规则的声明（全部字段都是数据，不是分支）。 */
export interface MeterConfig {
  /** 固定标题；从响应里取标题时用 labelPath */
  label?: string
  /** 从响应里取标题的路径（常与 labelSuffix 搭配） */
  labelPath?: string
  /** 拼在标题后面的固定文字，例如「 · 周」 */
  labelSuffix?: string
  /** 把字段解析限定在响应里的某个对象上 */
  scope?: string
  /** 数组路径：每个元素各生成一条用量 */
  items?: string
  /** items 的筛选条件；过滤后为空时不筛选，避免账号只有其它取值时一片空白 */
  where?: MeterFilter
  /** 余额类：金额路径 */
  amount?: string
  /** 币种：从响应取（路径）或直接写死 */
  currency?: string
  currencyText?: string
  /** 配额类：已用 / 上限 / 剩余（三者有任意组合即可） */
  used?: string
  limit?: string
  remaining?: string
  /** 剩余百分比（0-100）；适合只返回百分比的接口 */
  remainingPercent?: string
  /** 已用百分比（0-100）；适合只返回已用百分比的接口 */
  usedPercent?: string
  /** 已用比例（0-1，例如 used_ratio）；适合只返回比例的接口 */
  usedRatio?: string
  /** 重置时间：ISO 字符串路径，或「多少毫秒后重置」的数字路径 */
  resetAt?: string
  resetInMs?: string
}

/** 归一化后交给界面的一条读数。 */
export interface UsageMeter {
  label: string
  kind: 'amount' | 'quota'
  amount?: number
  currency?: string
  used?: number
  limit?: number
  /** 只有百分比可读（limit 是换算出来的 100），界面不要把它当计数展示 */
  percentOnly?: boolean
  /** ISO 时间；没有重置概念时省略 */
  resetAt?: string
}

/** 按 `a.b[0].c` 形式取值；空路径返回原对象。 */
export function readPath(source: unknown, path?: string): unknown {
  if (!path) return source
  const tokens = path.replace(/\[(\d+)\]/gu, '.$1').split('.').filter(Boolean)
  let current: unknown = source
  for (const token of tokens) {
    if (current === null || current === undefined) return undefined
    if (Array.isArray(current)) {
      const index = Number(token)
      current = Number.isInteger(index) ? current[index] : undefined
      continue
    }
    if (typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[token]
  }
  return current
}

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function toText(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

/** 把一组声明套用到响应上；不产生任何有效读数时返回空数组。 */
export function metersOf(config: readonly MeterConfig[], payload: unknown, now = Date.now()): UsageMeter[] {
  const meters: UsageMeter[] = []
  for (const item of config) {
    const scope = readPath(payload, item.scope)
    const rows = item.items ? readPath(payload, item.items) : undefined
    const targets = Array.isArray(rows) ? filterRows(rows, item.where) : [scope]
    for (const target of targets) {
      const meter = meterOf(item, target, now)
      if (meter) meters.push(meter)
    }
  }
  return meters
}

/** 按声明筛选数组元素；命中为空时退回全集，避免账号只有别的取值时什么都看不到。 */
function filterRows(rows: readonly unknown[], where?: MeterFilter): unknown[] {
  if (!where?.path) return [...rows]
  const allowed = where.oneOf ?? (where.equals === undefined ? [] : [where.equals])
  if (allowed.length === 0) return [...rows]
  const matched = rows.filter((row) => {
    const value = readPath(row, where.path)
    if (value === undefined || value === null) return false
    return allowed.some((item) => String(item) === String(value))
  })
  return matched.length > 0 ? matched : [...rows]
}

function meterOf(config: MeterConfig, source: unknown, now: number): UsageMeter | undefined {
  if (source === null || source === undefined) return undefined
  const fromPath = toText(readPath(source, config.labelPath))
  // 后缀原样拼接，空格由配置自己决定（例如「 · 周」）。
  const label = fromPath
    ? `${fromPath}${config.labelSuffix ?? ''}`
    : config.label?.trim() || '用量'

  const amount = toNumber(readPath(source, config.amount))
  if (amount !== undefined) {
    const currency = toText(readPath(source, config.currency)) ?? config.currencyText?.trim()
    return { label, kind: 'amount', amount, ...(currency ? { currency } : {}) }
  }

  const limit = toNumber(readPath(source, config.limit))
  const remaining = toNumber(readPath(source, config.remaining))
  const remainingPercent = toNumber(readPath(source, config.remainingPercent))
  const usedPercent = toNumber(readPath(source, config.usedPercent))
  const usedRatio = toNumber(readPath(source, config.usedRatio))
  let used = toNumber(readPath(source, config.used))
  let total = limit

  if (used === undefined && total !== undefined && remaining !== undefined) used = total - remaining

  // 计数不可用（没给，或上限为 0）时退回百分比类字段：统一换算成 0-100 的用量刻度。
  // 上限 100 只是刻度假定，标记 percentOnly 让界面不要把它当真实计数展示。
  let percentOnly = false
  if (used === undefined || total === undefined || total <= 0) {
    let percentUsed: number | undefined
    if (remainingPercent !== undefined) percentUsed = 100 - remainingPercent
    else if (usedPercent !== undefined) percentUsed = usedPercent
    else if (usedRatio !== undefined) percentUsed = usedRatio * 100
    if (percentUsed !== undefined) {
      total = 100
      used = Math.min(100, Math.max(0, percentUsed))
      percentOnly = true
    }
  }
  if (used === undefined && total === undefined) return undefined

  const resetAt = resetTimeOf(config, source, now)
  return {
    label,
    kind: 'quota',
    ...(used !== undefined ? { used } : {}),
    ...(total !== undefined ? { limit: total } : {}),
    ...(percentOnly ? { percentOnly } : {}),
    ...(resetAt ? { resetAt } : {}),
  }
}

function resetTimeOf(config: MeterConfig, source: unknown, now: number): string | undefined {
  const explicit = toText(readPath(source, config.resetAt))
  if (explicit) {
    const parsed = Date.parse(explicit)
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString()
  }
  const remainMs = toNumber(readPath(source, config.resetInMs))
  if (remainMs !== undefined) return new Date(now + remainMs).toISOString()
  return undefined
}
