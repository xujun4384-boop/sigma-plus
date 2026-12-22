import type { Context, ToolRegistry } from '@sigma-plus/core'
import { errorMessage, failure, success } from '@sigma-plus/core'
import type { Confidence, Severity } from './domain.ts'
import {
  loadMemory,
  pruneMemory,
  saveMemory,
  type MemoryEntry,
  type MemoryOptions,
} from './memory.ts'
import { isUnder } from './scan.ts'

/**
 * 管家长期记忆管理工具。
 *
 * 供微信对话（以及自主唤醒清理过时记忆）按用户要求查看、新增、修正或删除记忆条目；
 * 只管理管家自己的结构化记忆文件，不修改工作区或会话。
 */

export const SUPERVISOR_MEMORY_TOOL = 'supervisor_memory'

export interface MemoryToolHost {
  file: string
  options: MemoryOptions
}

const KINDS = ['pattern', 'session-fact', 'pending-followup'] as const
const SEVERITIES: readonly Severity[] = ['info', 'warn', 'error']
const CONFIDENCES: readonly Confidence[] = ['high', 'medium', 'low']

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function pickEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : undefined
}

function pickEvidence(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, 10)
}

function entryView(entry: MemoryEntry): Record<string, unknown> {
  return {
    id: entry.id,
    kind: entry.kind,
    workspace: entry.scope.workspace ?? '',
    sessionId: entry.scope.sessionId ?? '',
    category: entry.category,
    severity: entry.severity,
    summary: entry.summary,
    evidence: entry.evidence ?? [],
    seenCount: entry.seenCount,
    firstSeenAt: entry.firstSeenAt,
    lastSeenAt: entry.lastSeenAt,
    confidence: entry.confidence,
    feedback: entry.feedback,
  }
}

function describeEntry(entry: MemoryEntry): string {
  const scope = [
    entry.scope.workspace ? `工作区=${entry.scope.workspace}` : '',
    entry.scope.sessionId ? `会话=${entry.scope.sessionId}` : '',
  ].filter(Boolean).join('，') || '全局'
  return `- [${entry.id}] (${entry.kind}/${entry.category}/${entry.severity}/${entry.confidence}) ${scope}｜${clip(entry.summary, 300)}（seen ${entry.seenCount}，最近 ${entry.lastSeenAt}）`
}

