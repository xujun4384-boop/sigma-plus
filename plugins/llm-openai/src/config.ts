import type { JsonSchema, LlmModelInfo, LlmModality } from '@sigma-plus/core'

/**
 * OpenAI 兼容端点的配置。
 * 厂商差异全部落在这张 compat 表里，序列化时查表，不需要为每家写一份适配器。
 */

export type ReasoningField = 'reasoning_effort' | 'thinking' | 'none'

export interface OpenAiCompatConfig {
  /** 用 developer 角色承载 system（新规范）。 */
  developerRole?: boolean
  /** assistant 消息回传 reasoning_content（DeepSeek 等要求）。 */
  reasoningContent?: boolean
  /** 思考档位怎么传给服务端。 */
  reasoningField?: ReasoningField
  /** tool 消息需要带 name。 */
  toolResultName?: boolean
  /** 输出上限字段名。 */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'
  /** 流式响应返回 usage。 */
  includeUsage?: boolean
  /**
   * 上游只识别请求最后一条消息里的图片（历史图片会被静默丢弃）。
   * 开启后，发送前把历史带图消息的图片合并到最后一条 user 消息。
   */
  imageInLastMessageOnly?: boolean
}

export interface OpenAiModelConfig {
  id: string
  name?: string
  contextWindow?: number
  maxOutputTokens?: number
  /** 仅用于模型选择器展示的倍率（如 0.3 显示 ×0.3），不参与请求。 */
  displayMultiplier?: number
  inputModalities?: LlmModality[]
  reasoningEfforts?: string[]
  defaultReasoning?: string
  /** 该档位要并入请求体的参数；优先于路由级 compat.reasoningField。 */
  reasoningParams?: Record<string, Record<string, unknown> | null>
  /** 思考内容回传字段名（Kimi、DeepSeek 等 OpenAI 兼容端点均为 reasoning_content）。 */
  reasoningHistoryField?: string
  /** 该模型的输出上限字段名，覆盖路由级设置。 */
  maxTokensField?: 'max_tokens' | 'max_completion_tokens'
}

/** 预置服务的定义（presets.data.ts 由脚本从 Sigma / dsh 目录生成）。 */
export interface OpenAiPresetDefinition {
  id: string
  name: string
  description: string
  baseUrl: string
  apiKeyEnv: string
  compat?: OpenAiCompatConfig
  models: OpenAiModelConfig[]
}

export interface OpenAiRouteConfig {
  providerId: string
  name?: string
  baseUrl: string
  /** 环境变量 / .env 里的变量名。 */
  apiKeyEnv?: string
  /** 托管凭据仓库里的键名。 */
  apiKeyKey?: string
  headers?: Record<string, string>
  models: OpenAiModelConfig[]
  defaultModel?: string
  defaultContextWindow?: number
  defaultMaxOutputTokens?: number
  /** 请求没指定档位时用这个。 */
  reasoning?: string
  compat?: OpenAiCompatConfig
}

export interface OpenAiConfig {
  routes: OpenAiRouteConfig[]
}

const MODEL_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', title: '模型 ID', description: '发给服务端的 model 字段' },
    name: { type: 'string', title: '显示名' },
    contextWindow: { type: 'integer', minimum: 1, title: '上下文窗口', description: '留空用服务端点的默认值' },
    maxOutputTokens: { type: 'integer', minimum: 1, title: '输出上限' },
    displayMultiplier: {
      type: 'number',
      minimum: 0,
      title: '显示倍率',
      description: '仅用于模型选择器展示，例如 0.3 显示为 ×0.3；0 表示免费',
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
      description: '只勾选该模型真实支持的档位；聊天里只能选这些值，未列出的档位会被拒绝',
    },
    defaultReasoning: {
      type: 'string',
      title: '默认思考档位',
      format: 'reasoning-level',
      description: '留空则取已选档位里的第一个',
    },
    maxTokensField: {
      type: 'string',
      title: '输出上限字段名',
      enum: ['max_tokens', 'max_completion_tokens'],
      description: '留空按路由的设置',
    },
    reasoningHistoryField: {
      type: 'string',
      title: '思考回传字段名',
      description: '留空按路由 compat 决定；Kimi 用 thinking，DeepSeek 用 reasoning_content',
    },
    reasoningParams: {
      type: 'object',
      title: '档位请求参数',
      format: 'reasoning-params',
      description: '每个思考档位要并入请求体的参数，例如 {"reasoning_effort":"high"} 或 {"thinking":{"type":"disabled"}}；'
        + '留空则按路由的思考字段回退',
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
      description: '每个条目是一个 OpenAI 兼容服务端点（OpenAI / DeepSeek / Kimi / Qwen / vLLM 等）',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['providerId', 'baseUrl', 'models'],
        properties: {
          providerId: { type: 'string', title: '路由 ID', description: '请求里用它选服务，例如 deepseek' },
          name: { type: 'string', title: '显示名' },
          baseUrl: { type: 'string', title: '接口基址', description: '例如 https://api.deepseek.com/v1' },
          apiKeyEnv: { type: 'string', title: '凭据环境变量', description: '环境变量或 .env 里的变量名' },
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
            default: 128000,
            title: '默认上下文窗口',
            description: '未收录模型（临时填了新模型名）时的窗口兜底',
          },
          defaultMaxOutputTokens: {
            type: 'integer',
            minimum: 1,
            default: 4096,
            title: '默认输出上限',
          },
          reasoning: {
            type: 'string',
            title: '默认思考档位',
            format: 'reasoning-level',
            description: '请求没指定档位时用这个',
          },
          compat: {
            type: 'object',
            title: '协议差异开关',
            additionalProperties: false,
            properties: {
              developerRole: { type: 'boolean', title: 'system 走 developer 角色', default: false },
              reasoningContent: { type: 'boolean', title: '回传 reasoning_content', default: false },
              reasoningField: {
                type: 'string',
                title: '思考参数写法',
                enum: ['reasoning_effort', 'thinking', 'none'],
                default: 'reasoning_effort',
              },
              toolResultName: { type: 'boolean', title: '工具结果带 name', default: false },
              maxTokensField: {
                type: 'string',
                title: '输出上限字段名',
                enum: ['max_tokens', 'max_completion_tokens'],
                default: 'max_tokens',
              },
              includeUsage: { type: 'boolean', title: '流式返回用量', default: true },
              imageInLastMessageOnly: {
                type: 'boolean',
                title: '图片只认最后一条消息',
                default: false,
                description: '部分上游只识别请求最后一条消息里的图片；开启后会把历史图片合并到最后一条 user 消息',
              },
            },
          },
        },
      },
    },
  },
}

