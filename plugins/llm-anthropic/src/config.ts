import type { JsonSchema, LlmModelInfo, LlmModality } from '@sigma-plus/core'

/**
 * Anthropic Messages 协议的配置。
 * 与 OpenAI 系最大的差异在 thinking 块：思考内容要带签名原样回传，
 * 且思考预算是显式 token 数，必须由配置给出（不猜默认值）。
 */

export interface AnthropicModelConfig {
  id: string
  name?: string
  contextWindow?: number
  maxOutputTokens?: number
  inputModalities?: LlmModality[]
  reasoningEfforts?: string[]
  defaultReasoning?: string
  /** 该档位要并入请求体的参数；有值时不再按预算拼 thinking。 */
  reasoningParams?: Record<string, Record<string, unknown> | null>
}

/** 预置服务的定义（presets.data.ts 由脚本从 Sigma 目录生成）。 */
export interface AnthropicPresetDefinition {
  id: string
  name: string
  description: string
  baseUrl: string
  apiKeyEnv: string
  thinkingBudgets?: Record<string, number>
  models: AnthropicModelConfig[]
}

export interface AnthropicRouteConfig {
  providerId: string
  name?: string
  baseUrl?: string
  apiVersion?: string
  apiKeyEnv?: string
  apiKeyKey?: string
  headers?: Record<string, string>
  models: AnthropicModelConfig[]
  defaultModel?: string
  defaultContextWindow?: number
  defaultMaxOutputTokens?: number
  /** 档位 id → thinking.budget_tokens。 */
  thinkingBudgets?: Record<string, number>
  reasoning?: string
}

export interface AnthropicConfig {
  routes: AnthropicRouteConfig[]
}

const MODEL_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', title: '模型 ID', description: '发给服务端的 model 字段' },
    name: { type: 'string', title: '显示名' },
    contextWindow: { type: 'integer', minimum: 1, title: '上下文窗口' },
    maxOutputTokens: {
      type: 'integer',
      minimum: 1,
      title: '输出上限',
      description: 'Messages 接口必填；留空用服务端点的默认值',
    },
    inputModalities: {
      type: 'array',
      title: '输入模态',
      items: { type: 'string', enum: ['text', 'image'] },
    },
    reasoningEfforts: {
      type: 'array',
      title: '思考档位',
      format: 'reasoning-efforts',
      items: { type: 'string' },
      description: '预设会带出每档的请求参数；自定义时可留空，改为在服务端点的思考预算里给 token 数',
    },
    defaultReasoning: {
      type: 'string',
      title: '默认思考档位',
      format: 'reasoning-level',
      description: '留空则取已选档位里的第一个',
    },
    reasoningParams: {
      type: 'object',
      title: '档位请求参数',
      format: 'reasoning-params',
      description: '每个思考档位要并入请求体的参数，例如 {"thinking":{"type":"enabled","budget_tokens":8192}}；'
        + '留空则回退到服务端点的思考预算（thinkingBudgets）',
      additionalProperties: { type: ['object', 'null'], additionalProperties: true },
    },
  },
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    routes: {
      type: 'array',
      default: [],
      title: '服务端点',
      description: '每个条目是一个 Anthropic Messages 服务端点',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['providerId', 'models'],
        properties: {
          providerId: { type: 'string', title: '路由 ID', description: '请求里用它选服务，例如 claude' },
          name: { type: 'string', title: '显示名' },
          baseUrl: {
            type: 'string',
            default: 'https://api.anthropic.com/v1',
            title: '接口基址',
            description: 'Messages 接口基址',
          },
          apiVersion: { type: 'string', default: '2023-06-01', title: 'anthropic-version 头' },
          apiKeyEnv: {
            type: 'string',
            default: 'ANTHROPIC_API_KEY',
            title: '凭据环境变量',
            description: '环境变量或 .env 里的变量名',
          },
          apiKeyKey: { type: 'string', title: '托管凭据名', description: '托管仓库里的键名（与上一项二选一）' },
          headers: {
            type: 'object',
            title: '额外请求头',
            additionalProperties: { type: 'string' },
          },
          models: {
            type: 'array',
            title: '模型列表',
            minItems: 1,
            items: MODEL_SCHEMA,
            description: '至少添加一个模型；窗口与思考档位都按模型声明',
          },
          defaultModel: { type: 'string', title: '默认模型', description: '留空取模型列表第一个' },
          defaultContextWindow: {
            type: 'integer',
            minimum: 1,
            default: 200000,
            title: '默认上下文窗口',
            description: '未收录模型（临时填了新模型名）时的窗口兜底',
          },
          defaultMaxOutputTokens: {
            type: 'integer',
            minimum: 1,
            default: 8192,
            title: '默认输出上限',
          },
          thinkingBudgets: {
            type: 'object',
            title: '思考预算（档位 → tokens）',
            additionalProperties: { type: 'integer', minimum: 1024 },
            description: '启用思考时每个档位都要给出预算，例如 high: 8192',
          },
          reasoning: {
            type: 'string',
            title: '默认思考档位',
            format: 'reasoning-level',
            description: '请求没指定档位时用这个',
          },
        },
      },
    },
  },
}

