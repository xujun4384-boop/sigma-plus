import { glob as globFiles, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  diffLineStats,
  errorMessage,
  failure,
  success,
  type ToolDefinition,
  type ToolExecutionContext,
  type ToolResult,
} from '@sigma-plus/core'
import {
  createPolicy,
  createReadPolicy,
  readFileBuffer,
  readTextFile,
  resolveExisting,
  resolveForWrite,
  toDisplayPath,
  walkFiles,
  type PathPolicy,
} from './paths.ts'

import { FsSnapshotStore } from './snapshots.ts'

export interface FsSettings {
  /** 单次读取/搜索的单文件字节上限。 */
  maxReadBytes: number
  /** read 读取图片时的字节上限。 */
  maxImageBytes: number
  /** read 单次返回的最大行数。 */
  maxReadLines: number
  /** glob / grep 单次返回的最大条数。 */
  maxSearchResults: number
  /** 会话工作目录之外额外允许的根目录。 */
  allowedRoots: readonly string[]
  /** 运行时附加目录（工作区插件提供），每次执行时读取。 */
  extraRoots?: () => readonly string[]
  /** 遍历时跳过的目录名。 */
  ignored: ReadonlySet<string>
}

export const FS_DEFAULTS = {
  maxReadBytes: 512 * 1024,
  maxImageBytes: 8 * 1024 * 1024,
  maxReadLines: 2000,
  maxSearchResults: 200,
} as const

interface ReadArgs extends Record<string, unknown> {
  file_path: string
  offset?: number
  limit?: number
}

interface WriteArgs extends Record<string, unknown> {
  file_path: string
  content: string
}

interface EditArgs extends Record<string, unknown> {
  file_path: string
  old_string: string
  new_string: string
  replace_all?: boolean
}

interface GlobArgs extends Record<string, unknown> {
  pattern: string
  path?: string
}

interface GrepArgs extends Record<string, unknown> {
  pattern: string
  path?: string
  glob?: string
  ignore_case?: boolean
}

/** 五个基础文件工具。它们只通过 exec.cwd 与配置获知"在哪里干活"，不读任何全局状态。 */
export function createFsTools(settings: FsSettings, snapshots?: FsSnapshotStore): ToolDefinition[] {
  const memorySnapshots = snapshots ?? new FsSnapshotStore(
    { read: async () => [] },
    { projectRoot: '', homeDir: mkdtempSync(join(tmpdir(), 'sigma-fs-snapshots-')) },
  )
  return [
    readTool(settings),
    writeTool(settings, memorySnapshots),
    editTool(settings, memorySnapshots),
    globTool(settings),
    grepTool(settings),
  ]
}

/** 写策略：仍只允许工作区与额外根目录；修改和创建不能越界。 */
function policyFor(exec: ToolExecutionContext, settings: FsSettings): PathPolicy {
  return createPolicy(exec.cwd, [
    ...settings.allowedRoots,
    ...(settings.extraRoots?.() ?? []),
  ])
}

/** 读策略：工作区之外的文件也可以读取，写操作不受此影响。 */
function readPolicyFor(exec: ToolExecutionContext, settings: FsSettings): PathPolicy {
  return createReadPolicy(exec.cwd, [
    ...settings.allowedRoots,
    ...(settings.extraRoots?.() ?? []),
  ])
}

/** 预期内的失败（越界、找不到、二进制…）转成可读的工具结果；不打断循环。 */
async function guarded(run: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await run()
  } catch (error) {
    return failure(errorMessage(error))
  }
}

/**
 * 写盘带来的行级变化：界面据此显示本轮「+N / -N」与可点击的文件链接。
 * 只描述事实（改了哪个文件、增删多少行、是否新建），不绑定具体界面。
 */
interface FileChange {
  /** 相对根目录的展示路径，统一用 / 分隔。 */
  path: string
  /** 绝对路径：界面打开预览时用它，不受展示路径相对基准的影响。 */
  full: string
  added: number
  removed: number
  created: boolean
}

/** 覆盖写入前先读旧内容用于算差异；不存在或读不了时返回 undefined。 */
async function readExistingText(full: string): Promise<string | undefined> {
  try {
    const info = await stat(full)
    if (!info.isFile()) return undefined
    return await readFile(full, 'utf8')
  } catch {
    return undefined
  }
}

