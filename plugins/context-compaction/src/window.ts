import { estimateMessageTokens, type LlmMessage } from '@sigma-plus/core'

/**
 * 保留窗口：决定「尾部留多少条」，并保证留下的是一个结构合法的后缀。
 *
 * 两条硬约束（都由这里兜住，不依赖 core 的事后修补）：
 * 1. 后缀不能从工具结果开始——它的调用已被折叠进摘要，留着就是悬空引用；
 * 2. 后缀不能切断「助手工具调用 → 工具结果」的配对。
 */

/** 去掉 system 之后、真正参与折叠计算的正文（与 core 的 applyCompaction 同一口径）。 */
export function bodyMessages(messages: readonly LlmMessage[]): LlmMessage[] {
  return messages.filter((message) => message.role !== 'system')
}

/**
 * 从尾部往前累计，直到够 retainTokens；边界落在工具结果上时向前扩到它的调用方。
 * 返回的是「正文里保留多少条」。
 */
export function selectKeepCount(messages: readonly LlmMessage[], retainTokens: number): number {
  const body = bodyMessages(messages)
  if (body.length === 0) return 0

  let total = 0
  let count = 0
  for (let index = body.length - 1; index >= 0; index -= 1) {
    const message = body[index]
    if (!message) break
    total += estimateMessageTokens(message)
    count += 1
    // 至少保留一条：retainTokens 为 0 也留最后一条，避免整段历史都变成摘要。
    if (total >= retainTokens) break
  }

  // 边界落在工具结果上：把它的调用方（助手消息）一起留下来。
  while (count < body.length && body[body.length - count]?.role === 'tool') count += 1
  return count
}

/** 折叠掉的正文（保留窗口之前的全部消息）。 */
export function foldedMessages(messages: readonly LlmMessage[], keepCount: number): LlmMessage[] {
  const body = bodyMessages(messages)
  const keep = Math.max(0, Math.min(Math.trunc(keepCount), body.length))
  return keep === 0 ? body : body.slice(0, body.length - keep)
}

/** 统计悬空的工具结果：它的工具调用不在这段消息里。用于压缩结果的体检。 */
export function countOrphanToolResults(messages: readonly LlmMessage[]): number {
  const known = new Set<string>()
  let orphans = 0
  for (const message of messages) {
    if (message.role === 'assistant') {
      for (const block of message.content) {
        if (block.type === 'toolCall') known.add(block.id)
      }
      continue
    }
    if (message.role === 'tool' && !known.has(message.toolCallId)) orphans += 1
  }
  return orphans
}

/** 统计没有结果的工具调用（中途取消/崩溃会留下这种尾巴）。 */
export function countDanglingToolCalls(messages: readonly LlmMessage[]): number {
  const answered = new Set<string>()
  for (const message of messages) {
    if (message.role === 'tool') answered.add(message.toolCallId)
  }
  let dangling = 0
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    for (const block of message.content) {
      if (block.type === 'toolCall' && !answered.has(block.id)) dangling += 1
    }
  }
  return dangling
}

/**
 * 清掉开头的悬空工具结果（core 的 applyCompaction 也会做同样的清理）。
 * 这里再兜一次：摘要结果落盘后由我们自己的校验确认，不把结构问题留给下一次请求。
 */
export function repairToolPairing(messages: readonly LlmMessage[]): LlmMessage[] {
  let start = 0
  while (start < messages.length && messages[start]?.role === 'tool') start += 1
  return start === 0 ? [...messages] : messages.slice(start)
}