export interface ResolvedRoute extends OpenAiRouteConfig {
  defaultContextWindow: number
  defaultMaxOutputTokens: number
  compat: Required<OpenAiCompatConfig>
}

/**
 * 补齐默认值并做跨字段校验。写入侧严格（保存时由 schema 校验拦住），
 * 读取侧宽松：单条路由填错只跳过它并给出提示，不让整个内核起不来。
 */
export function resolveRoutes(
  config: OpenAiConfig,
  onIssue?: (message: string) => void,
): ResolvedRoute[] {
  const routes = Array.isArray(config.routes) ? config.routes : []
  const seen = new Set<string>()
  const resolved: ResolvedRoute[] = []

  for (const route of routes) {
    const skip = (reason: string): void => {
      onIssue?.(`跳过路由 ${route?.providerId || '(未命名)'}：${reason}`)
    }
    if (!route || typeof route !== 'object') {
      skip('条目不是对象')
      continue
    }
    // 配置来自界面输入，粘贴时常带首尾空白。统一在这里归一化：
    // 否则 baseUrl 里的空格会拼出非法 URL，模型 ID 也会因为多一个空格而 404。
    const providerId = typeof route.providerId === 'string' ? route.providerId.trim() : ''
    const baseUrl = typeof route.baseUrl === 'string' ? route.baseUrl.trim() : ''
    const defaultModel = typeof route.defaultModel === 'string' ? route.defaultModel.trim() : ''
    if (!providerId) {
      skip('缺少路由 ID')
      continue
    }
    if (seen.has(providerId)) {
      skip('路由 ID 重复')
      continue
    }
    if (!baseUrl) {
      skip('缺少接口基址')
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
      baseUrl,
      ...(defaultModel ? { defaultModel } : {}),
      ...(route.apiKeyEnv ? { apiKeyEnv: route.apiKeyEnv.trim() } : {}),
      ...(route.apiKeyKey ? { apiKeyKey: route.apiKeyKey.trim() } : {}),
      models,
      defaultContextWindow: route.defaultContextWindow ?? 128000,
      defaultMaxOutputTokens: route.defaultMaxOutputTokens ?? 4096,
      compat: {
        developerRole: route.compat?.developerRole ?? false,
        reasoningContent: route.compat?.reasoningContent ?? false,
        reasoningField: route.compat?.reasoningField ?? 'reasoning_effort',
        toolResultName: route.compat?.toolResultName ?? false,
        maxTokensField: route.compat?.maxTokensField ?? 'max_tokens',
        includeUsage: route.compat?.includeUsage ?? true,
        imageInLastMessageOnly: route.compat?.imageInLastMessageOnly ?? false,
      },
    })
  }

  return resolved
}

export function modelInfoOf(route: ResolvedRoute, model: OpenAiModelConfig): LlmModelInfo {
  return {
    provider: route.providerId,
    ...(route.name ? { providerName: route.name } : {}),
    id: model.id,
    ...(model.name ? { name: model.name } : {}),
    contextWindow: model.contextWindow ?? route.defaultContextWindow,
    maxOutputTokens: model.maxOutputTokens ?? route.defaultMaxOutputTokens,
    ...(typeof model.displayMultiplier === 'number'
      && Number.isFinite(model.displayMultiplier)
      && model.displayMultiplier >= 0
      ? { displayMultiplier: model.displayMultiplier }
      : {}),
    inputModalities: model.inputModalities ?? ['text'],
    ...(model.reasoningEfforts && model.reasoningEfforts.length > 0
      ? { reasoningEfforts: model.reasoningEfforts }
      : {}),
    ...(model.defaultReasoning ? { defaultReasoning: model.defaultReasoning } : {}),
  }
}
