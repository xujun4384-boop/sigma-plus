import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * 项目记忆文件（与 Sigma 兼容）：
 *   <cwd>/.sigma2.0/memory/project_overview.md  目录地图
 *   <cwd>/.sigma2.0/memory/task_history.md      按日期分组的进度记录
 *
 * 这里只做文件读写与文本生成，不依赖内核；工具与钩子在 index.ts 里组装。
 */

export const DEFAULT_MEMORY_DIR = '.sigma2.0'
export const OVERVIEW_FILE = 'project_overview.md'
export const HISTORY_FILE = 'task_history.md'

/** 与 Sigma 保持一致：这些目录不进入项目地图。 */
const EXCLUDED_NAMES = new Set([
  '.git', '.vscode', '.idea', '.electron-user-data', '.sigma', '.sigma2.0', '.sigma-plus',
  'node_modules', '__pycache__', 'dist', 'build', 'logs', '.build-temp',
  '.venv', 'venv', '.env', '.next', '.nuxt', 'coverage',
  '.pytest_cache', '.mypy_cache', '.tox', '.eggs', '.cursor',
])

export interface MemoryPaths {
  dir: string
  overview: string
  history: string
}

export interface MemorySummary {
  hasOverview: boolean
  hasHistory: boolean
  taskCount: number
}

export interface ScanOptions {
  /** 记忆目录名，默认 .sigma2.0。 */
  dirName?: string
  /** 最多记录多少个文件/目录，防止超大仓库把概览撑爆。 */
  maxEntries?: number
  now?: Date
}

export function memoryPaths(cwd: string, dirName = DEFAULT_MEMORY_DIR): MemoryPaths {
  const dir = join(cwd, dirName, 'memory')
  return {
    dir,
    overview: join(dir, OVERVIEW_FILE),
    history: join(dir, HISTORY_FILE),
  }
}

/** 扫描目录树并覆盖写入 project_overview.md；只基于文件名与路径。 */
export async function scanProject(
  cwd: string,
  options: ScanOptions = {},
): Promise<{ overviewPath: string; count: number; truncated: boolean }> {
  const dirName = options.dirName ?? DEFAULT_MEMORY_DIR
  const maxEntries = options.maxEntries ?? 2000
  const lines: string[] = []
  let count = 0
  let truncated = false

  const walk = async (dir: string, prefix: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries = entries
      .filter((entry) => !EXCLUDED_NAMES.has(entry.name) && !entry.name.startsWith('.'))
      .sort((left, right) => {
        if (left.isDirectory() !== right.isDirectory()) return left.isDirectory() ? -1 : 1
        return left.name.localeCompare(right.name)
      })

    for (const entry of entries) {
      if (count >= maxEntries) {
        truncated = true
        return
      }
      if (entry.isDirectory()) {
        count += 1
        lines.push(`${prefix}📁 ${entry.name}/`)
        await walk(join(dir, entry.name), `${prefix}  `)
        continue
      }
      if (!entry.isFile()) continue
      count += 1
      lines.push(`${prefix}📄 ${entry.name}`)
    }
  }

  await walk(cwd, '')
  const now = options.now ?? new Date()
  const paths = memoryPaths(cwd, dirName)
  await mkdir(paths.dir, { recursive: true })
  const content = [
    '# 项目概览',
    `> 最后扫描: ${formatDateTime(now)}`,
    `> 文件/目录总数: ${count}${truncated ? '（已达上限，结果被截断）' : ''}`,
    '',
    lines.length > 0 ? lines.join('\n') : '> 未发现可扫描的文件/目录',
    '',
  ].join('\n')
  await writeFile(paths.overview, content, 'utf8')
  return { overviewPath: paths.overview, count, truncated }
}

/** 读取两份记忆；缺文件时给出空状态文案。 */
export async function readMemory(
  cwd: string,
  dirName = DEFAULT_MEMORY_DIR,
): Promise<{ overview: string; history: string }> {
  const paths = memoryPaths(cwd, dirName)
  const overview = await readFileOr(paths.overview)
  const history = await readFileOr(paths.history)
  return {
    overview: overview ?? '# 项目概览\n> 尚未初始化，可先运行 project_scan。',
    history: history ?? '# 项目任务记录\n> 暂无任务记录。',
  }
}

/** 统计记忆存在性；用于决定是否注入“有历史记忆”提示。 */
export async function summarizeMemory(
  cwd: string,
  dirName = DEFAULT_MEMORY_DIR,
): Promise<MemorySummary> {
  const paths = memoryPaths(cwd, dirName)
  const overview = await readFileOr(paths.overview)
  const history = await readFileOr(paths.history)
  const taskCount = history === undefined
    ? 0
    : history.split(/\r?\n/u).filter((line) => line.trim().startsWith('- [')).length
  return {
    hasOverview: Boolean(overview?.trim()),
    hasHistory: Boolean(history?.trim()),
    taskCount,
  }
}

