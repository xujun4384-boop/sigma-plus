import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'

/** 自身目录标签文件名：存在即表示该目录是 Sigma Plus 自己的安装目录。 */
export const SELF_WORKSPACE_TAG_FILE = '.sigma-plus-self.json'

/** 标签内容；仅用于识别与排查，检测只看标签文件是否存在。 */
export interface SelfWorkspaceTag {
  kind: 'sigma-plus-self'
  root: string
  taggedAt: string
}

/** 某个目录的标签文件路径。 */
export function selfWorkspaceTagPath(dir: string): string {
  return join(resolve(dir), SELF_WORKSPACE_TAG_FILE)
}

/** 目录是否带自身目录标签。 */
export function isSelfWorkspaceTagged(dir: string): boolean {
  try {
    return existsSync(selfWorkspaceTagPath(dir))
  } catch {
    return false
  }
}

function normalized(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/** 两个路径是否有重叠（相等、互为父子目录）。 */
export function pathsOverlap(left: string, right: string): boolean {
  const a = normalized(left)
  const b = normalized(right)
  const inside = (parent: string, child: string): boolean => {
    const rel = relative(parent, child)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  }
  return inside(a, b) || inside(b, a)
}

/**
 * 工作区目录集合是否接触了带标签的自身目录：
 * - 目录本身带标签；
 * - 或与自身目录重叠（自身目录、其子目录、或其父目录）。
 */
export function touchesTaggedSelfWorkspace(dirs: readonly string[], selfRoot: string): boolean {
  const taggedSelf = isSelfWorkspaceTagged(selfRoot)
  return dirs.some((dir) => isSelfWorkspaceTagged(dir) || (taggedSelf && pathsOverlap(dir, selfRoot)))
}
