import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

/** 默认跳过的目录：体积大，且几乎不会被 agent 有用需要。 */
export const DEFAULT_IGNORED = ['.git', '.sigma-plus', '.build-temp', 'dist', 'node_modules']

export interface PathPolicy {
  /** 会话工作目录；相对路径的基准。 */
  cwd: string
  /** cwd 之外额外允许访问的根目录。 */
  extraRoots: readonly string[]
  /** 读取策略允许任意绝对路径；写入策略仍然只在根目录内。 */
  unbounded?: boolean
}

export function createPolicy(cwd: string, allowedRoots: readonly string[] = []): PathPolicy {
  return { cwd: resolve(cwd), extraRoots: allowedRoots.map((root) => resolve(root)) }
}

/** 读策略：工作区之外的文件也可读取，但只读；写入继续走 createPolicy 的有界策略。 */
export function createReadPolicy(cwd: string, allowedRoots: readonly string[] = []): PathPolicy {
  return { ...createPolicy(cwd, allowedRoots), unbounded: true }
}

export function policyRoots(policy: PathPolicy): string[] {
  return [policy.cwd, ...policy.extraRoots]
}

export function isWithin(root: string, target: string): boolean {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  return target === root || target.startsWith(prefix)
}

/** 词法层面解析并校验越界；目标可以不存在（用于写入）。 */
export function resolvePath(policy: PathPolicy, target: string): string {
  if (!target) throw new Error('路径不能为空')
  const full = isAbsolute(target) ? resolve(target) : resolve(policy.cwd, target)
  if (policy.unbounded) return full
  const allowed = policyRoots(policy)
  if (!allowed.some((root) => isWithin(root, full))) {
    throw new Error(`路径越界: ${target}（可用根目录: ${allowed.join(' | ')}）`)
  }
  return full
}

/** 解析真实路径再校验一次：符号链接可能指向根目录之外。 */
export async function resolveExisting(policy: PathPolicy, target: string): Promise<string> {
  const full = resolvePath(policy, target)
  const real = await realpath(full)
  if (real !== full) assertInside(policy, real, target)
  return real
}

/** 写入前的校验：已存在的符号链接也要确认真实目标没跑出根目录。 */
export async function resolveForWrite(policy: PathPolicy, target: string): Promise<string> {
  const full = resolvePath(policy, target)
  const existing = await realpath(full).catch(() => undefined)
  if (existing !== undefined && existing !== full) assertInside(policy, existing, target)
  return full
}

/** 转成相对某个根的展示路径，统一用 / 分隔，避免 Windows 反斜杠泄漏给模型。 */
export function toDisplayPath(policy: PathPolicy, full: string): string {
  const root = policyRoots(policy).find((item) => isWithin(item, full))
  if (!root) return full
  return relative(root, full).split(sep).join('/') || '.'
}

export interface TextReadOptions {
  /** 单次读取的字节上限。 */
  maxBytes: number
}

/** 读取文件字节：拒绝目录与超限文件，供图片/文本分支自行判断内容。 */
export async function readFileBuffer(full: string, options: TextReadOptions): Promise<Buffer> {
  const info = await stat(full)
  if (!info.isFile()) throw new Error('目标不是文件')
  if (info.size > options.maxBytes) {
    throw new Error(
      `文件 ${info.size} 字节，超过单次读取上限 ${options.maxBytes}；可在 tool-fs 配置里调大 maxReadBytes 或 maxImageBytes`,
    )
  }
  return readFile(full)
}

/** 读取文本文件：拒绝目录、超限文件与二进制内容，错误信息都带可操作提示。 */
export async function readTextFile(full: string, options: TextReadOptions): Promise<string> {
  const buffer = await readFileBuffer(full, options)
  if (buffer.includes(0)) throw new Error('二进制文件不支持读取')
  return buffer.toString('utf8')
}

/**
 * 深度优先遍历文件，返回 false 表示调用方要求提前停止。
 * 跳过符号链接与忽略目录，顺序按名字固定，便于测试与结果复现。
 */
export async function walkFiles(
  root: string,
  ignored: ReadonlySet<string>,
  visit: (file: string) => Promise<boolean | void>,
): Promise<boolean> {
  const entries = await readdir(root, { withFileTypes: true })
  entries.sort((left, right) => left.name.localeCompare(right.name))

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const full = join(root, entry.name)
    if (entry.isDirectory()) {
      if (ignored.has(entry.name)) continue
      const keepGoing = await walkFiles(full, ignored, visit)
      if (!keepGoing) return false
      continue
    }
    if (!entry.isFile()) continue
    const keepGoing = await visit(full)
    if (keepGoing === false) return false
  }
  return true
}

function assertInside(policy: PathPolicy, real: string, target: string): void {
  if (policy.unbounded) return
  if (!policyRoots(policy).some((root) => isWithin(root, real))) {
    throw new Error(`路径越界（符号链接指向根目录之外）: ${target}`)
  }
}