function changeOf(path: string, full: string, before: string | undefined, after: string): FileChange {
  const stats = diffLineStats(before ?? '', after)
  return {
    path,
    full,
    added: stats.added,
    removed: stats.removed,
    created: before === undefined,
  }
}

/** 从文件头识别模型可直接查看的图片格式。 */
function imageMimeType(buffer: Buffer): string | undefined {
  if (buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
    return 'image/png'
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg'
  }
  if (buffer.length >= 6 && buffer.toString('ascii', 0, 3) === 'GIF') return 'image/gif'
  if (buffer.length >= 12
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return undefined
}

/** 常见但模型视觉接口不接受的图片格式，给出比“二进制文件”更可操作的提示。 */
function unsupportedImageFormat(buffer: Buffer): string | undefined {
  if (buffer.length >= 2 && buffer.toString('ascii', 0, 2) === 'BM') return 'BMP 图片'
  if (buffer.length >= 4
    && (buffer.toString('ascii', 0, 4) === 'II*\u0000' || buffer.toString('ascii', 0, 4) === 'MM\u0000*')) {
    return 'TIFF 图片'
  }
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') {
    const brand = buffer.toString('ascii', 8, 12).toLowerCase()
    if (['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1'].includes(brand)) return 'HEIC/HEIF 图片'
  }
  return undefined
}

function readTool(settings: FsSettings): ToolDefinition<ReadArgs> {
  return {
    name: 'read',
    description: '读取文件。文本按行带序号返回；PNG/JPEG/WebP/GIF 图片会作为视觉附件交给模型。'
      + '其它二进制文件会报错。工作区之外的文件只允许读取，不能修改或创建。',
    parameters: {
      file_path: {
        type: 'string',
        required: true,
        description: '相对会话工作目录的路径；也接受任意绝对路径（工作区之外只读）',
      },
      offset: { type: 'integer', description: '文本起始行号，从 1 开始；默认 1；图片忽略' },
      limit: { type: 'integer', description: `文本最多返回的行数；默认与上限都是 ${settings.maxReadLines}；图片忽略` },
    },
    execute(args, exec) {
      return guarded(async () => {
        const policy = readPolicyFor(exec, settings)
        const full = await resolveExisting(policy, args.file_path)
        const display = toDisplayPath(policy, full)
        const buffer = await readFileBuffer(full, {
          maxBytes: Math.max(settings.maxReadBytes, settings.maxImageBytes),
        })

        const mimeType = imageMimeType(buffer)
        if (mimeType) {
          if (buffer.length > settings.maxImageBytes) {
            return failure(
              `图片 ${buffer.length} 字节，超过视觉读取上限 ${settings.maxImageBytes}；`
              + '请压缩或裁剪后再读，或在 tool-fs 配置里调大 maxImageBytes',
            )
          }
          const kb = Math.max(1, Math.round(buffer.length / 1024))
          return {
            ...success(
              `图片已读取并作为附件返回：${display}（${mimeType}，${kb} KB）。请直接查看图片内容。`,
              { path: display, mediaType: mimeType, bytes: buffer.length },
            ),
            images: [{ mediaType: mimeType, data: buffer.toString('base64'), name: basename(full) }],
          }
        }

        const unsupported = unsupportedImageFormat(buffer)
        if (unsupported) {
          return failure(`${unsupported} 暂不支持直接视觉读取，请先转成 PNG/JPEG/WebP/GIF`)
        }
        if (buffer.length > settings.maxReadBytes) {
          return failure(
            `文件 ${buffer.length} 字节，超过单次读取上限 ${settings.maxReadBytes}；`
            + '可在 tool-fs 配置里调大 maxReadBytes',
          )
        }
        if (buffer.includes(0)) return failure('二进制文件不支持读取')
        const text = buffer.toString('utf8')
        if (text === '') return success(`(空文件) ${display}`, { path: display, totalLines: 0 })

        const lines = text.split('\n')
        const start = Math.max(1, Math.trunc(args.offset ?? 1))
        const limit = Math.min(
          Math.max(1, Math.trunc(args.limit ?? settings.maxReadLines)),
          settings.maxReadLines,
        )
        const slice = lines.slice(start - 1, start - 1 + limit)
        if (slice.length === 0) {
          return failure(`起始行 ${start} 超出文件范围（共 ${lines.length} 行）`)
        }

        const end = start + slice.length - 1
        const body = slice
          .map((line, index) => `${String(start + index).padStart(5, ' ')}→${line}`)
          .join('\n')
        const footer = end < lines.length
          ? `\n\n… 共 ${lines.length} 行，已显示 ${start}-${end}；用 offset=${end + 1} 继续`
          : ''
        return success(body + footer, { path: display, totalLines: lines.length, range: [start, end] })
      })
    },
  }
}

