import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Confidence, MemoryProposal, Severity } from './domain.ts'
import { isUnder } from './scan.ts'

/**
 * 管家长期记忆：宿主级、跨工作区的结构化经验库。
 *
 * 只存结论与证据引用，不存会话原文；读取按结构化条件过滤与频次排序，
 * 不做文本打分。条目预留 text/tags/embedding 字段，将来需要向量检索不必迁移。
 */

export interface MemoryEntry {
  id: string
  kind: 'pattern' | 'session-fact' | 'pending-followup'
  scope: { workspace?: string; sessionId?: string }
  category: string
  severity: Severity
  summary: string
  evidence: string[]
  seenCount: number
  firstSeenAt: string
  lastSeenAt: string
  confidence: Confidence
  feedback: null | 'correct' | 'wrong'
  text?: string
  tags?: string[]
  embedding?: number[] | null
}

export interface MemoryOptions {
  sessionFactRetentionDays: number
  patternRetentionDays: number
  maxInjectedEntries: number
}

function normalizeKey(entry: { scope: { workspace?: string; sessionId?: string }; category: string; summary: string }): string {
  const workspace = (entry.scope.workspace ?? '').toLowerCase()
  const summary = entry.summary.replace(/\s+/gu, ' ').trim().toLowerCase()
  return `${workspace}|${entry.category}|${summary}`
}

const CONFIDENCE_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 }

export async function loadMemory(file: string): Promise<MemoryEntry[]> {
  try {
    const raw = await readFile(file, 'utf8')
    const entries: MemoryEntry[] = []
    for (const line of raw.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed = JSON.parse(trimmed) as MemoryEntry
        if (parsed && typeof parsed.id === 'string' && typeof parsed.summary === 'string') entries.push(parsed)
      } catch {
        // 单行损坏不影响其它条目。
      }
    }
    return entries
  } catch {
    return []
  }
}

export async function saveMemory(file: string, entries: readonly MemoryEntry[]): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  const body = entries.map((entry) => JSON.stringify(entry)).join('\n')
  await writeFile(file, body ? `${body}\n` : '', 'utf8')
}

/** 淘汰过期条目；pending-followup 不按时间淘汰。 */
export function pruneMemory(
  entries: readonly MemoryEntry[],
  options: MemoryOptions,
  now = Date.now(),
): MemoryEntry[] {
  const dayMs = 24 * 3600 * 1000
  return entries.filter((entry) => {
    if (entry.kind === 'pending-followup') return true
    const ts = Date.parse(entry.lastSeenAt)
    if (!Number.isFinite(ts)) return true
    const ageDays = (now - ts) / dayMs
    return entry.kind === 'session-fact'
      ? ageDays <= options.sessionFactRetentionDays
      : ageDays <= options.patternRetentionDays
  })
}

/** 读取时按结构化条件过滤、按优先级排序，交给管家注入。 */
export function selectMemoryForPrompt(
  entries: readonly MemoryEntry[],
  options: MemoryOptions,
  workspaces: readonly string[],
  sessionIds: readonly string[],
): MemoryEntry[] {
  const allowed = entries.filter((entry) => {
    const { workspace, sessionId } = entry.scope
    if (sessionId && sessionIds.includes(sessionId)) return true
    if (workspace && workspaces.some((dir) => isUnder(workspace, dir))) return true
    return false
  })
  const priority = (entry: MemoryEntry): number => (
    entry.kind === 'pending-followup' ? 3 : entry.kind === 'pattern' ? 2 : 1
  )
  return allowed
    .sort((left, right) => {
      const byPriority = priority(right) - priority(left)
      if (byPriority !== 0) return byPriority
      const bySeen = (right.seenCount ?? 1) - (left.seenCount ?? 1)
      if (bySeen !== 0) return bySeen
      return right.lastSeenAt.localeCompare(left.lastSeenAt)
    })
    .slice(0, Math.max(0, options.maxInjectedEntries))
}

/** 应用管家给出的记忆提案：同 key 合并计数，否则新增。 */
export function applyMemoryProposals(
  entries: readonly MemoryEntry[],
  proposals: readonly MemoryProposal[],
  fallbackWorkspaceBySession: ReadonlyMap<string, string>,
  now = new Date(),
): { entries: MemoryEntry[]; changed: number } {
  const next = [...entries]
  const byKey = new Map(next.map((entry) => [normalizeKey(entry), entry]))
  const timestamp = now.toISOString()
  let changed = 0

  for (const proposal of proposals) {
    if (!proposal || typeof proposal.summary !== 'string' || !proposal.summary.trim()) continue
    const kind = proposal.kind === 'pattern' || proposal.kind === 'session-fact' || proposal.kind === 'pending-followup'
      ? proposal.kind
      : 'session-fact'
    const category = typeof proposal.category === 'string' && proposal.category ? proposal.category : 'other'
    const severity: Severity = proposal.severity === 'info' || proposal.severity === 'warn' || proposal.severity === 'error'
      ? proposal.severity
      : 'warn'
    const confidence: Confidence = proposal.confidence === 'high' || proposal.confidence === 'medium' || proposal.confidence === 'low'
      ? proposal.confidence
      : 'medium'
    const evidence = Array.isArray(proposal.evidence)
      ? proposal.evidence.filter((item): item is string => typeof item === 'string').slice(0, 10)
      : []
    const workspace = typeof proposal.workspace === 'string' && proposal.workspace
      ? proposal.workspace
      : undefined
    const summary = proposal.summary.trim()
    const key = normalizeKey({ scope: { ...(workspace ? { workspace } : {}) }, category, summary })
    const existing = byKey.get(key)
    if (existing) {
      existing.seenCount = (existing.seenCount ?? 1) + 1
      existing.lastSeenAt = timestamp
      if (CONFIDENCE_RANK[confidence] > CONFIDENCE_RANK[existing.confidence]) existing.confidence = confidence
      existing.evidence = [...new Set([...(existing.evidence ?? []), ...evidence])].slice(-10)
      changed += 1
      continue
    }
    const entry: MemoryEntry = {
      id: `mem-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
      kind,
      scope: { ...(workspace ? { workspace } : {}) },
      category,
      severity,
      summary,
      evidence,
      seenCount: 1,
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
      confidence,
      feedback: null,
      text: summary,
      tags: [category],
      embedding: null,
    }
    // 回退：若提案没有 workspace，则按会话对应的工作区补上。
    if (!entry.scope.workspace && typeof proposal.sessionId === 'string') {
      const inferred = fallbackWorkspaceBySession.get(proposal.sessionId)
      if (inferred) entry.scope.workspace = inferred
    }
    byKey.set(key, entry)
    next.push(entry)
    changed += 1
  }

  return { entries: next, changed }
}
