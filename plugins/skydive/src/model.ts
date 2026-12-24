/**
 * 把 Sigma 里已配置的模型路由映射成 MiniSkydive 的 `/v1/config` 负载。
 *
 * MiniSkydive 自身不保存 Key：我们复用 llm-openai 插件里的 provider 路由
 * （baseUrl / apiKeyEnv / apiKeyKey）以及内核凭据仓库，避免让用户重复填写。
 */

export interface SkydiveModelSelection {
  provider?: string
  model?: string
  reasoning?: string
}

export interface SigmaOpenAiRoute {
  providerId?: string
  baseUrl?: string
  apiKeyEnv?: string
  apiKeyKey?: string
  models?: Array<{
    id?: string
    name?: string
    inputModalities?: string[]
  }>
}

export interface CredentialLookup {
  (ref: { key?: string; env?: string }): string | undefined
}

export interface SkydiveModelRoute {
  dialect: 'deepseek'
  url: string
  model: string
  token: string
  provider: string
  reasoning?: string
}

export type ResolveModelResult =
  | { ok: true; route: SkydiveModelRoute }
  | { ok: false; error: string }

/** provider 的 baseUrl 补成 OpenAI 兼容的 /v1 基址；已有 /v1 结尾就保持原样。 */
export function normalizeOpenAiBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, '')
  if (!trimmed) return ''
  return /\/v1$/u.test(trimmed) ? trimmed : `${trimmed}/v1`
}

export function resolveSkydiveModelRoute(
  routes: readonly SigmaOpenAiRoute[],
  selection: SkydiveModelSelection,
  credential: CredentialLookup,
): ResolveModelResult {
  const provider = selection.provider?.trim() ?? ''
  const model = selection.model?.trim() ?? ''
  if (!provider || !model) {
    return { ok: false, error: '未选择 Skydive 使用的模型（请在 Skydive 控制页选择 provider 与 model）' }
  }
  const route = routes.find((item) => typeof item?.providerId === 'string' && item.providerId.trim() === provider)
  if (!route) {
    return { ok: false, error: `Sigma 的模型配置里没有 provider=${provider}（请先在「模型」页配置该服务）` }
  }
  const baseUrl = typeof route.baseUrl === 'string' ? route.baseUrl.trim() : ''
  if (!baseUrl) {
    return { ok: false, error: `provider=${provider} 缺少接口基址 baseUrl` }
  }
  const info = (route.models ?? []).find((item) => typeof item?.id === 'string' && item.id.trim() === model)
  if (!info) {
    return { ok: false, error: `provider=${provider} 下未找到模型 ${model}` }
  }
  if (Array.isArray(info.inputModalities) && !info.inputModalities.includes('image')) {
    return { ok: false, error: `模型 ${provider}/${model} 不支持图片输入，MiniSkydive 需要视觉模型` }
  }
  // apiKeyKey 指向托管凭据仓库里的键；只配了 apiKeyEnv 的路由（如 minimax-openai）
  // 在「模型」页填的 Key 同样落在托管仓库的 values[apiKeyEnv] 下，所以两者都要传。
  const key = route.apiKeyKey?.trim() || route.apiKeyEnv?.trim() || ''
  const ref = {
    ...(key ? { key } : {}),
    ...(route.apiKeyEnv?.trim() ? { env: route.apiKeyEnv.trim() } : {}),
  }
  const token = Object.keys(ref).length > 0 ? credential(ref) : undefined
  if (!token) {
    return {
      ok: false,
      error: `provider=${provider} 缺少可用凭据${key ? `（${key}）` : ''}，请在「模型」页补全 API Key`,
    }
  }
  const reasoning = selection.reasoning?.trim()
  return {
    ok: true,
    route: {
      dialect: 'deepseek',
      url: normalizeOpenAiBaseUrl(baseUrl),
      model,
      token,
      provider,
      ...(reasoning ? { reasoning } : {}),
    },
  }
}

/** MiniSkydive POST /v1/config 的请求体（不包含内部用的 provider/reasoning 字段）。 */
export function toSkydiveConfigPayload(route: SkydiveModelRoute, options: { virtualCursor?: boolean } = {}): Record<string, unknown> {
  return {
    dialect: route.dialect,
    url: route.url,
    model: route.model,
    token: route.token,
    virtual_cursor: options.virtualCursor !== false,
    asr: { mode: 'local' },
  }
}
