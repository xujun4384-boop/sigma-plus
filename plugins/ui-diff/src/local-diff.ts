import { diffLines } from 'diff'

export type LocalDiffRow = {
  kind: 'add' | 'del' | 'ctx' | 'hunk'
  oldNo: string
  newNo: string
  text: string
}

interface Segment {
  oldStart: number
  newStart: number
  rows: LocalDiffRow[]
}

/** 把行级差异转换为带两侧行号的行。 */
export function localDiffRows(before: string, after: string): LocalDiffRow[] {
  let oldNo = 1
  let newNo = 1
  const rows: LocalDiffRow[] = []
  for (const part of diffLines(before, after, {
    ignoreNewlineAtEof: true,
    stripTrailingCr: true,
  })) {
    const kind = part.added ? 'add' : part.removed ? 'del' : 'ctx'
    const lines = part.value.split('\n')
    // diffLines 保留每个 token 的行尾换行，最后一个空串不是实际行。
    if (part.value.endsWith('\n')) lines.pop()
    for (const line of lines) {
      const row: LocalDiffRow = {
        kind,
        oldNo: kind === 'add' ? '' : String(oldNo),
        newNo: kind === 'del' ? '' : String(newNo),
        text: line,
      }
      rows.push(row)
      if (kind !== 'add') oldNo += 1
      if (kind !== 'del') newNo += 1
    }
  }
  return rows
}

/** 单栏显示，保留每段改动周围三行上下文，过长的未改动部分折叠。 */
export function collapseLocalDiff(rows: readonly LocalDiffRow[], context = 3): LocalDiffRow[] {
  if (rows.length === 0) return []
  const keep = new Uint8Array(rows.length)
  for (let index = 0; index < rows.length; index += 1) {
    if (rows[index]?.kind === 'ctx') continue
    const start = Math.max(0, index - context)
    const end = Math.min(rows.length - 1, index + context)
    for (let cursor = start; cursor <= end; cursor += 1) keep[cursor] = 1
  }

  const segments: Segment[] = []
  let current: Segment | undefined
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]
    if (!row) continue
    if (keep[index]) {
      if (!current) {
        current = {
          oldStart: row.oldNo ? Number(row.oldNo) : oldNoBefore(rows, index),
          newStart: row.newNo ? Number(row.newNo) : newNoBefore(rows, index),
          rows: [],
        }
        segments.push(current)
      }
      current.rows.push(row)
      continue
    }
    current = undefined
  }

  const result: LocalDiffRow[] = []
  for (const segment of segments) {
    result.push({
      kind: 'hunk',
      oldNo: '',
      newNo: '',
      text: `@@ -${segment.oldStart} +${segment.newStart} @@`,
    })
    result.push(...segment.rows)
  }
  return result
}

function oldNoBefore(rows: readonly LocalDiffRow[], index: number): number {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const no = rows[cursor]?.oldNo
    if (no) return Number(no) + 1
  }
  return 1
}

function newNoBefore(rows: readonly LocalDiffRow[], index: number): number {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const no = rows[cursor]?.newNo
    if (no) return Number(no) + 1
  }
  return 1
}
