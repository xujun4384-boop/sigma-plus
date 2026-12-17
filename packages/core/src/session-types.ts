import type { LlmMessage } from './llm.ts'
export interface SessionMeta {
  id?: string
  cwd: string
  model?: string
  title?: string
  /** 由子代理创建时写入：直接父会话 id，用于层级与列表过滤。 */
  parentSessionId?: string
  /** 委派深度：顶层会话省略，直接子代理为 1。 */
  depth?: number
  [key: string]: unknown
}

/** 会话事件：模型能看到的一切都必须能从这里重建。 */
export interface SessionEvent {
  seq: number
  ts: string
  sessionId: string
  type: string
  data: unknown
}

export interface SessionEventTypes {
  meta: 'session/meta'
  turnStart: 'turn/start'
  message: 'message'
  toolStart: 'tool/start'
  toolProgress: 'tool/progress'
  toolResult: 'tool/result'
  retry: 'llm/retry'
  compaction: 'compaction'
  /** 压缩事务的起点：压缩开始（可能耗时一次 LLM 调用），界面据此显示「正在压缩」。 */
  compactionStart: 'compaction/start'
  /** 压缩事务的终点：compacted=false 表示这次检查后没有压缩。 */
  compactionEnd: 'compaction/end'
  turnEnd: 'turn/end'
  error: 'error'
}

export const SESSION_EVENT: SessionEventTypes = {
  meta: 'session/meta',
  turnStart: 'turn/start',
  message: 'message',
  toolStart: 'tool/start',
  toolProgress: 'tool/progress',
  toolResult: 'tool/result',
  retry: 'llm/retry',
  compaction: 'compaction',
  compactionStart: 'compaction/start',
  compactionEnd: 'compaction/end',
  turnEnd: 'turn/end',
  error: 'error',
}

/** 压缩后替代旧历史的摘要消息，固定在正文最前面，便于人眼和模型识别。 */
export const COMPACTION_PREFIX = '[对话摘要] 更早的内容已压缩为下面的摘要：'

export function compactionMessage(summary: string): LlmMessage {
  // 摘要本来就是「宿主给模型看的」消息：标来源，聊天区与消息计数都会把它排除，
  // 否则回放历史时它会被当成用户的新输入，连带被压缩掉的历史一起显示出来。
  return { role: 'user', content: `${COMPACTION_PREFIX}\n${summary.trim()}`, source: { kind: 'compaction' } }
}

/**
 * 把历史折叠成「system + 摘要 + 尾部 N 条」。
 * loop 与 replayMessages 共用这一个函数，保证压缩后模型看到的就是日志能重建的。
 */
export function applyCompaction(
  messages: readonly LlmMessage[],
  change: { summary: string; keepCount: number },
): LlmMessage[] {
  const system = messages.filter((message) => message.role === 'system')
  const body = messages.filter((message) => message.role !== 'system')
  const keep = Math.max(0, Math.min(Math.trunc(change.keepCount), body.length))
  const tail = keep > 0 ? body.slice(body.length - keep) : []

  // 尾巴不能从工具结果开始：它的调用已经被摘要掉，留着就是悬空引用。
  while (tail.length > 0 && tail[0]?.role === 'tool') tail.shift()

  return [...system, compactionMessage(change.summary), ...tail]
}

/** 从事件流重建模型消息，保证"模型可见 ⟺ 已记录"。 */
export function replayMessages(events: readonly SessionEvent[]): LlmMessage[] {
  const messages: LlmMessage[] = []
  for (const event of events) {
    if (event.type === SESSION_EVENT.message) {
      const data = event.data as { message?: LlmMessage } | undefined
      if (data?.message) messages.push(data.message)
      continue
    }
    if (event.type !== SESSION_EVENT.compaction) continue

    const data = event.data as { summary?: unknown; keepCount?: unknown } | undefined
    if (typeof data?.summary !== 'string') continue
    const keepCount = typeof data.keepCount === 'number' ? data.keepCount : 0
    messages.splice(0, messages.length, ...applyCompaction(messages, { summary: data.summary, keepCount }))
  }
  return messages
}

export type SessionMessage = LlmMessage & { timestamp?: string }

/**
 * 会话界面专用的回放：保留模型消息原样，只在界面副本上附加事件时间。
 * 不把 timestamp 写进 LlmMessage，避免它随后被当成模型协议字段继续传递。
 */
export function replaySessionMessages(events: readonly SessionEvent[]): SessionMessage[] {
  const messages: SessionMessage[] = []
  for (const event of events) {
    if (event.type === SESSION_EVENT.message) {
      const data = event.data as { message?: LlmMessage } | undefined
      if (data?.message) messages.push({ ...data.message, timestamp: event.ts })
      continue
    }
    if (event.type !== SESSION_EVENT.compaction) continue

    const data = event.data as { summary?: unknown; keepCount?: unknown } | undefined
    if (typeof data?.summary !== 'string') continue
    const keepCount = typeof data.keepCount === 'number' ? data.keepCount : 0
    const compacted = applyCompaction(messages, { summary: data.summary, keepCount })
    messages.splice(0, messages.length, ...compacted.map((message) => (
      message.source?.kind === 'compaction' ? { ...message, timestamp: event.ts } : message
    )))
  }
  return messages
}

/** 早期版本的后台命令回执没有 source 标记，按固定前缀识别，不能算成用户输入。 */
const LEGACY_HOST_NOTICE = /^\s*\[(?:后台命令已结束|命令已结束)\]/u

/** 这条用户消息是不是宿主注入的（只给模型看，不属于对话）。 */
function isHostInjected(message: LlmMessage): boolean {
  if (message.source?.kind !== undefined) return true
  if (message.role !== 'user' || typeof message.content !== 'string') return false
  return LEGACY_HOST_NOTICE.test(message.content)
}

/**
 * 对话轮数：一条用户输入就是一轮。
 *
 * 不能数消息条数，也不能数助手的可见回复：一轮任务里模型会先输出几段过程旁白、
 * 再调工具、最后才给结论，按条数算会把一轮放大成十几条。
 * 系统提示、工具结果、宿主注入的上下文同样不属于对话内容。
 */
export function countConversationTurns(messages: readonly LlmMessage[]): number {
  let turns = 0
  for (const message of messages) {
    if (message.role !== 'user') continue
    if (isHostInjected(message)) continue
    turns += 1
  }
  return turns
}
