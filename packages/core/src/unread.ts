import type { SessionEvent } from './session-types.ts'

/**
 * 未读回复数：readAt 之后结束的回合数。
 *
 * 一轮就是一条用户输入对应的回答；运行中的回合还没结束，不计入。
 * 失败/中断的回合同样会留下可见的错误提示，所以也算一次新回复。
 *
 * 电脑端与远程访问插件共用这一份口径，避免两端各自实现导致数字对不上。
 */
export function countUnreadReplies(events: readonly SessionEvent[], readAt: string | undefined): number {
  if (!readAt) return 0
  let count = 0
  for (const event of events) {
    if (event.type !== 'turn/end') continue
    // ISO 时间戳同格式，直接按字符串比较即可。
    if (event.ts > readAt) count += 1
  }
  return count
}
