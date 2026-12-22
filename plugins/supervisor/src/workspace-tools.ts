import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { errorMessage, failure, success, type Context, type ToolRegistry } from '@sigma-plus/core'

/**
 * 管家只读工作区探查工具。
 *
 * 边界：只读文件与目录，不提供写入/修改/执行；只能访问已登记的工作区；
 * 跳过常见依赖/构建目录与敏感文件；读取与匹配结果有严格上限，避免把
 * 整个仓库灌进上下文。
 */

export const SUPERVISOR_WORKSPACE_TOOLS = [
  'supervisor_workspace_list',
  'supervisor_workspace_read',
  'supervisor_workspace_grep',
] as const

export interface WorkspaceAccess {
  isAllowedWorkspace(workspace: string): boolean
}

const MAX_READ_BYTES = 512 * 1024
const MAX_FILE_LINES = 400
const MAX_LINE_CHARS = 500
const MAX_WALK_FILES = 1500
const MAX_WALK_DEPTH = 8
const NOISE_DIRS = new Set([
  '.git',
  '.sigma-plus',
  '.sigma2.0',
  'node_modules',
  '.next',
  'dist',
  'build',
  'out',
  'coverage',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.turbo',
  'target',
])
const SECRET_DIRS = new Set(['.git', '.sigma-plus', '.sigma2.0'])
const SENSITIVE_FILE = /^(?:\.env(?:\..*)?|credentials\.json|token\.json|cookies\.json|.*\.pem|.*\.key|.*\.pfx|.*\.p12|.*\.keystore|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?)$/iu

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

function clamp(value: unknown, fallback: number, max: number): number {
  const parsed = typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
  return Math.max(1, Math.min(max, parsed))
}