/** 修改前快照：用于不依赖 Git 的会话级 Diff。 */
async function captureSnapshot(
  snapshots: FsSnapshotStore,
  exec: ToolExecutionContext,
  full: string,
  before: string | undefined,
): Promise<void> {
  const snapshot = await snapshots.capture({
    sessionId: exec.sessionId,
    path: full,
    ...(before === undefined ? {} : { before }),
  })
  if (!snapshot.saved) return
  await exec.emit('fs/snapshot', {
    sessionId: exec.sessionId,
    path: full,
    ref: snapshot.ref,
  })
}

function writeTool(settings: FsSettings, snapshots: FsSnapshotStore): ToolDefinition<WriteArgs> {
  return {
    name: 'write',
    description: '写入文本文件（覆盖原内容）；父目录不存在会自动创建。'
      + '只能写会话工作区与附加目录，工作区之外只允许读取。',
    parameters: {
      file_path: { type: 'string', required: true, description: '目标文件路径' },
      content: { type: 'string', required: true, description: '完整文件内容' },
    },
    execute(args, exec) {
      return guarded(async () => {
        const policy = policyFor(exec, settings)
        const full = await resolveForWrite(policy, args.file_path)
        const before = await readExistingText(full)
        await captureSnapshot(snapshots, exec, full, before)
        await mkdir(dirname(full), { recursive: true })
        await writeFile(full, args.content, 'utf8')

        const display = toDisplayPath(policy, full)
        const bytes = Buffer.byteLength(args.content, 'utf8')
        const lines = args.content === '' ? 0 : args.content.split('\n').length
        return success(`已写入 ${display}（${bytes} 字节，${lines} 行）`, {
          path: display,
          bytes,
          lines,
          changes: [changeOf(display, full, before, args.content)],
        })
      })
    },
  }
}

function editTool(settings: FsSettings, snapshots: FsSnapshotStore): ToolDefinition<EditArgs> {
  return {
    name: 'edit',
    description: '把文件里的一段原文替换成新内容。old_string 必须与文件内容逐字符一致；'
      + '匹配多处时需要更长的上下文，或设置 replace_all。只能改会话工作区与附加目录内的文件。',
    parameters: {
      file_path: { type: 'string', required: true, description: '目标文件路径' },
      old_string: { type: 'string', required: true, description: '要被替换的原文，需逐字符一致' },
      new_string: { type: 'string', required: true, description: '替换后的内容' },
      replace_all: { type: 'boolean', description: '匹配到多处时是否全部替换；默认只允许唯一匹配' },
    },
    execute(args, exec) {
      return guarded(async () => {
        if (!args.old_string) return failure('old_string 不能为空；要整体重写请用 write')

        const policy = policyFor(exec, settings)
        const full = await resolveExisting(policy, args.file_path)
        const text = await readTextFile(full, { maxBytes: settings.maxReadBytes })

        const matches = countOccurrences(text, args.old_string)
        if (matches === 0) {
          return failure('未找到要替换的原文。先用 read 确认内容（注意缩进、换行与全角半角）后再试')
        }
        if (matches > 1 && !args.replace_all) {
          return failure(`原文匹配到 ${matches} 处；请补充上下文使其唯一，或设置 replace_all=true 全部替换`)
        }

        const next = args.replace_all
          ? text.split(args.old_string).join(args.new_string)
          : replaceFirst(text, args.old_string, args.new_string)
        if (next === text) return failure('替换前后内容相同，未写盘')

        await captureSnapshot(snapshots, exec, full, text)
        await writeFile(full, next, 'utf8')
        const replaced = args.replace_all ? matches : 1
        const display = toDisplayPath(policy, full)
        return success(`已替换 ${replaced} 处: ${display}`, {
          replaced,
          path: display,
          changes: [changeOf(display, full, text, next)],
        })
      })
    },
  }
}

