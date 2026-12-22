import type { Context, PluginRpcRegistry, ToolRegistry } from '@sigma-plus/core'
import { errorMessage, failure, success } from '@sigma-plus/core'

/**
 * 管家查询 token 用量 / 余额 / 配额的工具。
 *
 * 数据来自系统「厂商用量」插件（provider-usage），这里不做任何厂商特判：
 * 只转发查询、把通用读数换算成便于理解的剩余/百分比视角，并交给管家 LLM 判断是否告急。
 */

export const SUPERVISOR_USAGE_TOOL = 'supervisor_usage'

interface RawUsageMeter {
  label?: unknown
  kind?: unknown
  amount?: unknown
  currency?: unknown
  used?: unknown
  limit?: unknown
  percentOnly?: unknown
  resetAt?: unknown
}

interface RawUsageResult {
  id?: unknown
  label?: unknown
  ok?: unknown
  error?: unknown
  missingKey?: unknown
  meters?: unknown
}

interface RawUsageSnapshot {
  items?: unknown
  fetchedAt?: unknown
}

export interface UsageMeterView {
  label: string
  kind: 'amount' | 'quota'
  amount?: number
  currency?: string
  used?: number
  limit?: number
  remaining?: number
  usedPercent?: number
  remainingPercent?: number
  percentOnly?: boolean
  resetAt?: string
}

export interface UsageProviderView {
  id: string
  label: string
  ok: boolean
  error?: string
  missingKey?: boolean
  meters: UsageMeterView[]
}

export interface UsageView {
  fetchedAt: string
  providers: UsageProviderView[]
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function textValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

function roundPercent(value: number): number {
  return Math.round(value * 10) / 10
}

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, roundPercent(value)))
}

function normalizeMeter(raw: RawUsageMeter): UsageMeterView | undefined {
  const label = textValue(raw.label) ?? '用量'
  const kind = raw.kind === 'amount' || raw.kind === 'quota' ? raw.kind : undefined
  if (!kind) return undefined
  if (kind === 'amount') {
    const amount = finiteNumber(raw.amount)
    if (amount === undefined) return undefined
    const currency = textValue(raw.currency)
    return { label, kind, amount, ...(currency ? { currency } : {}) }
  }
  const used = finiteNumber(raw.used)
  const limit = finiteNumber(raw.limit)
  const percentOnly = raw.percentOnly === true
  const resetAt = textValue(raw.resetAt)
  if (used === undefined && limit === undefined) return undefined
  let usedPercent: number | undefined
  let remaining: number | undefined
  let remainingPercent: number | undefined
  if (percentOnly) {
    if (used !== undefined) {
      usedPercent = clampPercent(used)
      remainingPercent = clampPercent(100 - used)
    }
  } else if (used !== undefined && limit !== undefined) {
    if (limit > 0) {
      usedPercent = roundPercent((used / limit) * 100)
      remaining = Math.max(0, limit - used)
      remainingPercent = clampPercent((remaining / limit) * 100)
    }
  } else if (used === undefined && limit !== undefined) {
    remaining = Math.max(0, limit)
    remainingPercent = limit > 0 ? 100 : undefined
  }
  return {
    label,
    kind,
    ...(used !== undefined ? { used } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(remaining !== undefined ? { remaining } : {}),
    ...(usedPercent !== undefined ? { usedPercent } : {}),
    ...(remainingPercent !== undefined ? { remainingPercent } : {}),
    ...(percentOnly ? { percentOnly } : {}),
    ...(resetAt ? { resetAt } : {}),
  }
}

/** 把 provider-usage 的查询结果归一化为管家可读的通用结构；不猜测缺失字段。 */
export function normalizeUsageSnapshot(raw: unknown): UsageView {
  const snapshot = (raw && typeof raw === 'object' ? raw : {}) as RawUsageSnapshot
  const fetchedAt = textValue(snapshot.fetchedAt) ?? new Date().toISOString()
  const items = Array.isArray(snapshot.items) ? snapshot.items : []
  const providers: UsageProviderView[] = []
  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const row = item as RawUsageResult
    const id = textValue(row.id)
    if (!id) continue
    const label = textValue(row.label) ?? id
    const ok = row.ok === true
    if (!ok) {
      const missingKey = row.missingKey === true
      const error = textValue(row.error) ?? '查询失败'
      providers.push({ id, label, ok, ...(missingKey ? { missingKey } : {}), error, meters: [] })
      continue
    }
    const rawMeters = Array.isArray(row.meters) ? row.meters : []
    const meters: UsageMeterView[] = []
    for (const meter of rawMeters) {
      if (!meter || typeof meter !== 'object') continue
      const normalized = normalizeMeter(meter as RawUsageMeter)
      if (normalized) meters.push(normalized)
    }
    providers.push({ id, label, ok, meters })
  }
  return { fetchedAt, providers }
}

