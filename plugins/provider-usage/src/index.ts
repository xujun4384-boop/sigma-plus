import type { Context, CredentialStore, JsonSchema, PluginRpcRegistry } from '@sigma-plus/core'
import { metersOf, type MeterConfig, type UsageMeter } from './paths.ts'

/**
 * 厂商用量：按配置查询各服务商的余额 / 配额，供右侧栏展示。
 *
 * 这里只做「读配置 → 发请求 → 按路径提取 → 归一化」，
 * 不内置任何厂商清单；新增服务商只需要在插件配置里加一条数据。
 */

export interface ProviderUsageConfig {
  /** 稳定标识，界面据此排序与去重。 */
  id: string
  label?: string
  /** 接口地址；可用 {baseUrl} 占位。 */
  url: string
  baseUrl?: string
  method?: 'GET' | 'POST'
  /** 凭据引用名：托管凭据 → 环境变量 → .env。 */
  keyRef?: string
  /** 鉴权方式；none 表示公开接口。 */
  auth?: 'bearer' | 'none'
  headers?: Record<string, string>
  body?: string
  meters: MeterConfig[]
}

interface Config {
  providers?: ProviderUsageConfig[]
  timeoutMs?: number
  cacheSeconds?: number
}

/** 一条厂商的查询结果；ok=false 时 error 说明原因，missingKey 表示只是没配凭据。 */
export interface UsageResult {
  id: string
  label: string
  ok: boolean
  error?: string
  missingKey?: boolean
  meters: UsageMeter[]
}

export interface UsageSnapshot {
  items: UsageResult[]
  fetchedAt: string
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    timeoutMs: {
      type: 'integer',
      default: 15000,
      minimum: 1000,
      title: '请求超时（毫秒）',
    },
    cacheSeconds: {
      type: 'integer',
      default: 60,
      minimum: 0,
      title: '结果缓存（秒）',
      description: '同一厂商在这个时间内重复查询直接复用上次结果；0 表示每次都请求',
    },
    providers: {
      type: 'array',
      default: [
        {
          id: 'deepseek',
          label: 'DeepSeek',
          url: 'https://api.deepseek.com/user/balance',
          keyRef: 'DEEPSEEK_API_KEY',
          auth: 'bearer',
          // 返回按币种分条，这里指定人民币那一条；账号没有 CNY 时退回全集。
          meters: [{
            items: 'balance_infos',
            where: { path: 'currency', equals: 'CNY' },
            labelPath: 'currency',
            amount: 'total_balance',
            currency: 'currency',
          }],
        },
        {
          id: 'kimi-code',
          label: 'Kimi Code',
          url: '{baseUrl}/v1/usages',
          baseUrl: 'https://api.kimi.com/coding',
          keyRef: 'KIMI_CODE_API_KEY',
          auth: 'bearer',
          meters: [
            { label: '月总额度', scope: 'usages.limit_month_total', usedRatio: 'used_ratio', resetAt: 'reset_time' },
            { label: '5 小时', scope: 'usages.limit_5h', usedRatio: 'used_ratio', resetAt: 'reset_time' },
          ],
        },
        {
          id: 'minimax',
          label: 'MiniMax',
          url: 'https://www.minimaxi.com/v1/token_plan/remains',
          keyRef: 'MINIMAX_API_KEY',
          auth: 'bearer',
          meters: [
            {
              items: 'model_remains',
              labelPath: 'model_name',
              labelSuffix: ' · 5 小时',
              // 有计数的模型行按次数展示；共享池只有百分比，退回百分比换算。
              used: 'current_interval_usage_count',
              limit: 'current_interval_total_count',
              remainingPercent: 'current_interval_remaining_percent',
              resetInMs: 'remains_time',
            },
            {
              items: 'model_remains',
              labelPath: 'model_name',
              labelSuffix: ' · 周',
              remainingPercent: 'current_weekly_remaining_percent',
              resetInMs: 'weekly_remains_time',
            },
          ],
        },
      ],
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'url'],
        properties: {
          id: { type: 'string', title: '标识' },
          label: { type: 'string', title: '显示名' },
          url: { type: 'string', title: '查询地址', description: '可包含 {baseUrl} 占位符' },
          baseUrl: { type: 'string', title: 'Base URL' },
          method: { type: 'string', enum: ['GET', 'POST'], default: 'GET', title: '请求方法' },
          keyRef: { type: 'string', title: '凭据名', description: '托管凭据 / 环境变量 / .env 中的键名' },
          auth: { type: 'string', enum: ['bearer', 'none'], default: 'bearer', title: '鉴权方式' },
          body: { type: 'string', title: '请求体', description: 'POST 时使用，原样发送' },
          meters: {
            type: 'array',
            title: '读数规则',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                label: { type: 'string', title: '标题' },
                labelPath: { type: 'string', title: '标题路径' },
                labelSuffix: { type: 'string', title: '标题后缀', description: '原样拼接，空格请自己写进后缀' },
                scope: { type: 'string', title: '限定路径' },
                items: { type: 'string', title: '数组路径', description: '每个元素各生成一条读数' },
                where: {
                  type: 'object',
                  additionalProperties: false,
                  title: '数组筛选',
                  description: '只对满足条件的元素生成读数；没有匹配项时不筛选',
                  properties: {
                    path: { type: 'string', title: '字段路径' },
                    equals: { type: 'string', title: '等于' },
                    oneOf: {
                      type: 'array',
                      items: { type: 'string' },
                      title: '其中之一',
                    },
                  },
                },
                amount: { type: 'string', title: '金额路径' },
                currency: { type: 'string', title: '币种路径' },
                currencyText: { type: 'string', title: '币种文本' },
                used: { type: 'string', title: '已用路径' },
                limit: { type: 'string', title: '上限路径' },
                remaining: { type: 'string', title: '剩余路径' },
                remainingPercent: { type: 'string', title: '剩余百分比路径' },
                usedPercent: { type: 'string', title: '已用百分比路径', description: '取值 0-100' },
                usedRatio: { type: 'string', title: '已用比例路径', description: '取值 0-1，例如 used_ratio' },
                resetAt: { type: 'string', title: '重置时间路径' },
                resetInMs: { type: 'string', title: '距重置毫秒路径' },
              },
            },
          },
        },
      },
    },
  },
}

