/**
 * 本机记忆 MCP server（stdio，一行一条 JSON-RPC）。
 *
 * 只读地暴露 client_memory 目录下的 Markdown 记忆：用户画像、偏好、关系、
 * 经历等。目录由 CLIENT_MEMORY_DIR 指定；指向应用根目录时自动使用其 memory/。
 *
 * 所有读取都限制在记忆目录内：拒绝路径逃逸、拒绝非 .md、拒绝符号链接。
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

const SERVER_INFO = { name: 'sigma-client-memory', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const MAX_FILE_BYTES = 1024 * 1024
const MAX_READ_CHARS = 60000
const MAX_MATCHES = 50
const MAX_LINE_CHARS = 400
const MAX_FILES = 200

const ROOT = resolveRoot()

const TOOLS = [
  {
    name: 'overview',
    description: '列出本机 client_memory 记忆目录里的 Markdown 文件与章节。'
      + '需要了解用户本人（背景、偏好、关系、目标、表达习惯）时先调用它，再按需读取具体文件；不要一次性读入全部记忆。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
  {
    name: 'read',
    description: '读取一个记忆文件，可用 heading 只读某一节。'
      + '记忆含个人隐私：只在当前任务确实需要时使用，回复中不要罗列无关隐私，也不要说明内容来自记忆库。',
    inputSchema: {
      type: 'object',
      required: ['path'],
      additionalProperties: false,
      properties: {
        path: { type: 'string', description: '相对记忆目录的文件路径，例如 profile.md 或 journal/2026-11-14.md' },
        heading: { type: 'string', description: '只读取这个标题下的内容（章节名，不含 #）' },
        offset: { type: 'integer', minimum: 1, description: '从第几行开始读（从 1 计数）' },
        limit: { type: 'integer', minimum: 1, description: '最多读取多少行' },
      },
    },
  },
  {
    name: 'grep',
    description: '用正则搜索记忆文本，返回 文件:行号 的命中行，用于定位特定事实。'
      + '没有命中时换更短的关键词或先看 overview 的章节名。',
    inputSchema: {
      type: 'object',
      required: ['pattern'],
      additionalProperties: false,
      properties: {
        pattern: { type: 'string', description: 'JavaScript 正则表达式' },
        path_prefix: { type: 'string', description: '只在匹配该前缀的文件里搜索，例如 journal/' },
        ignore_case: { type: 'boolean', default: true, description: '是否忽略大小写' },
        context_lines: { type: 'integer', minimum: 0, maximum: 3, default: 0, description: '命中行前后附带的上下文行数' },
        max_results: { type: 'integer', minimum: 1, maximum: MAX_MATCHES, default: 20, description: '最多返回多少条命中' },
      },
    },
  },
]

function resolveRoot() {
  const fromEnv = ['CLIENT_MEMORY_DIR', 'CLIENT_MEMORY_ROOT', 'MEMORY_DIR']
    .map((key) => process.env[key])
    .find((value) => typeof value === 'string' && value.trim() !== '')
  const candidate = fromEnv ? resolve(fromEnv.trim()) : resolve(process.cwd(), 'client_memory')
  // 允许把目录指到应用根目录：自动下探到它的 memory/。
  try {
    if (!candidate.toLowerCase().endsWith(`${sep}memory`) && statSync(join(candidate, 'memory')).isDirectory()) {
      return join(candidate, 'memory')
    }
  } catch {
    // 没有 memory/ 子目录时按原路径使用。
  }
  return candidate
}

function rootError() {
  return `记忆目录不存在或不可读：${ROOT}。`
    + '请在 MCP 设置里把 client-memory 的 CLIENT_MEMORY_DIR 指向存放 .md 记忆的目录（或它的上级应用目录）。'
}

function assertRoot() {
  if (!existsSync(ROOT)) throw new Error(rootError())
}

/** 递归列出 .md；跳过隐藏文件/目录与符号链接，避免越界。 */
function listFiles() {
  assertRoot()
  const files = []
  const walk = (dir, rel) => {
    if (files.length >= MAX_FILES) return
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      if (files.length >= MAX_FILES) return
      if (entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      const next = rel ? `${rel}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        walk(full, next)
        continue
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) continue
      files.push({ path: next, full })
    }
  }
  walk(ROOT, '')
  return files
}

function resolveFile(relativePath) {
  if (typeof relativePath !== 'string' || relativePath.trim() === '') {
    throw new Error('path 不能为空，例如 profile.md')
  }
  const rootReal = realpathSync(ROOT)
  const normalized = relativePath.trim().replace(/\\/gu, '/')
  if (isAbsolute(normalized)) throw new Error('path 必须是相对记忆目录的路径')
  const target = resolve(rootReal, normalized)
  const rel = relative(rootReal, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error('拒绝访问记忆目录以外的路径')
  }
  if (!target.toLowerCase().endsWith('.md')) throw new Error('只允许读取 .md 文件')
  let real
  try {
    real = realpathSync(target)
  } catch {
    throw new Error(`记忆文件不存在: ${normalized}`)
  }
  const realRel = relative(rootReal, real)
  if (realRel === '' || realRel.startsWith('..') || isAbsolute(realRel)) {
    throw new Error('拒绝访问记忆目录以外的路径')
  }
  const stat = statSync(real)
  if (!stat.isFile()) throw new Error('不是文件')
  if (stat.size > MAX_FILE_BYTES) throw new Error('记忆文件超过 1MB，拒绝读取')
  return { full: real, size: stat.size, path: normalized }
}

function parseMeta(text) {
  const lines = text.split(/\r?\n/u)
  let title = ''
  let bodyStart = 0
  if (lines[0]?.trim() === '---') {
    for (let index = 1; index < lines.length; index += 1) {
      const line = lines[index]
      if (line.trim() === '---') {
        bodyStart = index + 1
        break
      }
      const match = /^title\s*:\s*(.+)$/iu.exec(line)
      if (match) title = match[1].trim().replace(/^["']|["']$/gu, '')
    }
  }
  if (!title) {
    const heading = lines.find((line) => /^#\s+/u.test(line))
    if (heading) title = heading.replace(/^#\s+/u, '').trim()
  }
  const headings = []
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^(#{1,6})\s+(.+)$/u.exec(lines[index])
    if (match) headings.push({ level: match[1].length, text: match[2].trim(), line: index + 1 })
  }
  return { title, headings, lines, bodyStart }
}

function formatSize(bytes) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function formatDate(stat) {
  return stat.mtime.toISOString().slice(0, 16).replace('T', ' ')
}

function overview() {
  const files = listFiles()
  if (files.length === 0) return `记忆目录里没有 .md 文件：${ROOT}`
  const lines = [`记忆目录: ${ROOT}`, `共 ${files.length} 个文件`, '']
  for (const file of files) {
    let stat
    let text
    try {
      stat = statSync(file.full)
      text = readFileSync(file.full, 'utf8')
    } catch {
      lines.push(`- ${file.path}（读取失败）`)
      continue
    }
    const meta = parseMeta(text)
    const headings = meta.headings
      .filter((item) => item.level >= 2)
      .slice(0, 12)
      .map((item) => item.text)
      .join(' / ')
    lines.push(`## ${file.path}`)
    lines.push(`标题: ${meta.title || '(无)'}`)
    lines.push(`大小: ${formatSize(stat.size)} · 更新: ${formatDate(stat)} · 行数: ${meta.lines.length}`)
    if (headings) lines.push(`章节: ${headings}`)
    lines.push('')
  }
  if (files.length >= MAX_FILES) lines.push(`（文件数达到上限 ${MAX_FILES}，其余未列出）`)
  return lines.join('\n').trim()
}

function readTool(args) {
  const target = resolveFile(args?.path)
  const text = readFileSync(target.full, 'utf8')
  const meta = parseMeta(text)
  const heading = typeof args?.heading === 'string' ? args.heading.trim() : ''
  let start = 0
  let end = meta.lines.length
  let label = ''

  if (heading) {
    const found = meta.headings.find((item) => item.text.toLowerCase() === heading.toLowerCase())
      ?? meta.headings.find((item) => item.text.toLowerCase().includes(heading.toLowerCase()))
    if (!found) {
      const available = meta.headings.map((item) => item.text).join('、') || '(无章节)'
      throw new Error(`没有找到章节「${heading}」。可用章节：${available}`)
    }
    start = found.line - 1
    const next = meta.headings.find((item) => item.line > found.line && item.level <= found.level)
    end = next ? next.line - 1 : meta.lines.length
    label = ` · 章节：${found.text}`
  } else {
    const offset = Number.isInteger(args?.offset) ? Math.max(1, args.offset) : 1
    const limit = Number.isInteger(args?.limit) ? args.limit : 400
    start = offset - 1
    end = Math.min(meta.lines.length, start + limit)
  }

  const slice = meta.lines.slice(start, end)
  let body = slice.join('\n')
  let truncated = false
  if (body.length > MAX_READ_CHARS) {
    body = body.slice(0, MAX_READ_CHARS)
    truncated = true
  }
  const header = `${target.path}${label}（第 ${start + 1}-${Math.min(end, meta.lines.length)} 行 / 共 ${meta.lines.length} 行）`
  return `${header}\n\n${body}${truncated ? '\n\n…（内容过长已截断；用 offset/limit 或 heading 继续）' : ''}`
}

function grepTool(args) {
  const pattern = typeof args?.pattern === 'string' ? args.pattern : ''
  if (!pattern) throw new Error('pattern 不能为空')
  let regex
  try {
    regex = new RegExp(pattern, args?.ignore_case === false ? 'u' : 'iu')
  } catch (error) {
    throw new Error(`正则不合法: ${error instanceof Error ? error.message : String(error)}`)
  }
  const prefix = typeof args?.path_prefix === 'string' ? args.path_prefix.replace(/\\/gu, '/') : ''
  const contextLines = Number.isInteger(args?.context_lines) ? Math.min(3, Math.max(0, args.context_lines)) : 0
  const maxResults = Number.isInteger(args?.max_results)
    ? Math.min(MAX_MATCHES, Math.max(1, args.max_results))
    : 20

  const files = listFiles().filter((file) => (prefix ? file.path.startsWith(prefix) : true))
  const output = []
  let matches = 0
  for (const file of files) {
    if (matches >= maxResults) break
    let lines
    try {
      lines = readFileSync(file.full, 'utf8').split(/\r?\n/u)
    } catch {
      continue
    }
    for (let index = 0; index < lines.length && matches < maxResults; index += 1) {
      const line = lines[index]
      regex.lastIndex = 0
      if (!regex.test(line)) continue
      matches += 1
      const from = Math.max(0, index - contextLines)
      const to = Math.min(lines.length - 1, index + contextLines)
      for (let cursor = from; cursor <= to; cursor += 1) {
        const value = lines[cursor].length > MAX_LINE_CHARS
          ? `${lines[cursor].slice(0, MAX_LINE_CHARS)}…`
          : lines[cursor]
        output.push(`${file.path}:${cursor + 1}:${cursor === index ? ' ' : '~'}${value}`)
      }
      if (contextLines > 0) output.push('--')
    }
  }
  if (output.length === 0) return `没有匹配「${pattern}」的内容`
  if (matches >= maxResults) output.push(`（达到 ${maxResults} 条上限，缩小 pattern 或 path_prefix 继续）`)
  return output.join('\n')
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function respond(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function callTool(name, args) {
  if (name === 'overview') return overview()
  if (name === 'read') return readTool(args)
  if (name === 'grep') return grepTool(args)
  throw new Error(`未知工具: ${String(name)}`)
}

async function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') {
    respond(id, {
      protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
    return
  }
  if (method === 'notifications/initialized') return
  if (method === 'ping') {
    respond(id, {})
    return
  }
  if (method === 'tools/list') {
    respond(id, { tools: TOOLS })
    return
  }
  if (method === 'tools/call') {
    try {
      const text = callTool(params?.name, params?.arguments ?? {})
      respond(id, { content: [{ type: 'text', text }] })
    } catch (error) {
      respond(id, {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })
    }
    return
  }
  if (id !== undefined) respondError(id, -32601, `不支持的方法: ${String(method)}`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\n')
    if (newline < 0) break
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      respondError(null, -32700, 'JSON 解析失败')
      continue
    }
    void handle(message).catch((error) => {
      if (message?.id !== undefined) {
        respondError(message.id, -32603, error instanceof Error ? error.message : String(error))
      }
    })
  }
})
process.stdin.on('end', () => process.exit(0))
