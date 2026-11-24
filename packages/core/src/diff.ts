/**
 * 行级差异统计：只算新增/删除了多少行，供界面上的「+N / -N」摘要使用。
 *
 * 先剥离公共前后缀（常见编辑只改中间一小段），再对剩余部分求 LCS；
 * 超大改动退化为整体替换，避免把界面拖慢。
 */
export interface LineDiffStats {
  added: number
  removed: number
}

/** LCS 动态规划的格子上限：超过后按整体替换统计。 */
const MAX_DIFF_CELLS = 4_000_000

/** 按行切分：统一换行符，行尾的换行不额外算一行。 */
export function splitLines(text: string): string[] {
  if (text === '') return []
  const normalized = text.replace(/\r\n?/gu, '\n')
  const body = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return body.split('\n')
}

export function diffLineStats(before: string, after: string): LineDiffStats {
  if (before === after) return { added: 0, removed: 0 }

  const left = splitLines(before)
  const right = splitLines(after)

  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1
  let endLeft = left.length
  let endRight = right.length
  while (endLeft > start && endRight > start && left[endLeft - 1] === right[endRight - 1]) {
    endLeft -= 1
    endRight -= 1
  }

  const a = left.slice(start, endLeft)
  const b = right.slice(start, endRight)
  if (a.length === 0) return { added: b.length, removed: 0 }
  if (b.length === 0) return { added: 0, removed: a.length }
  if (a.length * b.length > MAX_DIFF_CELLS) return { added: b.length, removed: a.length }

  const common = lcsLength(a, b)
  return { added: b.length - common, removed: a.length - common }
}

/** LCS 长度：只保留上一行，内存 O(较短一侧的行数)。 */
function lcsLength(left: readonly string[], right: readonly string[]): number {
  const [rows, cols] = left.length >= right.length ? [left, right] : [right, left]
  let previous = new Int32Array(cols.length + 1)
  let current = new Int32Array(cols.length + 1)
  for (let i = 1; i <= rows.length; i += 1) {
    const line = rows[i - 1]
    for (let j = 1; j <= cols.length; j += 1) {
      current[j] = line === cols[j - 1]
        ? (previous[j - 1] ?? 0) + 1
        : Math.max(previous[j] ?? 0, current[j - 1] ?? 0)
    }
    const swap = previous
    previous = current
    current = swap
    current.fill(0)
  }
  return previous[cols.length] ?? 0
}