export const inject = ['rpc', 'credentials']

export async function apply(ctx: Context, config: Config): Promise<void> {
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const credentials = ctx.require<CredentialStore>('credentials')
  const providers = (config.providers ?? []).filter((item) => item && item.id && item.url)
  const timeoutMs = config.timeoutMs ?? 15000
  const cacheSeconds = config.cacheSeconds ?? 60

  const cache = new Map<string, { at: number; result: UsageResult }>()

  const query = async (refresh: boolean): Promise<UsageSnapshot> => {
    const now = Date.now()
    const items = await Promise.all(providers.map(async (provider) => {
      const cached = cache.get(provider.id)
      if (!refresh && cached && now - cached.at < cacheSeconds * 1000) return cached.result
      const result = await fetchProvider(provider, credentials, timeoutMs)
      cache.set(provider.id, { at: Date.now(), result })
      return result
    }))
    return { items, fetchedAt: new Date().toISOString() }
  }

  ctx.effect(() => rpc.register<{ refresh?: boolean }, UsageSnapshot>(ctx, 'query', {
    description: '查询各厂商账户余额与配额用量',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { refresh: { type: 'boolean' } },
    },
    async execute(payload) {
      if (providers.length === 0) return { items: [], fetchedAt: new Date().toISOString() }
      return query(payload?.refresh === true)
    },
  }))

  ctx.logger.info(`厂商用量查询已启用：${providers.map((item) => item.id).join(', ') || '(未配置厂商)'}`)
}

/** 单个厂商：解析凭据 → 请求 → 提取读数；任何失败都归一成可读错误，不影响其它厂商。 */
async function fetchProvider(
  provider: ProviderUsageConfig,
  credentials: CredentialStore,
  timeoutMs: number,
): Promise<UsageResult> {
  const label = provider.label?.trim() || provider.id
  const url = provider.url.replaceAll('{baseUrl}', provider.baseUrl?.trim() || '').trim()
  if (!url) return { id: provider.id, label, ok: false, error: '未配置查询地址', meters: [] }

  const auth = provider.auth ?? 'bearer'
  const key = provider.keyRef?.trim()
    ? credentials.get({ key: provider.keyRef.trim(), env: provider.keyRef.trim() })?.trim()
    : undefined
  if (auth !== 'none' && !key) {
    return { id: provider.id, label, ok: false, missingKey: true, error: '未配置凭据', meters: [] }
  }

  const headers: Record<string, string> = { accept: 'application/json', ...(provider.headers ?? {}) }
  if (auth !== 'none' && key) headers.authorization = `Bearer ${key}`

  try {
    const response = await fetch(url, {
      method: provider.method ?? 'GET',
      headers,
      ...(provider.body ? { body: provider.body } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await response.text()
    if (!response.ok) {
      return { id: provider.id, label, ok: false, error: `HTTP ${response.status}${summarize(text)}`, meters: [] }
    }
    let payload: unknown
    try {
      payload = text ? JSON.parse(text) : undefined
    } catch {
      return { id: provider.id, label, ok: false, error: '返回内容不是 JSON', meters: [] }
    }
    const meters = metersOf(provider.meters ?? [], payload)
    if (meters.length === 0) {
      return { id: provider.id, label, ok: false, error: '返回里没有匹配到读数', meters: [] }
    }
    return { id: provider.id, label, ok: true, meters }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { id: provider.id, label, ok: false, error: message, meters: [] }
  }
}

/** 从错误响应里摘一小段文字，便于界面直接显示原因。 */
function summarize(text: string): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  if (!flat) return ''
  const clipped = flat.length > 120 ? `${flat.slice(0, 120)}…` : flat
  return ` · ${clipped}`
}