/** 概览不存在时才扫描；返回是否真的扫描了。 */
export async function scanIfMissing(cwd: string, options: ScanOptions = {}): Promise<boolean> {
  const paths = memoryPaths(cwd, options.dirName)
  const existing = await readFileOr(paths.overview)
  if (existing?.trim()) return false
  await scanProject(cwd, options)
  return true
}

/** 追加一条按日期分组的任务记录；同日期的记录排在同一个分组里。 */
export async function recordTask(
  cwd: string,
  summary: string,
  files = '',
  now = new Date(),
  dirName = DEFAULT_MEMORY_DIR,
): Promise<{ historyPath: string; record: string }> {
  const text = summary.trim()
  if (!text) throw new Error('summary 不能为空')

  const paths = memoryPaths(cwd, dirName)
  await mkdir(paths.dir, { recursive: true })
  const existing = await readFileOr(paths.history) ?? '# 项目任务记录\n'
  const date = formatDate(now)
  const record = `- [${formatClock(now)}] ${text}${files.trim() ? ` (涉及: ${files.trim()})` : ''}`
  const lines = existing.replace(/\r\n/gu, '\n').split('\n')
  const section = `## ${date}`
  const index = lines.findIndex((line) => line.trim() === section)

  if (index >= 0) {
    let at = lines.length
    for (let cursor = index + 1; cursor < lines.length; cursor += 1) {
      if (lines[cursor]?.trim().startsWith('## ')) {
        at = cursor
        break
      }
    }
    while (at > index + 1 && lines[at - 1]?.trim() === '') at -= 1
    lines.splice(at, 0, record)
  } else {
    const title = lines.findIndex((line) => line.trim().startsWith('# '))
    const at = title >= 0 ? title + 1 : 0
    lines.splice(at, 0, '', section, record)
  }

  const content = `${lines.join('\n').replace(/\n{3,}/gu, '\n\n').trim()}\n`
  await writeFile(paths.history, content, 'utf8')
  return { historyPath: paths.history, record }
}

/** 给概览里的某个文件/目录补上用途标注。 */
export async function updateEntry(
  cwd: string,
  entry: string,
  purpose: string,
  dirName = DEFAULT_MEMORY_DIR,
): Promise<{ overviewPath: string; entry: string; purpose: string }> {
  const target = entry.trim().replace(/[\\/]+$/u, '')
  const text = purpose.trim()
  if (!target) throw new Error('entry 不能为空')
  if (!text) throw new Error('purpose 不能为空')

  const paths = memoryPaths(cwd, dirName)
  const existing = await readFileOr(paths.overview)
  if (existing === undefined) throw new Error('项目概览不存在，请先运行 project_scan')

  let updated = false
  const lines = existing.split('\n').map((line) => {
    const trimmed = line.trim()
    if (!trimmed.startsWith('📄 ') && !trimmed.startsWith('📁 ')) return line
    const isDir = trimmed.startsWith('📁 ')
    const rest = trimmed.slice(2)
    const name = isDir
      ? rest.split('/')[0]?.split(' → ')[0]?.trim()
      : rest.split(' → ')[0]?.trim()
    if (!name || name !== target) return line
    updated = true
    const indent = line.slice(0, line.indexOf(trimmed))
    return `${indent}${isDir ? '📁' : '📄'} ${name}${isDir ? '/' : ''} → ${text}`
  })

  if (!updated) throw new Error(`概览中未找到条目: ${entry}，请先确认名称与 project_scan 生成的一致`)
  await writeFile(paths.overview, lines.join('\n'), 'utf8')
  return { overviewPath: paths.overview, entry: target, purpose: text }
}

/** 轻量记忆提示：只说“有记忆可查”，不注入正文。 */
export function renderMemoryHint(summary: MemorySummary): string | undefined {
  if (!summary.hasOverview && !summary.hasHistory) return undefined
  const parts: string[] = []
  if (summary.hasHistory) {
    parts.push(summary.taskCount > 0 ? `${summary.taskCount} 条历史任务记录` : '历史任务记录')
  }
  if (summary.hasOverview) parts.push('项目结构概览')
  return [
    '<system-reminder>',
    '## 项目记忆（按需调用）',
    '',
    `该项目已有 ${parts.join('、')}。当前任务与项目历史相关（延续之前的工作、了解项目结构或过往修改）时，先调用 memory_read；无关时无需调用。`,
    '</system-reminder>',
  ].join('\n')
}

async function readFileOr(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return undefined
    throw error
  }
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

function formatDate(now: Date): string {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

function formatClock(now: Date): string {
  return `${pad(now.getHours())}:${pad(now.getMinutes())}`
}

function formatDateTime(now: Date): string {
  return `${formatDate(now)} ${formatClock(now)}`
}