export interface ResolvedAnthropicRoute extends AnthropicRouteConfig {
  baseUrl: string
  apiVersion: string
  defaultContextWindow: number
  defaultMaxOutputTokens: number
}

/** 写入侧严格校验、读取侧宽松：单条路由填错只跳过它并提示。 */
export function resolveRoutes(
  config: AnthropicConfig,
  onIssue?: (message: string) => void,
): ResolvedAnthropicRoute[] {
  const routes = Array.isArray(config.routes) ? config.routes : []
  const seen = new Set<string>()
  const resolved: ResolvedAnthropicRoute[] = []

  for (const route of routes) {
    const skip = (reason: string): void => {
      onIssue?.(`跳过路由 ${route?.providerId || '(未命名)'}：${reason}`)
    }
    if (!route || typeof route !== 'object') {
      skip('条目不是对象')
      continue
    }
    // 与 OpenAI 兼容路由一致：粘贴带进来的首尾空白在这里统一清掉。
    const providerId = typeof route.providerId === 'string' ? route.providerId.trim() : ''
    const baseUrl = typeof route.baseUrl === 'string' && route.baseUrl.trim() !== ''
      ? route.baseUrl.trim()
      : 'https://api.anthropic.com/v1'
    const apiVersion = typeof route.apiVersion === 'string' && route.apiVersion.trim() !== ''
      ? route.apiVersion.trim()
      : '2023-06-01'
    const defaultModel = typeof route.defaultModel === 'string' ? route.defaultModel.trim() : ''
    if (!providerId) {
      skip('缺少路由 ID')
      continue
    }
    if (seen.has(providerId)) {
      skip('路由 ID 重复')
      continue
    }
    const models = Array.isArray(route.models)
      ? route.models
        .filter((model) => model && typeof model.id === 'string' && model.id.trim() !== '')
        .map((model) => ({ ...model, id: model.id.trim(), ...(model.name ? { name: model.name.trim() } : {}) }))
      : []
    if (models.length === 0) {
      skip('没有填模型 ID')
      continue
    }
    if (defaultModel && !models.some((model) => model.id === defaultModel)) {
      skip(`默认模型 ${defaultModel} 不在模型列表里`)
      continue
    }

    seen.add(providerId)
    resolved.push({
      ...route,
      providerId,
      models,
      baseUrl,
      apiVersion,
      ...(defaultModel ? { defaultModel } : {}),
      ...(route.apiKeyEnv ? { apiKeyEnv: route.apiKeyEnv.trim() } : {}),
      ...(route.apiKeyKey ? { apiKeyKey: route.apiKeyKey.trim() } : {}),
      defaultContextWindow: route.defaultContextWindow ?? 200000,
      defaultMaxOutputTokens: route.defaultMaxOutputTokens ?? 8192,
    })
  }

  return resolved
}

export function modelInfoOf(route: ResolvedAnthropicRoute, model: AnthropicModelConfig): LlmModelInfo {
  return {
    provider: route.providerId,
    ...(route.name ? { providerName: route.name } : {}),
    id: model.id,
    ...(model.name ? { name: model.name } : {}),
    contextWindow: model.contextWindow ?? route.defaultContextWindow,
    maxOutputTokens: model.maxOutputTokens ?? route.defaultMaxOutputTokens,
    inputModalities: model.inputModalities ?? ['text'],
    ...(model.reasoningEfforts && model.reasoningEfforts.length > 0
      ? { reasoningEfforts: model.reasoningEfforts }
      : {}),
    ...(model.defaultReasoning ? { defaultReasoning: model.defaultReasoning } : {}),
  }
}
