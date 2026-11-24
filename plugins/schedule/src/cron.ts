/**
 * 五段 Cron（分 时 日 月 周）解析与下一次发生时点计算。
 * 只做纯计算：不认识任务、存储或投递，便于单独测试。
 */

export interface CronFields {
  minutes: number[]
  hours: number[]
  /** null 表示字段是 `*`；否则是显式集合。 */
  daysOfMonth: number[] | null
  months: number[]
  /** null 表示字段是 `*`；0 为周日，1-6 为周一到周六。 */
  daysOfWeek: number[] | null
}

const MINUTE_MS = 60_000
/** 最多向后找四年，避免无效规则无限循环。 */
const SEARCH_DAYS = 366 * 4

/**
 * 解析五段 Cron 表达式。
 * 支持 `*`、单值、范围 `a-b`、列表 `a,b`、步长 `*​/n` 与 `a-b/n`。
 * @param expression - 五段 Cron 文本。
 * @returns 规范化后的字段集合。
 */
export function parseCron(expression: string): CronFields {
  const parts = expression.trim().split(/\s+/u)
  if (parts.length !== 5) {
    throw new Error(`Cron 必须是五段（分 时 日 月 周），当前 ${parts.length} 段`)
  }
  const [minute, hour, dayOfMonth, month, dayOfWeek] = parts as [string, string, string, string, string]
  return {
    minutes: parseField(minute, 0, 59, '分'),
    hours: parseField(hour, 0, 23, '时'),
    daysOfMonth: dayOfMonth === '*' ? null : parseField(dayOfMonth, 1, 31, '日'),
    months: parseField(month, 1, 12, '月'),
    daysOfWeek: dayOfWeek === '*'
      ? null
      : [...new Set(parseField(dayOfWeek, 0, 7, '周').map((value) => (value === 7 ? 0 : value)))]
        .sort((left, right) => left - right),
  }
}

function parseField(token: string, min: number, max: number, label: string): number[] {
  const values = new Set<number>()
  for (const raw of token.split(',')) {
    const part = raw.trim()
    if (!part) throw new Error(`${label} 字段有空项`)
    const [rangeText, stepText] = part.split('/')
    const step = stepText === undefined ? 1 : Number(stepText)
    if (!Number.isInteger(step) || step <= 0) throw new Error(`${label} 字段步长不合法: ${part}`)

    let start = min
    let end = max
    if (rangeText !== '*') {
      const [from, to] = (rangeText ?? '').split('-')
      start = Number(from)
      end = to === undefined ? start : Number(to)
      if (!Number.isInteger(start) || !Number.isInteger(end)) {
        throw new Error(`${label} 字段不是整数: ${part}`)
      }
    }
    if (start < min || end > max || start > end) {
      throw new Error(`${label} 字段超出范围 ${min}-${max}: ${part}`)
    }
    for (let value = start; value <= end; value += step) values.add(value)
  }
  if (values.size === 0) throw new Error(`${label} 字段没有有效值: ${token}`)
  return [...values].sort((left, right) => left - right)
}

/**
 * 计算严格晚于 `after` 的下一个 Cron 发生时点（本地时间）。
 * 日与周同时受限时按 Vixie 语义取并集。
 * @param fields - 已解析的字段。
 * @param after - 起始时刻。
 * @returns 下一次发生时刻；四年内没有则返回 undefined。
 */
export function nextCronOccurrence(fields: CronFields, after: Date): Date | undefined {
  const start = new Date(after.getTime())
  start.setSeconds(0, 0)
  const lowerBound = start.getTime() + MINUTE_MS
  const base = new Date(start.getFullYear(), start.getMonth(), start.getDate())

  for (let offset = 0; offset <= SEARCH_DAYS; offset += 1) {
    const day = new Date(base.getFullYear(), base.getMonth(), base.getDate() + offset)
    if (!fields.months.includes(day.getMonth() + 1)) continue

    const domHit = fields.daysOfMonth === null || fields.daysOfMonth.includes(day.getDate())
    const dowHit = fields.daysOfWeek === null || fields.daysOfWeek.includes(day.getDay())
    const dayHit = fields.daysOfMonth !== null && fields.daysOfWeek !== null
      ? (domHit || dowHit)
      : (domHit && dowHit)
    if (!dayHit) continue

    for (const hour of fields.hours) {
      for (const minute of fields.minutes) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0)
        if (candidate.getTime() >= lowerBound) return candidate
      }
    }
  }
  return undefined
}

/** 校验表达式并确认存在至少一个未来发生时点。 */
export function assertCronHasOccurrence(expression: string, after: Date): void {
  const fields = parseCron(expression)
  if (!nextCronOccurrence(fields, after)) {
    throw new Error(`Cron 表达式在可搜索范围内没有未来发生时点: ${expression}`)
  }
}
