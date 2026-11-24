import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Logger } from '@sigma-plus/core'

/** 组件来源：目录（开发/内网）或 tar.gz 压缩包。 */
export interface MarketSource {
  dir?: string
  url?: string
  sha256?: string
}

/** 文件型组件：插件安装到插件目录，技能安装到技能目录。 */
export interface MarketFileComponent {
  type: 'plugin' | 'skill'
  /** 组件 id；省略时用包 id。 */
  id?: string
  source: MarketSource
}

/** MCP 组件：只声明配置，由宿主写入 mcp-client。 */
export interface MarketMcpComponent {
  type: 'mcp'
  id?: string
  config: Record<string, unknown>
}

export type MarketComponent = MarketFileComponent | MarketMcpComponent

/**
 * 市场里的最小单位是「能力包」：一个包可以同时带 MCP、技能和插件。
 * 安装/卸载以包为单位，组件由安装器按类型落地。
 */
export interface MarketEntry {
  id: string
  name: string
  version: string
  description?: string
  author?: string
  homepage?: string
  /** 展示用的大类；组件类型才是安装依据。 */
  kind?: string
  /**
   * 官方清单标记：只有 trusted 条目才允许安装携带浏览器 UI 代码的插件。
   * UI 代码能拿到完整宿主桥，不能由任意第三方清单自动获得。
   */
  trusted?: boolean
  permissions?: string[]
  components: MarketComponent[]
  /** 来自哪份清单，界面用来区分多个市场。 */
  catalog: string
}

export interface MarketCatalogConfig {
  /** 清单地址：本地文件或 http(s) URL。 */
  sources?: string[]
  timeoutMs?: number
}

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u

/**
 * 读取并合并多份市场清单。单份清单坏掉只跳过它，
 * 同 id 的条目后一个清单覆盖前一个。
 */
export async function loadCatalogs(
  sources: readonly string[],
  timeoutMs: number,
  logger: Logger,
): Promise<MarketEntry[]> {
  const merged = new Map<string, MarketEntry>()
  for (const source of sources) {
    let entries: MarketEntry[]
    try {
      entries = await loadCatalog(source, timeoutMs, logger)
    } catch (error) {
      logger.warn(`插件市场清单不可用，已跳过: ${source}`, error)
      continue
    }
    for (const entry of entries) merged.set(entry.id, entry)
  }
  return [...merged.values()].sort((left, right) => left.name.localeCompare(right.name))
}

async function loadCatalog(source: string, timeoutMs: number, logger: Logger): Promise<MarketEntry[]> {
  if (/^https?:\/\//iu.test(source)) {
    const response = await fetch(source, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return parseCatalog(await response.text(), source, new URL(source), logger)
  }
  const file = isAbsolute(source) ? source : resolve(source)
  return parseCatalog(await readFile(file, 'utf8'), file, undefined, logger)
}

function parseCatalog(
  text: string,
  label: string,
  baseUrl: URL | undefined,
  logger: Logger,
): MarketEntry[] {
  const parsed = JSON.parse(text) as unknown
  const list = Array.isArray(parsed)
    ? parsed
    : isObject(parsed) && Array.isArray(parsed.plugins)
      ? parsed.plugins
      : undefined
  if (!list) throw new Error('清单结构应为数组或 { "plugins": [...] }')

  const entries: MarketEntry[] = []
  for (const item of list) {
    const entry = normalizeEntry(item, label, baseUrl)
    if (!entry) {
      logger.warn(`市场清单里有无法识别的条目，已跳过: ${label}`)
      continue
    }
    entries.push(entry)
  }
  return entries
}

function normalizeEntry(
  value: unknown,
  label: string,
  baseUrl: URL | undefined,
): MarketEntry | undefined {
  if (!isObject(value)) return undefined
  const id = typeof value.id === 'string' ? value.id : ''
  const version = typeof value.version === 'string' ? value.version : ''
  if (!ID_PATTERN.test(id) || !version) return undefined

  // 新格式：components 明确声明每个组件；旧格式的 source 归一成单个插件组件。
  const rawComponents = Array.isArray(value.components)
    ? value.components
    : value.source !== undefined
      ? [{ type: 'plugin', source: value.source }]
      : []
  const components: MarketComponent[] = []
  const seen = new Set<string>()
  for (const raw of rawComponents) {
    const component = normalizeComponent(raw, label, baseUrl)
    if (!component) continue
    const key = `${component.type}:${component.id ?? id}`
    if (seen.has(key)) continue
    seen.add(key)
    components.push(component)
  }
  if (components.length === 0) return undefined

  const name = typeof value.name === 'string' && value.name ? value.name : id
  const permissions = Array.isArray(value.permissions)
    ? value.permissions.filter((item): item is string => typeof item === 'string')
    : undefined

  return {
    id,
    name,
    version,
    components,
    catalog: label,
    ...(typeof value.description === 'string' ? { description: value.description } : {}),
    ...(typeof value.author === 'string' ? { author: value.author } : {}),
    ...(typeof value.homepage === 'string' ? { homepage: value.homepage } : {}),
    ...(typeof value.kind === 'string' ? { kind: value.kind } : {}),
    ...(value.trusted === true ? { trusted: true } : {}),
    ...(permissions ? { permissions } : {}),
  }
}

function normalizeComponent(
  value: unknown,
  label: string,
  baseUrl: URL | undefined,
): MarketComponent | undefined {
  if (!isObject(value)) return undefined
  const type = value.type
  const id = typeof value.id === 'string' && value.id ? value.id : undefined
  if (type === 'mcp') {
    if (!isObject(value.config)) return undefined
    return { type: 'mcp', ...(id ? { id } : {}), config: value.config }
  }
  if (type !== 'plugin' && type !== 'skill') return undefined
  const source = normalizeSource(value.source, label, baseUrl)
  if (!source) return undefined
  return { type, ...(id ? { id } : {}), source }
}

function normalizeSource(
  value: unknown,
  label: string,
  baseUrl: URL | undefined,
): MarketSource | undefined {
  if (!isObject(value)) return undefined
  const dir = typeof value.dir === 'string' && value.dir ? value.dir : undefined
  const url = typeof value.url === 'string' && value.url ? value.url : undefined
  if (!dir && !url) return undefined

  let resolvedDir: string | undefined
  let resolvedUrl: string | undefined
  try {
    if (dir) resolvedDir = resolveDir(dir, label, baseUrl)
    if (url) resolvedUrl = resolveUrl(url, baseUrl)
  } catch {
    return undefined
  }
  return {
    ...(resolvedDir ? { dir: resolvedDir } : {}),
    ...(resolvedUrl ? { url: resolvedUrl } : {}),
    ...(typeof value.sha256 === 'string' && value.sha256 ? { sha256: value.sha256 } : {}),
  }
}

/** 相对目录按清单位置解析；file: URL 也折算成本地路径。 */
function resolveDir(dir: string, label: string, baseUrl: URL | undefined): string {
  if (dir.startsWith('file:')) return fileURLToPath(dir)
  if (isAbsolute(dir)) return dir
  if (baseUrl) return fileURLToPath(new URL(dir, baseUrl))
  return resolve(dirname(label), dir)
}

function resolveUrl(url: string, baseUrl: URL | undefined): string {
  if (/^[a-z][a-z0-9+.-]*:/iu.test(url)) return url
  if (!baseUrl) throw new Error(`相对地址缺少基准: ${url}`)
  return new URL(url, baseUrl).toString()
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 组件落地时使用的 id：组件 id 优先，否则沿用包 id。 */
export function entryIdOfComponent(entryId: string, component: MarketComponent): string {
  return component.id ?? entryId
}
