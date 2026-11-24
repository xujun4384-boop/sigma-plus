import type { LlmProviderPreset } from '@sigma-plus/core'
import type { OpenAiPresetDefinition } from './config.ts'
import { OPENAI_PRESETS } from './presets.data.ts'

/**
 * 预置的 OpenAI 兼容服务目录。
 *
 * 数据来自 scripts 生成的 presets.data.ts（Sigma 的 model_presets.py + dsh 的 pi-ai 目录），
 * 这里只负责把它转成内核认识的形态；模型下线或改名时用户仍可在设置里改。
 */
export const PRESETS: readonly OpenAiPresetDefinition[] = OPENAI_PRESETS

export function buildPresets(pluginId: string): LlmProviderPreset[] {
  return PRESETS.map((preset) => ({
    pluginId,
    protocol: 'openai',
    id: preset.id,
    name: preset.name,
    description: preset.description,
    route: {
      providerId: preset.id,
      name: preset.name,
      baseUrl: preset.baseUrl,
      apiKeyEnv: preset.apiKeyEnv,
      ...(preset.compat ? { compat: { ...preset.compat } } : {}),
      models: preset.models.map((model) => ({ ...model })),
    },
  }))
}
