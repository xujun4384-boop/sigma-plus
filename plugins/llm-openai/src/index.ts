import type { Context, CredentialStore, JsonSchema, LlmRouter } from '@sigma-plus/core'
import { OpenAiAdapter } from './adapter.ts'
import { Config as ConfigSchema, resolveRoutes, type OpenAiConfig } from './config.ts'
import { buildPresets } from './presets.ts'

/**
 * OpenAI 兼容 provider：一个插件可注册多条路由（多个服务端点），
 * 并把自己的预置服务目录交给设置页一键添加。
 */
export default class OpenAiProviderPlugin {
  static inject = ['llm', 'credentials']
  static Config: JsonSchema = ConfigSchema

  constructor(ctx: Context, config: OpenAiConfig) {
    const llm = ctx.require<LlmRouter>('llm')
    const credentials = ctx.require<CredentialStore>('credentials')

    // 预置目录与已配置路由无关：没有任何路由时，它正是用户添加第一条路由的入口。
    if (ctx.pluginId) {
      const presets = buildPresets(ctx.pluginId)
      ctx.effect(() => llm.registerPresets(presets))
    } else {
      ctx.logger.warn('llm-openai 缺少插件 id，跳过预置服务目录')
    }

    const routes = resolveRoutes(config, (message) => ctx.logger.warn(message))
    if (routes.length === 0) {
      ctx.logger.info('llm-openai 尚未配置服务端点，可在设置 → 模型里添加')
      return
    }
    for (const route of routes) {
      const adapter = new OpenAiAdapter(route, credentials)
      ctx.effect(() => llm.register(adapter))
    }
    ctx.logger.info(
      `已注册 ${routes.length} 条 OpenAI 兼容路由: ${routes.map((route) => route.providerId).join(', ')}`,
    )
  }
}
