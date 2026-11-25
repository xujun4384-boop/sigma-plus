import { timingSafeEqual } from 'node:crypto'

/** 定长比较，避免令牌比较泄露前缀长度。 */
export function tokenMatches(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, 'utf8')
  const right = Buffer.from(actual, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}