function normalized(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInside(root: string, target: string): boolean {
  const rel = relative(normalized(root), normalized(target))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function relativeDisplay(root: string, target: string): string {
  const rel = relative(resolve(root), resolve(target))
  return (rel === '' ? '.' : rel).split(/[\\/]/u).join('/')
}

function isSensitiveFileName(name: string): boolean {
  return SENSITIVE_FILE.test(name)
}

function requireWorkspace(value: unknown, access: WorkspaceAccess): string {
  const input = typeof value === 'string' ? value.trim() : ''
  if (!input) throw new Error('缺少 workspace（工作区完整路径）')
  const workspace = resolve(input)
  if (!access.isAllowedWorkspace(workspace)) {
    throw new Error(`工作区不在管家可见范围内：${workspace}`)
  }
  return workspace
}

function resolveInside(workspace: string, relativeInput: string | undefined, allowRoot: boolean): string {
  const cleaned = (relativeInput ?? '').replace(/\\/gu, '/').trim()
  if (!cleaned || cleaned === '.') {
    if (!allowRoot) throw new Error('缺少 path（工作区内相对路径）')
    return workspace
  }
  if (isAbsolute(cleaned) || cleaned.startsWith('/') || /^[a-zA-Z]:/u.test(cleaned)) {
    throw new Error('路径必须是工作区内的相对路径')
  }
  const target = resolve(workspace, cleaned)
  if (!isInside(workspace, target)) throw new Error('路径不能越出工作区')
  const rel = relative(resolve(workspace), target)
  const segments = rel.split(/[\\/]/u).filter(Boolean)
  if (segments.some((segment) => SECRET_DIRS.has(segment.toLowerCase()))) {
    throw new Error('该目录不允许读取')
  }
  if (isSensitiveFileName(basename(target))) throw new Error('敏感文件不允许读取')
  return target
}

async function readTextFileBounded(path: string, maxBytes = MAX_READ_BYTES): Promise<string> {
  const info = await stat(path)
  if (!info.isFile()) throw new Error('目标不是文件')
  if (info.size > maxBytes) throw new Error(`文件过大（${info.size} 字节），超过只读查看上限 ${maxBytes} 字节`)
  const buffer = await readFile(path)
  if (buffer.subarray(0, Math.min(buffer.length, 4096)).includes(0)) {
    throw new Error('二进制文件不支持读取')
  }
  return buffer.toString('utf8')
}

interface WalkedFile {
  full: string
  info: Awaited<ReturnType<typeof stat>>
}

async function walkFiles(rootDir: string, maxFiles = MAX_WALK_FILES, maxDepth = MAX_WALK_DEPTH): Promise<WalkedFile[]> {
  const files: WalkedFile[] = []
  const stack: Array<{ dir: string; depth: number }> = [{ dir: rootDir, depth: 0 }]
  while (stack.length > 0 && files.length < maxFiles) {
    const current = stack.pop()
    if (!current) break
    let entries
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break
      if (entry.isSymbolicLink()) continue
      const full = join(current.dir, entry.name)
      if (entry.isDirectory()) {
        if (current.depth < maxDepth && !NOISE_DIRS.has(entry.name.toLowerCase())) {
          stack.push({ dir: full, depth: current.depth + 1 })
        }
        continue
      }
      if (!entry.isFile() || isSensitiveFileName(entry.name)) continue
      try {
        files.push({ full, info: await stat(full) })
      } catch {
        // 文件在遍历期间被删除则跳过。
      }
    }
  }
  return files
}

function modifiedText(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 注册三个只读工作区工具；调用方负责把工具挂到 ctx.effect。 */
export function registerSupervisorWorkspaceTools(ctx: Context, tools: ToolRegistry, access: WorkspaceAccess): void {
  const register = <Args extends Record<string, unknown>>(
    name: string,
    description: string,
    parameters: Record<string, { type: string; required?: boolean; description: string; enum?: readonly string[]; items?: { type: string } }>,
    execute: (args: Args) => Promise<ReturnType<typeof success>>,
  ): void => {
    ctx.effect(() => tools.register<Args>({
      name,
      description,
      parameters: parameters as Record<string, import('@sigma-plus/core').ToolParameter>,
      async execute(args) {
        try {
          return await execute(args)
        } catch (error) {
          return failure(errorMessage(error))
        }
      },
    }))
  }

  register<{ workspace: string; path?: string; recent?: boolean; limit?: number }>(
    'supervisor_workspace_list',
    '只读列出工作区目录条目，或（recent=true）递归列出最近修改的文件；不能写入/修改/执行。只查看用户要求的目标工作区，不要遍历整个仓库。',
    {
      workspace: { type: 'string', required: true, description: '工作区完整路径（来自会话事实或 knownWorkspaces）' },
      path: { type: 'string', description: '工作区内相对目录，省略为工作区根目录' },
      recent: { type: 'boolean', description: '为 true 时递归列出最近修改的文件（跳过依赖/构建目录）' },
      limit: { type: 'integer', description: '最多返回条数，默认 60，最大 200' },
    },
    async (args) => {
      const workspace = requireWorkspace(args.workspace, access)
      const dir = resolveInside(workspace, args.path, true)
      const info = await stat(dir)
      if (!info.isDirectory()) throw new Error('目标不是目录')
      const limit = clamp(args.limit, 60, 200)
      if (args.recent === true) {
        const files = await walkFiles(dir)
        files.sort((left, right) => Number(right.info.mtimeMs) - Number(left.info.mtimeMs))
        const selected = files.slice(0, limit).map((file) => ({
          path: relativeDisplay(workspace, file.full),
          size: file.info.size,
          modifiedAt: modifiedText(Number(file.info.mtimeMs)),
        }))
        const payload = {
          workspace,
          path: relativeDisplay(workspace, dir),
          recent: selected,
          scannedFiles: files.length,
          truncated: files.length > selected.length,
        }
        const lines = [
          `工作区：${workspace}`,
          `目录：${payload.path}（按修改时间倒序，扫描 ${files.length} 个文件）`,
          ...selected.map((file) => `- ${file.path}（${file.size} B，${file.modifiedAt}）`),
        ]
        return success(lines.join('\n'), payload)
      }
      const entries = await readdir(dir, { withFileTypes: true })
      const filtered = entries
        .filter((entry) => !entry.isSymbolicLink())
        .filter((entry) => !(entry.isDirectory() && NOISE_DIRS.has(entry.name.toLowerCase())))
        .filter((entry) => !isSensitiveFileName(entry.name))
        .sort((left, right) => {
          if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1
          return left.name.localeCompare(right.name)
        })
        .slice(0, limit)
        .map((entry) => ({ name: entry.name, type: entry.isDirectory() ? 'dir' : 'file' }))
      const payload = {
        workspace,
        path: relativeDisplay(workspace, dir),
        entries: filtered,
        truncated: entries.length > filtered.length,
      }
      const lines = [
        `工作区：${workspace}`,
        `目录：${payload.path}`,
        ...filtered.map((entry) => `${entry.type === 'dir' ? '[目录]' : '[文件]'} ${entry.name}`),
      ]
      return success(lines.join('\n'), payload)
    },
  )

  register<{ workspace: string; path: string; offset?: number; limit?: number }>(
    'supervisor_workspace_read',
    '只读查看工作区内的文本文件内容（带行号，有行数与文件大小上限）；不能写入/修改/执行；不要读取整个仓库。',
    {
      workspace: { type: 'string', required: true, description: '工作区完整路径' },
      path: { type: 'string', required: true, description: '工作区内相对文件路径' },
      offset: { type: 'integer', description: '起始行号（从 1 开始），默认 1' },
      limit: { type: 'integer', description: '最多读取行数，默认 200，最大 400' },
    },
    async (args) => {
      const workspace = requireWorkspace(args.workspace, access)
      const file = resolveInside(workspace, typeof args.path === 'string' ? args.path : '', false)
      const text = await readTextFileBounded(file)
      const lines = text.split(/\r?\n/u)
      const total = lines.length
      const start = Math.max(1, Math.min(total || 1, typeof args.offset === 'number' && Number.isFinite(args.offset) ? Math.trunc(args.offset) : 1))
      const limit = clamp(args.limit, 200, MAX_FILE_LINES)
      const slice = lines.slice(start - 1, start - 1 + limit).map((line) => (
        line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line
      ))
      const end = start - 1 + slice.length
      const payload = {
        workspace,
        path: relativeDisplay(workspace, file),
        fromLine: start,
        toLine: end,
        totalLines: total,
        truncated: end < total,
        content: slice.map((line, index) => `${start + index}: ${line}`).join('\n'),
      }
      const header = `文件：${payload.path}（第 ${start}-${end} 行 / 共 ${total} 行${payload.truncated ? '，已截断' : ''}）`
      return success(`${header}\n${payload.content}`, payload)
    },
  )

  register<{ workspace: string; pattern: string; path?: string; maxMatches?: number }>(
    'supervisor_workspace_grep',
    '只读在指定工作区（或其中某个相对子目录/文件）内按正则搜索文本，返回匹配文件、行号与片段；不能写入/修改/执行。限制扫描文件数与匹配数。',
    {
      workspace: { type: 'string', required: true, description: '工作区完整路径' },
      pattern: { type: 'string', required: true, description: 'JavaScript 正则表达式（不区分大小写）' },
      path: { type: 'string', description: '工作区内相对目录或文件，省略为整个工作区（跳过依赖/构建目录）' },
      maxMatches: { type: 'integer', description: '最多返回匹配数，默认 30，最大 80' },
    },
    async (args) => {
      const workspace = requireWorkspace(args.workspace, access)
      const base = resolveInside(workspace, args.path, true)
      const patternText = typeof args.pattern === 'string' ? args.pattern.trim() : ''
      if (!patternText) throw new Error('缺少 pattern（搜索正则）')
      if (patternText.length > 200) throw new Error('pattern 过长（最多 200 字符）')
      let regex: RegExp
      try {
        regex = new RegExp(patternText, 'iu')
      } catch {
        throw new Error('pattern 不是合法的正则表达式')
      }
      const maxMatches = clamp(args.maxMatches, 30, 80)
      const baseInfo = await stat(base)
      let files: WalkedFile[]
      if (baseInfo.isFile()) {
        if (isSensitiveFileName(basename(base))) throw new Error('敏感文件不允许读取')
        files = [{ full: base, info: baseInfo }]
      } else if (baseInfo.isDirectory()) {
        files = await walkFiles(base)
      } else {
        throw new Error('目标既不是目录也不是文件')
      }
      const matches: Array<{ path: string; line: number; text: string }> = []
      let truncated = false
      for (const file of files) {
        if (matches.length >= maxMatches) {
          truncated = true
          break
        }
        if (file.info.size > MAX_READ_BYTES) continue
        let buffer: Buffer
        try {
          buffer = await readFile(file.full)
        } catch {
          continue
        }
        if (buffer.subarray(0, Math.min(buffer.length, 4096)).includes(0)) continue
        const lines = buffer.toString('utf8').split(/\r?\n/u)
        for (let index = 0; index < lines.length; index += 1) {
          const line = lines[index] ?? ''
          if (!regex.test(line)) continue
          matches.push({
            path: relativeDisplay(workspace, file.full),
            line: index + 1,
            text: clip(line, 240),
          })
          if (matches.length >= maxMatches) {
            truncated = true
            break
          }
        }
      }
      const payload = {
        workspace,
        path: relativeDisplay(workspace, base),
        pattern: patternText,
        filesScanned: files.length,
        matches,
        truncated,
      }
      const lines = [
        `工作区：${workspace}`,
        `搜索范围：${payload.path}（检查 ${files.length} 个文件，匹配 ${matches.length} 条${truncated ? '，已截断' : ''}）`,
        ...matches.map((match) => `- ${match.path}:${match.line}: ${match.text}`),
      ]
      return success(lines.join('\n'), payload)
    },
  )
}