function globTool(settings: FsSettings): ToolDefinition<GlobArgs> {
  return {
    name: 'glob',
    description: '按 glob 模式列出文件（不含目录），如 "**/*.ts"、"src/*.md"。'
      + 'node_modules、.git 等目录默认跳过。',
    parameters: {
      pattern: { type: 'string', required: true, description: 'glob 模式，相对搜索根目录' },
      path: { type: 'string', description: '搜索根目录；默认会话工作目录，也接受工作区之外的绝对路径（只读）' },
    },
    execute(args, exec) {
      return guarded(async () => {
        if (isAbsolute(args.pattern) || args.pattern.split(/[\\/]/).includes('..')) {
          return failure('pattern 必须是搜索根目录内的相对模式，不支持绝对路径或 ..')
        }

        const policy = readPolicyFor(exec, settings)
        const root = args.path ? await resolveExisting(policy, args.path) : policy.cwd
        const matches: string[] = []

        for await (const entry of globFiles(args.pattern, { cwd: root })) {
          const normalized = entry.split(sep).join('/')
          if (normalized.split('/').some((part) => settings.ignored.has(part))) continue
          const info = await stat(resolve(root, entry)).catch(() => undefined)
          if (!info?.isFile()) continue
          matches.push(normalized)
          if (matches.length >= settings.maxSearchResults) break
        }

        if (matches.length === 0) return success('（没有匹配的文件）')
        matches.sort()
        const truncated = matches.length >= settings.maxSearchResults
          ? `\n\n… 结果已截断到 ${settings.maxSearchResults} 条`
          : ''
        return success(matches.join('\n') + truncated, { count: matches.length })
      })
    },
  }
}

function grepTool(settings: FsSettings): ToolDefinition<GrepArgs> {
  return {
    name: 'grep',
    description: '按正则搜索文件内容，返回 路径:行号: 内容。可用 glob 限定搜索的文件范围。',
    parameters: {
      pattern: { type: 'string', required: true, description: 'JavaScript 正则表达式' },
      path: { type: 'string', description: '搜索根目录；默认会话工作目录，也接受工作区之外的绝对路径（只读）' },
      glob: { type: 'string', description: '只搜索匹配该 glob 的文件，如 "**/*.ts"' },
      ignore_case: { type: 'boolean', description: '忽略大小写' },
    },
    execute(args, exec) {
      return guarded(async () => {
        let regex: RegExp
        try {
          regex = new RegExp(args.pattern, args.ignore_case ? 'i' : '')
        } catch (error) {
          return failure(`正则表达式无效: ${errorMessage(error)}`)
        }

        const policy = readPolicyFor(exec, settings)
        const root = args.path ? await resolveExisting(policy, args.path) : policy.cwd
        const results: string[] = []
        let scanned = 0

        const searchFile = async (full: string): Promise<boolean> => {
          const info = await stat(full)
          if (!info.isFile() || info.size > settings.maxReadBytes) return true
          const buffer = await readFile(full)
          if (buffer.includes(0)) return true
          scanned += 1

          const lines = buffer.toString('utf8').split('\n')
          for (let index = 0; index < lines.length; index += 1) {
            const line = lines[index] ?? ''
            if (!regex.test(line)) continue
            results.push(`${toDisplayPath(policy, full)}:${index + 1}: ${line.trim()}`)
            if (results.length >= settings.maxSearchResults) return false
          }
          return true
        }

        if (args.glob) {
          for await (const entry of globFiles(args.glob, { cwd: root })) {
            if (results.length >= settings.maxSearchResults) break
            if (entry.split(/[\\/]/).some((part) => settings.ignored.has(part))) continue
            const keepGoing = await searchFile(resolve(root, entry))
            if (!keepGoing) break
          }
        } else {
          await walkFiles(root, settings.ignored, searchFile)
        }

        if (results.length === 0) return success(`没有匹配（已扫描 ${scanned} 个文件）`)
        const truncated = results.length >= settings.maxSearchResults
          ? `\n\n… 结果已截断到 ${settings.maxSearchResults} 条`
          : ''
        return success(`${results.join('\n')}${truncated}`, { count: results.length, scanned })
      })
    },
  }
}

function countOccurrences(text: string, needle: string): number {
  let count = 0
  let index = text.indexOf(needle)
  while (index !== -1) {
    count += 1
    index = text.indexOf(needle, index + needle.length)
  }
  return count
}

/** 只替换第一处；不用 String.replace，避免 new_string 里的 $& 之类被当成模式。 */
function replaceFirst(text: string, needle: string, replacement: string): string {
  const index = text.indexOf(needle)
  return text.slice(0, index) + replacement + text.slice(index + needle.length)
}
