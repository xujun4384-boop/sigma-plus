import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export interface DirEntry {
  name: string
  path: string
  type: 'file' | 'directory'
}

export interface TextFile {
  path: string
  content: string
  extension: string
}

const DEFAULT_IGNORED = new Set([
  'node_modules', '.git', '.sigma-plus', '.sigma2.0', 'dist', '.build-temp',
])

/** 把相对路径限制在 root 内，拒绝 ../ 和绝对路径逃逸。 */
export function resolveWithin(root: string, target: string): string {
  const base = resolve(root)
  const full = isAbsolute(target) ? resolve(target) : resolve(base, target)
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`
  if (full !== base && !full.startsWith(prefix)) {
    throw new Error(`路径越界: ${target}`)
  }
  return full
}

export function toRelativePath(base: string, full: string): string {
  return relative(base, full).split(sep).join('/')
}

export async function listDirectory(
  root: string,
  target = '',
  options: { ignore?: Iterable<string> } = {},
): Promise<DirEntry[]> {
  const base = resolve(root)
  const full = resolveWithin(base, target)
  const ignored = new Set(options.ignore ?? DEFAULT_IGNORED)
  const entries = await readdir(full, { withFileTypes: true })

  return entries
    .filter((entry) => !ignored.has(entry.name) && !entry.isSymbolicLink())
    .map((entry): DirEntry => ({
      name: entry.name,
      path: toRelativePath(base, join(full, entry.name)),
      type: entry.isDirectory() ? 'directory' : 'file',
    }))
    .sort((left, right) => {
      if (left.type !== right.type) return left.type === 'directory' ? -1 : 1
      return left.name.localeCompare(right.name)
    })
}

export async function readTextFile(
  root: string,
  target: string,
  options: { maxBytes?: number } = {},
): Promise<TextFile> {
  const base = resolve(root)
  const full = resolveWithin(base, target)
  // 符号链接可能指向根目录之外，先解析真实路径再校验一次。
  const real = await realpath(full)
  resolveWithin(base, real)

  const info = await stat(real)
  if (!info.isFile()) throw new Error('目标不是文件')

  const maxBytes = options.maxBytes ?? 512 * 1024
  if (info.size > maxBytes) {
    throw new Error(`文件超过预览上限 (${maxBytes} bytes)`)
  }

  const buffer = await readFile(real)
  if (buffer.includes(0)) {
    throw new Error('二进制文件不支持预览')
  }

  return {
    path: toRelativePath(base, full),
    content: buffer.toString('utf8'),
    extension: extname(full).slice(1).toLowerCase(),
  }
}