export function registerSupervisorMemoryTool(ctx: Context, tools: ToolRegistry, host: MemoryToolHost): void {
  const load = async (): Promise<MemoryEntry[]> => pruneMemory(await loadMemory(host.file), host.options)

  ctx.effect(() => tools.register<{
    action: string
    workspace?: string
    sessionId?: string
    kind?: string
    category?: string
    id?: string
    summary?: string
    severity?: string
    confidence?: string
    evidence?: unknown
    limit?: number
  }>({
    name: SUPERVISOR_MEMORY_TOOL,
    description: '管理管家自己的长期记忆（不是工作区文件）：action=list 查看/筛选记忆；add 新增一条记忆（summary 必填，可带 workspace/sessionId/category/severity/confidence/evidence）；update 按 id 修正 summary/kind/category/severity/confidence/evidence/workspace/sessionId（workspace 或 sessionId 传空字符串可清除）；delete 按 id 删除记忆。仅在用户要求查看、记住、纠正或忘掉某事时使用；不要编造记忆内容，也不要把记忆当成当前事实断言。',
    parameters: {
      action: { type: 'string', required: true, description: 'list | add | update | delete' },
      id: { type: 'string', description: 'update/delete 时的记忆条目 id（来自 list）' },
      workspace: { type: 'string', description: 'list 过滤工作区；add/update 设置记忆归属工作区（update 传空字符串清除）' },
      sessionId: { type: 'string', description: 'list 过滤会话；add/update 设置归属会话（update 传空字符串清除）' },
      kind: { type: 'string', description: 'pattern | session-fact | pending-followup' },
      category: { type: 'string', description: '与巡检 findings 相同的类别（如 failed / stalled / awaiting-user / unfinished / other）' },
      summary: { type: 'string', description: '记忆内容（add 必填；update 可选）' },
      severity: { type: 'string', description: 'info | warn | error' },
      confidence: { type: 'string', description: 'high | medium | low' },
      evidence: { type: 'array', items: { type: 'string' }, description: '证据引用数组（可选）' },
      limit: { type: 'integer', description: 'list 最多返回条数，默认 50，最大 200' },
    },
    async execute(args) {
      try {
        const action = typeof args?.action === 'string' ? args.action.trim() : ''
        if (!action) return failure('缺少 action（list | add | update | delete）')
        const entries = await load()

        if (action === 'list') {
          const workspace = typeof args?.workspace === 'string' ? args.workspace.trim() : ''
          const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
          const kind = pickEnum(args?.kind, KINDS)
          const category = typeof args?.category === 'string' ? args.category.trim() : ''
          const limit = Math.max(1, Math.min(200, Math.trunc(Number(args?.limit ?? 50)) || 50))
          const filtered = entries
            .filter((entry) => {
              if (workspace && !(entry.scope.workspace && isUnder(entry.scope.workspace, workspace))) return false
              if (sessionId && entry.scope.sessionId !== sessionId) return false
              if (kind && entry.kind !== kind) return false
              if (category && entry.category !== category) return false
              return true
            })
            .sort((left, right) => right.lastSeenAt.localeCompare(left.lastSeenAt))
          const selected = filtered.slice(0, limit)
          const payload = {
            ok: true,
            action,
            total: filtered.length,
            count: selected.length,
            entries: selected.map(entryView),
          }
          const lines = selected.length === 0
            ? ['没有匹配的长期记忆条目。']
            : [`匹配长期记忆 ${filtered.length} 条（显示 ${selected.length} 条）：`, ...selected.map(describeEntry)]
          return success(lines.join('\n'), payload)
        }

        if (action === 'add') {
          const summary = typeof args?.summary === 'string' ? args.summary.trim() : ''
          if (!summary) return failure('add 需要提供 summary（要记住的内容）')
          const now = new Date()
          const timestamp = now.toISOString()
          const kind = pickEnum(args?.kind, KINDS) ?? 'session-fact'
          const category = typeof args?.category === 'string' && args.category.trim() ? args.category.trim() : 'other'
          const severity = pickEnum(args?.severity, SEVERITIES) ?? 'info'
          const confidence = pickEnum(args?.confidence, CONFIDENCES) ?? 'medium'
          const evidence = pickEvidence(args?.evidence) ?? []
          const workspace = typeof args?.workspace === 'string' ? args.workspace.trim() : ''
          const sessionId = typeof args?.sessionId === 'string' ? args.sessionId.trim() : ''
          const entry: MemoryEntry = {
            id: `mem-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`,
            kind,
            scope: {
              ...(workspace ? { workspace } : {}),
              ...(sessionId ? { sessionId } : {}),
            },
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
          const next = pruneMemory([...entries, entry], host.options)
          await saveMemory(host.file, next)
          ctx.logger.info(`管家新增长期记忆 ${entry.id}`)
          const payload = { ok: true, action, entry: entryView(entry) }
          return success(`已新增长期记忆：${describeEntry(entry)}`, payload)
        }

        if (action === 'update') {
          const id = typeof args?.id === 'string' ? args.id.trim() : ''
          if (!id) return failure('update 需要提供 id')
          const index = entries.findIndex((entry) => entry.id === id)
          if (index < 0) {
            const payload = { ok: false, action, status: 'not-found', id, error: '没有找到该记忆条目' }
            return success(JSON.stringify(payload, null, 2), payload)
          }
          const current = entries[index]
          if (!current) return failure('记忆条目读取失败')
          const updated: MemoryEntry = {
            ...current,
            scope: { ...current.scope },
            evidence: [...(current.evidence ?? [])],
            tags: current.tags ? [...current.tags] : undefined,
          }
          if (typeof args?.summary === 'string') {
            const summary = args.summary.trim()
            if (!summary) return failure('summary 不能为空；如需删除请使用 action=delete')
            updated.summary = summary
            updated.text = summary
          }
          const kind = pickEnum(args?.kind, KINDS)
          if (kind) updated.kind = kind
          if (typeof args?.category === 'string') {
            const category = args.category.trim()
            if (!category) return failure('category 不能为空')
            updated.category = category
            updated.tags = [category]
          }
          const severity = pickEnum(args?.severity, SEVERITIES)
          if (severity) updated.severity = severity
          const confidence = pickEnum(args?.confidence, CONFIDENCES)
          if (confidence) updated.confidence = confidence
          const evidence = pickEvidence(args?.evidence)
          if (evidence) updated.evidence = evidence
          if (typeof args?.workspace === 'string') {
            const workspace = args.workspace.trim()
            if (workspace) updated.scope.workspace = workspace
            else delete updated.scope.workspace
          }
          if (typeof args?.sessionId === 'string') {
            const sessionId = args.sessionId.trim()
            if (sessionId) updated.scope.sessionId = sessionId
            else delete updated.scope.sessionId
          }
          const next = entries.map((entry, entryIndex) => (entryIndex === index ? updated : entry))
          await saveMemory(host.file, pruneMemory(next, host.options))
          ctx.logger.info(`管家更新长期记忆 ${id}`)
          const payload = { ok: true, action, entry: entryView(updated) }
          return success(`已更新长期记忆：${describeEntry(updated)}`, payload)
        }

        if (action === 'delete') {
          const id = typeof args?.id === 'string' ? args.id.trim() : ''
          if (!id) return failure('delete 需要提供 id')
          const removed = entries.find((entry) => entry.id === id)
          if (!removed) {
            const payload = { ok: false, action, status: 'not-found', id, error: '没有找到该记忆条目' }
            return success(JSON.stringify(payload, null, 2), payload)
          }
          const next = entries.filter((entry) => entry.id !== id)
          await saveMemory(host.file, next)
          ctx.logger.info(`管家删除长期记忆 ${id}`)
          const payload = { ok: true, action, removed: entryView(removed), remaining: next.length }
          return success(JSON.stringify(payload, null, 2), payload)
        }

        return failure(`未知 action：${action}（支持 list | add | update | delete）`)
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))
}
