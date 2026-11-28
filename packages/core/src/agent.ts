import type { LlmImagePart, LlmMessage, LlmUsage } from './llm.ts'
import type { SessionEvent } from './session-types.ts'

/**
 * 流式增量：只发给 UI，不进会话日志。
 * 会话里只记录"最终消息"，保证「模型可见 ⟺ 已记录」。
 */
export interface AgentDelta {
  kind: 'text' | 'reasoning'
  text: string
}

export interface AgentRunOptions {
  prompt: string
  /** 用户随消息附加的图片（base64），由界面或调用方提供。 */
  images?: readonly LlmImagePart[]
  provider?: string
  model?: string
  /** 思考档位 id；provider 定义可用值。 */
  reasoning?: string
  /** 只在新建会话时生效：恢复会话时沿用日志里已有的 system 消息。 */
  system?: string
  /** 工作目录；恢复会话时缺省沿用原会话记录。 */
  cwd?: string
  /** 续写这个会话而不是新建；历史从日志回放，seq 接着写。 */
  sessionId?: string
  /** 新建会话时指定 id；恢复会话时不生效。调用方需要提前拿到会话 id 时使用。 */
  newSessionId?: string
  /** 父会话 id：子代理会话据此与父级关联，宿主据此把子会话从会话列表里隐藏。 */
  parentSessionId?: string
  /** 委派深度：顶层为 0，直接子代理为 1，依此类推。 */
  depth?: number
  /** 由预置智能体创建时写入会话元数据，供回放与会话列表识别用了哪套设定。 */
  agentPreset?: string
  /** 只允许这些工具（白名单）；与 excludeTools 同时给出时先白名单再排除。 */
  includeTools?: readonly string[]
  /** 禁止这些工具。 */
  excludeTools?: readonly string[]
  signal?: AbortSignal
  maxIterations?: number
  /** 由子代理发起：需要人机交互的工具应据此拒绝。 */
  delegated?: boolean
  onEvent?: (event: SessionEvent) => void
  onDelta?: (delta: AgentDelta) => void
  /** 实时通知界面，不落会话日志；用于工具内部的子流程（不进入模型上下文）。 */
  onStream?: (type: string, data: unknown) => void
}

export type AgentStopReason = 'complete' | 'max-iterations' | 'aborted' | 'error'

export interface AgentRunResult {
  sessionId: string
  text: string
  messages: LlmMessage[]
  stopReason: AgentStopReason
  usage?: LlmUsage
  failure?: { code: string; message: string }
}

/** agent 服务契约。loop 本身是插件，UI 和 CLI 只依赖这个接口。 */
export interface Agent {
  run(options: AgentRunOptions): Promise<AgentRunResult>
}