function describeMeter(meter: UsageMeterView): string {
  if (meter.kind === 'amount') {
    if (meter.amount === undefined) return '余额读数缺失'
    return `${meter.amount}${meter.currency ? ` ${meter.currency}` : ''}`
  }
  const parts: string[] = []
  if (meter.usedPercent !== undefined) parts.push(`已用 ${meter.usedPercent}%`)
  if (!meter.percentOnly && meter.used !== undefined && meter.limit !== undefined) {
    parts.push(`（已用 ${meter.used}/${meter.limit}）`)
  }
  if (meter.percentOnly && meter.remainingPercent !== undefined) {
    parts.push(`，剩余 ${meter.remainingPercent}%`)
  } else if (meter.remaining !== undefined) {
    parts.push(`，剩余 ${meter.remaining}`)
  }
  if (meter.resetAt) parts.push(`，重置时间 ${meter.resetAt}`)
  return parts.join('') || '配额读数缺失'
}

/** 面向模型的文本摘要；只呈现工具返回的读数，不替模型下“告急”结论。 */
export function renderUsageText(view: UsageView): string {
  const lines: string[] = [`用量查询时间：${view.fetchedAt}`]
  if (view.providers.length === 0) {
    lines.push('', '当前没有任何可查询的用量来源（系统「厂商用量」插件中未配置服务商，或用量插件未启用）。')
    return lines.join('\n')
  }
  lines.push('')
  for (const provider of view.providers) {
    if (!provider.ok) {
      const reason = provider.missingKey
        ? '未配置凭据，无法查询'
        : `查询失败（${provider.error ?? '未知错误'}）`
      lines.push(`- ${provider.label}：${reason}`)
      continue
    }
    if (provider.meters.length === 0) {
      lines.push(`- ${provider.label}：接口未返回可用读数`)
      continue
    }
    for (const meter of provider.meters) {
      lines.push(`- ${provider.label} · ${meter.label}：${describeMeter(meter)}`)
    }
  }
  return lines.join('\n')
}

/** 注册只读用量查询工具；调用方负责挂到 ctx.effect。 */
export function registerSupervisorUsageTool(ctx: Context, tools: ToolRegistry, rpc: PluginRpcRegistry): void {
  ctx.effect(() => tools.register<{ refresh?: boolean }>({
    name: SUPERVISOR_USAGE_TOOL,
    description: '查询系统中各模型服务商的 token 用量、账户余额与配额（只读，数据来自系统「厂商用量」插件）。巡检时用于主动检查是否有余额/配额告急并提醒用户；用户询问 token 用量、余额、额度、哪个服务商快用完时调用。工具未返回或失败时如实说明无法核实，不要编造任何数值。',
    parameters: {
      refresh: {
        type: 'boolean',
        description: '是否忽略缓存强制刷新最新读数，默认 false（沿用厂商用量插件的缓存）',
      },
    },
    async execute(args) {
      try {
        const raw = await rpc.invoke('provider-usage', 'query', { refresh: args?.refresh === true }, ctx)
        const view = normalizeUsageSnapshot(raw)
        return success(renderUsageText(view), view)
      } catch (error) {
        return failure(`无法查询 token 用量：${errorMessage(error)}`)
      }
    },
  }))
}
