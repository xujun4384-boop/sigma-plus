import type { AgentPreset, AgentPresetInput, AgentPresetState } from '@sigma-plus/core'

export interface NormalizedPresets {
  state: AgentPresetState
  /** 被丢弃或修正的条目说明；由调用方写进日志。 */
  warnings: string[]
}

/**
 * 归一化一份预置智能体草稿。
 *
 * 这是全量替换语义：调用方给什么就是全部内容，因此 id 必须唯一、非空；
 * 空的或写错的条目丢掉并留痕，而不是让它们悄悄占着一个引用名。
 */
export function normalizeAgentPresets(input: AgentPresetInput | unknown): NormalizedPresets {
  const warnings: string[] = []
  const source: AgentPresetInput = typeof input === 'object' && input !== null && !Array.isArray(input)
    ? input as AgentPresetInput
    : {}

  if (source.agents !== undefined && !Array.isArray(source.agents)) {
    throw new Error('agents 必须是数组')
  }
  const rows = Array.isArray(source.agents) ? source.agents : []

  const seen = new Set<string>()
  const agents: AgentPreset[] = []
  for (const row of rows) {
    if (typeof row !== 'object' || row === null || Array.isArray(row)) {
      warnings.push('预置智能体条目不是对象，已忽略')
      continue
    }
    const record = row as Record<string, unknown>
    const id = text(record.id)
    if (!id) {
      warnings.push('预置智能体缺少 id，已忽略')
      continue
    }
    if (seen.has(id)) {
      warnings.push(`预置智能体 id 重复：${id}；保留先定义的那条`)
      continue
    }
    seen.add(id)

    const name = text(record.name)
    const description = text(record.description)
    const system = text(record.system)
    const tools = stringList(record.tools)
    const provider = text(record.provider)
    const model = text(record.model)
    const reasoning = text(record.reasoning)
    const maxIterations = positiveInt(record.maxIterations)
    agents.push({
      id,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      ...(system ? { system } : {}),
      ...(tools ? { tools } : {}),
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(maxIterations === undefined ? {} : { maxIterations }),
    })
  }

  const defaultAgent = text(source.defaultAgent)
  const validDefault = defaultAgent !== undefined && seen.has(defaultAgent)
  if (defaultAgent !== undefined && !validDefault) {
    warnings.push(`默认智能体不存在：${defaultAgent}；已忽略`)
  }
  return {
    state: { agents, ...(validDefault ? { defaultAgent } : {}) },
    warnings,
  }
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item !== '')
  const unique = [...new Set(items)]
  return unique.length > 0 ? unique : undefined
}

function positiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1
    ? Math.trunc(value)
    : undefined
}
