import { isAbsolute, relative, resolve } from 'node:path'
import type { Context, GuardDecision, GuardRegistry } from '@sigma-plus/core'

export interface ShellGuardConfig {
  preset?: 'workspace' | 'guarded' | 'unrestricted'
  approval?: 'inherit' | 'ask' | 'never'
  allowedRoots?: string[]
}

interface WorkspaceRuntime {
  roots(): string[]
}

/**
 * 命令护栏：按“沙箱范围 + 审批策略”判定，不按命令字符串打分。
 * workspace 只放行工作区内；越界或 guarded 预设要求用户批准一次；
 * approval=never 时把本该询问的情况直接拒绝。
 */
export function apply(ctx: Context, config: ShellGuardConfig): void {
  const guards = ctx.require<GuardRegistry>('guards')
  const preset = config.preset ?? 'workspace'
  const approval = config.approval ?? 'inherit'
  const extraRoots = config.allowedRoots ?? []

  const decide = (cwd: string): GuardDecision => {
    if (preset === 'unrestricted') {
      return approval === 'ask' ? { kind: 'ask', reason: '当前策略要求逐条确认命令' } : { kind: 'allow' }
    }

    const workspace = ctx.get<WorkspaceRuntime>('workspace')
    const roots = [
      ...(workspace?.roots() ?? [process.cwd()]),
      ...extraRoots.map((root) => (isAbsolute(root) ? root : resolve(process.cwd(), root))),
    ].map((root) => resolve(root))

    const target = resolve(cwd)
    const inside = roots.some((root) => {
      const rel = relative(root, target)
      return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
    })

    if (!inside) {
      return approval === 'never'
        ? { kind: 'deny', reason: `目录不在允许范围内：${target}` }
        : { kind: 'ask', reason: `命令将在工作区之外执行：${target}` }
    }

    if (preset === 'guarded' || approval === 'ask') {
      return approval === 'never'
        ? { kind: 'deny', reason: '当前策略不允许在该预设下直接执行命令' }
        : { kind: 'ask', reason: '当前策略要求逐条确认命令' }
    }
    return { kind: 'allow' }
  }

  ctx.effect(() => guards.register({
    name: 'shell-guard',
    order: 50,
    check(input) {
      if (input.action !== 'shell') return
      const cwd = typeof input.facts.cwd === 'string' ? input.facts.cwd : process.cwd()
      return decide(cwd)
    },
  }))
}
