import { SESSION_EVENT, type SessionEvent } from '@sigma-plus/core'

/** 用户附件引用是模型协议，不是用户实际输入；正文与聊天窗口保持同一拆分规则。 */
const ATTACHMENT_PROMPT_PREFIX = '以下文件已附加到本轮对话，请先用 read 工具读取：'

/** 早期版本的后台命令回执没写 source，只能按前缀兜底：它们同样不是用户输入。 */
export const LEGACY_SHELL_NOTICE = /^\s*\[(?:后台命令已结束|命令已结束)\]/u

/** 列表标题：压成一行并截断，避免长提示词把列表撑变形。 */
export function clipTitle(text: string, max = 60): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** 去掉附件引用前缀，只留用户真正写的那句。 */
export function userSearchText(text: string): string {
  if (!text.startsWith(ATTACHMENT_PROMPT_PREFIX)) return text
  const lines = text.slice(ATTACHMENT_PROMPT_PREFIX.length).replace(/^\n/u, '').split('\n')
  let index = 0
  while (lines[index]?.startsWith('- ')) index += 1
  return lines.slice(index).join('\n').trimStart()
}

interface RawMessage {
  role?: unknown
  content?: unknown
  source?: unknown
}

/**
 * 会话标题：取「第一条人类输入」。
 *
 * 必须在事件流上取，不能用 replayMessages 的结果——压缩后回放出来的第一条是
 * [对话摘要]，那样所有被压缩过的会话标题都会变成同一句，用户分不清哪个是哪个。
 *
 * 与 dsh 的 session-title 同一口径：只认事件里带 source 且 kind 为 user 的消息，
 * 宿主注入的回合预算、后台命令回执、压缩摘要一律跳过；没有 source 标记的老日志
 * 回退到前缀识别（摘要的前缀 [对话摘要] 不在兜底名单里，因此也不会被误当成标题）。
 */
export function sessionTitleFromEvents(events: readonly SessionEvent[], max = 60): string {
  for (const event of events) {
    if (event.type !== SESSION_EVENT.message) continue
    const message = (event.data as { message?: RawMessage } | undefined)?.message
    if (!message || message.role !== 'user') continue
    const source = message.source as { kind?: unknown } | undefined
    if (typeof source?.kind === 'string' && source.kind !== 'user') continue
    const text = typeof message.content === 'string' ? message.content : ''
    if (text.trim() === '') continue
    if (LEGACY_SHELL_NOTICE.test(text)) continue
    return clipTitle(userSearchText(text), max)
  }
  return ''
}
