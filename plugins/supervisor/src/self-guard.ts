import { isSelfWorkspaceTagged, pathsOverlap } from '@sigma-plus/core'

/**
 * Sigma Plus 本体目录保护：
 * 运行时通过内核提供的 projectRoot 与自身目录标签识别，不写死任何本机绝对路径。
 */
export const SELF_WORKSPACE_PROTECTED_REASON = '位于 Sigma Plus 本体目录（受保护），管家不能对本体目录进行任何控制'

export function isSelfWorkspacePath(dir: string | undefined, projectRoot: string): boolean {
  const text = (dir ?? '').trim()
  if (!text) return false
  try {
    if (isSelfWorkspaceTagged(text)) return true
    if (!projectRoot.trim()) return false
    return pathsOverlap(text, projectRoot)
  } catch {
    return false
  }
}
