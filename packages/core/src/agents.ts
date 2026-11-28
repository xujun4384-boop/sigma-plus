import type { Disposable } from './disposable.ts'

/**
 * 预置智能体：一套可复用的身份与能力边界。
 *
 * 定义由 `agent-presets` 插件统一持有，消费方只依赖 `agent-presets` 服务读取；
 * 这样子代理、主对话、定时任务和手机端可以共用同一份数据，而不是各存一份。
 */
export interface AgentPreset {
  /** 模型侧与界面引用的稳定标识。 */
  id: string
  /** 显示名；省略用 id。 */
  name?: string
  /** 给模型看的职责说明。 */
  description?: string
  /** 该智能体的身份说明。 */
  system?: string
  /** 可用工具白名单；省略表示沿用调用方的默认设置。 */
  tools?: string[]
  /** 固定使用的服务与模型；省略表示沿用调用方的继承值。 */
  provider?: string
  model?: string
  reasoning?: string
  /** 单个任务的最大循环轮次。 */
  maxIterations?: number
}

/** 预置智能体集合：列表与默认项一起保存，避免两个来源各自为政。 */
export interface AgentPresetState {
  agents: AgentPreset[]
  defaultAgent?: string
}

export interface AgentPresetInput {
  agents?: unknown
  defaultAgent?: unknown
}

/**
 * `agent-presets` 服务契约：读取是同步快照，写入是整份替换并通知订阅者。
 * 实现方负责校验与持久化；消费方不需要知道数据存在哪里。
 */
export interface AgentPresetService {
  list(): readonly AgentPreset[]
  get(id: string): AgentPreset | undefined
  /** 默认智能体 id：未配置或指向不存在的条目时返回 undefined。 */
  defaultId(): string | undefined
  save(input: AgentPresetInput): Promise<AgentPresetState>
  onChange(listener: () => void): Disposable
}
