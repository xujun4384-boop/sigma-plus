import { readFile } from 'node:fs/promises'
import type { Logger } from '@sigma-plus/core'
import { OFFICIAL_REGISTRY_URL, loadRegistry } from './registry.ts'

/**
 * MCP 目录：把「内置模板」与「外部 mcpServers JSON」统一成同一种条目。
 * 目录只负责发现与解析，安装动作由调用方写进 mcp-client 的配置里。
 */

export type McpTransportName = 'stdio' | 'http' | 'sse'

export interface McpServerTemplate {
  transport?: McpTransportName
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  enabled?: boolean
  timeoutMs?: number
  toolPrefix?: string
}

export interface McpCatalogEntry {
  id: string
  name: string
  description?: string
  /** 来源标签：builtin / file:… / url:… */
  source: string
  config: McpServerTemplate
}

export interface McpCatalogConfig {
  builtin?: boolean
  /** 本地 JSON 路径或 http(s) 地址，内容为 mcpServers 格式。 */
  sources?: string[]
  /** 官方 MCP Registry，默认开启。 */
  officialRegistry?: boolean
  /** 额外的 registry 端点（结构与官方相同的 /v0/servers）。 */
  registries?: string[]
  timeoutMs?: number
}

export interface McpCatalogService {
  list(): Promise<McpCatalogEntry[]>
  /** 是否还有 registry 在后台拉取：UI 据此做渐进刷新。 */
  pending(): boolean
  /** 解析一份 mcpServers JSON（Claude / Cursor / VS Code 写法均可）。 */
  parse(text: string): McpCatalogEntry[]
}

export const BUILTIN_ENTRIES: readonly McpCatalogEntry[] = [
  {
    id: 'deepwiki',
    name: 'DeepWiki',
    description: '公共的代码仓库知识库，远程 HTTP 接入，无需本地运行时',
    source: 'builtin',
    config: { transport: 'http', url: 'https://mcp.deepwiki.com/mcp' },
  },
  {
    id: 'filesystem',
    name: 'Filesystem',
    description: '读写本地目录；安装后把 .mcp.json 里的路径改成要开放的目录',
    source: 'builtin',
    config: {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', '.'],
    },
  },
  {
    id: 'memory',
    name: 'Memory',
    description: '基于知识图谱的长期记忆，数据保存在本地',
    source: 'builtin',
    config: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-memory'] },
  },
  {
    id: 'sequential-thinking',
    name: 'Sequential Thinking',
    description: '把复杂问题拆成可回溯的思考步骤',
    source: 'builtin',
    config: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-sequential-thinking'] },
  },
  {
    id: 'github',
    name: 'GitHub',
    description: '仓库、Issue、PR 操作；需要 GitHub Personal Access Token',
    source: 'builtin',
    config: {
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-github'],
      env: { GITHUB_PERSONAL_ACCESS_TOKEN: '${credential:GITHUB_TOKEN}' },
    },
  },
  {
    id: 'playwright',
    name: 'Playwright',
    description: '浏览器自动化：导航、点击、截图',
    source: 'builtin',
    config: { command: 'npx', args: ['-y', '@playwright/mcp@latest'] },
  },
  {
    id: 'everything',
    name: 'Everything（示例）',
    description: '官方示例 server，用来验证 MCP 链路是否通畅',
    source: 'builtin',
    config: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-everything'] },
  },
]

export function createCatalogService(config: McpCatalogConfig, logger: Logger): McpCatalogService {
  return {
    parse: parseMcpServers,
    pending: () => registryPending.size > 0,
    async list(): Promise<McpCatalogEntry[]> {
      const groups: McpCatalogEntry[][] = []
      if (config.builtin !== false) groups.push([...BUILTIN_ENTRIES])
      for (const source of config.sources ?? []) {
        try {
          groups.push(await loadSource(source, config.timeoutMs ?? 15_000))
        } catch (error) {
          logger.warn(`MCP 目录源读取失败: ${source}`, error)
        }
      }
      for (const url of registryUrls(config)) {
        groups.push(await registryEntries(url, config.timeoutMs ?? 8_000, logger))
      }
      return mergeEntries(groups)
    },
  }
}

function registryUrls(config: McpCatalogConfig): string[] {
  const urls = [
    ...(config.officialRegistry === false ? [] : [OFFICIAL_REGISTRY_URL]),
    ...(config.registries ?? []),
  ]
  return [...new Set(urls.filter(Boolean))]
}

/** 市场列表不常变，短时间缓存避免每次开设置页都打一遍 registry。 */
const REGISTRY_CACHE_TTL_MS = 5 * 60_000
/** 首次打开设置页最多等这么久；超时先展示本地条目，registry 在后台继续拉。 */
const REGISTRY_WAIT_MS = 2_500
const registryCache = new Map<string, { at: number; entries: McpCatalogEntry[] }>()
const registryInFlight = new Map<string, Promise<McpCatalogEntry[]>>()
const registryPending = new Set<string>()

async function registryEntries(
  url: string,
  timeoutMs: number,
  logger: Logger,
): Promise<McpCatalogEntry[]> {
  const cached = registryCache.get(url)
  if (cached && Date.now() - cached.at < REGISTRY_CACHE_TTL_MS) return cached.entries

  const fresh = await Promise.race([
    refreshRegistry(url, timeoutMs, logger),
    delay(REGISTRY_WAIT_MS).then(() => undefined),
  ])
  if (fresh === undefined) {
    // 先给本地条目，registry 在后台继续；UI 看到 pending 后会再拉一次。
    if (registryInFlight.has(url)) registryPending.add(url)
    return cached?.entries ?? []
  }
  return fresh
}

