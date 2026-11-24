import type { Context, CredentialStore, JsonSchema, LlmRouter } from '@sigma-plus/core'
import { AnthropicAdapter } from './adapter.ts'
import { Config as ConfigSchema, resolveRoutes, type AnthropicConfig } from './config.ts'
import { buildPresets } from './presets.ts'

/** Anthropic Messages provider：路由与预置目录都归这个插件声明。 */
export default class AnthropicProviderPlugin {
  static inject = ['llm', 'credentials']
  static Config: JsonSchema = ConfigSchema

  constructor(ctx: Context, config: AnthropicConfig) {
    const llm = ctx.require<LlmRouter>('llm')
    const credentials = ctx.require<CredentialStore>('credentials')

    if (ctx.pluginId) {
      const presets = buildPresets(ctx.pluginId)
      ctx.effect(() => llm.registerPresets(presets))
    } else {
      ctx.logger.warn('llm-anthropic 缺少插件 id，跳过预置服务目录')
    }

    const routes = resolveRoutes(config, (message) => ctx.logger.warn(message))
    if (routes.length === 0) {
      ctx.logger.info('llm-anthropic 尚未配置服务端点，可在设置 → 模型里添加')
      return
    }
    for (const route of routes) {
      const adapter = new AnthropicAdapter(route, credentials)
      ctx.effect(() => llm.register(adapter))
    }
    ctx.logger.info(
      `已注册 ${routes.length} 条 Anthropic 路由: ${routes.map((route) => route.providerId).join(', ')}`,
    )
  }
}
