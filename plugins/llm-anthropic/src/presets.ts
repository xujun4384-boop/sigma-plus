import type { LlmProviderPreset } from '@sigma-plus/core'
import type { AnthropicPresetDefinition } from './config.ts'
import { ANTHROPIC_PRESETS } from './presets.data.ts'

/** 预置的 Anthropic Messages 服务目录（数据由脚本从 Sigma 的模型目录生成）。 */
export const PRESETS: readonly AnthropicPresetDefinition[] = ANTHROPIC_PRESETS

export function buildPresets(pluginId: string): LlmProviderPreset[] {
  return PRESETS.map((preset) => ({
    pluginId,
    protocol: 'anthropic',
    id: preset.id,
    name: preset.name,
    description: preset.description,
    route: {
      providerId: preset.id,
      name: preset.name,
      baseUrl: preset.baseUrl,
      apiKeyEnv: preset.apiKeyEnv,
      ...(preset.thinkingBudgets ? { thinkingBudgets: { ...preset.thinkingBudgets } } : {}),
      models: preset.models.map((model) => ({ ...model })),
    },
  }))
}