function refreshRegistry(url: string, timeoutMs: number, logger: Logger): Promise<McpCatalogEntry[]> {
  const existing = registryInFlight.get(url)
  if (existing) return existing

  const task = loadRegistry(url, timeoutMs)
    .then((entries) => {
      registryCache.set(url, { at: Date.now(), entries })
      return entries
    })
    .catch((error: unknown) => {
      logger.warn(`MCP registry 读取失败: ${url}`, error)
      // 失败也进缓存，避免离线时每次打开设置页都反复重试。
      registryCache.set(url, { at: Date.now(), entries: [] })
      return []
    })
    .finally(() => {
      registryInFlight.delete(url)
      registryPending.delete(url)
    })
  registryInFlight.set(url, task)
  return task
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

/** 后出现的条目覆盖同 id 的旧条目：外部源可以修正内置模板。 */
function mergeEntries(groups: McpCatalogEntry[][]): McpCatalogEntry[] {
  const merged = new Map<string, McpCatalogEntry>()
  for (const group of groups) {
    for (const entry of group) merged.set(entry.id, entry)
  }
  return [...merged.values()]
}

async function loadSource(source: string, timeoutMs: number): Promise<McpCatalogEntry[]> {
  const text = /^https?:\/\//iu.test(source)
    ? await fetchText(source, timeoutMs)
    : await readFile(source, 'utf8')
  const label = /^https?:\/\//iu.test(source) ? `url:${source}` : `file:${source}`
  return parseMcpServers(text).map((entry) => ({ ...entry, source: label }))
}

async function fetchText(url: string, timeoutMs: number): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`)
  }
  return await response.text()
}

export function parseMcpServers(text: string): McpCatalogEntry[] {
  const parsed = JSON.parse(text) as unknown
  const entries: McpCatalogEntry[] = []

  if (Array.isArray(parsed)) {
    for (const item of parsed) collectEntry(item, undefined, entries)
    return dedupe(entries)
  }

  if (parsed === null || typeof parsed !== 'object') {
    throw new Error('MCP 配置必须是 JSON 对象或数组')
  }

  const record = parsed as Record<string, unknown>
  const mcpServers = record.mcpServers
  if (mcpServers !== null && typeof mcpServers === 'object' && !Array.isArray(mcpServers)) {
    for (const [key, value] of Object.entries(mcpServers as Record<string, unknown>)) {
      collectEntry(value, key, entries)
    }
    return dedupe(entries)
  }

  const servers = record.servers
  if (Array.isArray(servers)) {
    for (const item of servers) collectEntry(item, undefined, entries)
    return dedupe(entries)
  }

  if (looksLikeServer(record)) {
    collectEntry(record, undefined, entries)
    return dedupe(entries)
  }

  for (const [key, value] of Object.entries(record)) {
    collectEntry(value, key, entries)
  }
  return dedupe(entries)
}

function dedupe(entries: McpCatalogEntry[]): McpCatalogEntry[] {
  const merged = new Map<string, McpCatalogEntry>()
  for (const entry of entries) merged.set(entry.id, entry)
  return [...merged.values()]
}

function collectEntry(value: unknown, fallbackId: string | undefined, output: McpCatalogEntry[]): void {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return
  const record = value as Record<string, unknown>

  const id = firstString(record.id, fallbackId, record.name)
  if (!id) return

  const config = toTemplate(record)
  if (!config) return

  output.push({
    id,
    name: firstString(record.name, record.title, fallbackId) ?? id,
    ...(typeof record.description === 'string' && record.description ? { description: record.description } : {}),
    source: 'import',
    config,
  })
}

function toTemplate(record: Record<string, unknown>): McpServerTemplate | undefined {
  const command = firstString(record.command)
  const url = firstString(record.url)
  if (!command && !url) return undefined

  const transport = normalizeTransport(firstString(record.transport), firstString(record.type))
  const args = toStringArray(record.args)
  const env = toStringRecord(record.env)
  const headers = toStringRecord(record.headers)
  const cwd = firstString(record.cwd)
  const toolPrefix = firstString(record.toolPrefix)
  const config: McpServerTemplate = {
    ...(transport ? { transport } : {}),
    ...(command ? { command } : {}),
    ...(url ? { url } : {}),
    ...(args ? { args } : {}),
    ...(env ? { env } : {}),
    ...(headers ? { headers } : {}),
    ...(cwd ? { cwd } : {}),
    ...(typeof record.timeoutMs === 'number' ? { timeoutMs: record.timeoutMs } : {}),
    ...(toolPrefix ? { toolPrefix } : {}),
    ...(typeof record.enabled === 'boolean' ? { enabled: record.enabled } : {}),
  }
  return config
}

/** 各家对 transport 的写法不同，只做命名归一，不改语义。 */
function normalizeTransport(...values: Array<string | undefined>): McpTransportName | undefined {
  for (const value of values) {
    if (!value) continue
    const key = value.toLowerCase().replace(/[-_]/gu, '')
    if (key === 'stdio') return 'stdio'
    if (key === 'sse') return 'sse'
    if (key === 'http' || key === 'streamablehttp') return 'http'
  }
  return undefined
}

function looksLikeServer(record: Record<string, unknown>): boolean {
  return 'command' in record || 'url' in record
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return undefined
}

function toStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  const items = value.filter((item): item is string => typeof item === 'string')
  return items.length > 0 ? items : undefined
}

function toStringRecord(value: unknown): Record<string, string> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const output: Record<string, string> = {}
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (typeof item === 'string') output[key] = item
  }
  return Object.keys(output).length > 0 ? output : undefined
}
