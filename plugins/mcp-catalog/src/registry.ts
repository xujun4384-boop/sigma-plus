import type { McpCatalogEntry, McpServerTemplate, McpTransportName } from './catalog.ts'

/**
 * 官方 MCP Registry 适配器。
 * registry 的返回结构与 mcpServers 不同：远程 server 在 remotes 里，
 * 本地 server 在 packages 里（npm / pypi / oci），字段名也不一样，
 * 这里只做「注册表 → 目录条目」的结构映射。
 */

export const OFFICIAL_REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0/servers?version=latest'

const PAGE_SIZE = 100
const MAX_PAGES = 2
const KNOWN_RUNTIMES = new Set(['npx', 'uvx', 'docker'])

export async function loadRegistry(url: string, timeoutMs: number): Promise<McpCatalogEntry[]> {
  const entries: McpCatalogEntry[] = []
  let cursor: string | undefined

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const target = new URL(url)
    if (!target.searchParams.has('limit')) target.searchParams.set('limit', String(PAGE_SIZE))
    if (cursor) target.searchParams.set('cursor', cursor)

    const response = await fetch(target, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const payload = await response.json() as unknown
    entries.push(...parseRegistryServers(payload, sourceLabel(url)))

    cursor = nextCursorOf(payload)
    if (!cursor) break
  }

  return entries
}

/** 解析一页 registry 响应；兼容 `{server: …}` 包装与直接平铺两种写法。 */
export function parseRegistryServers(payload: unknown, source: string): McpCatalogEntry[] {
  const record = isRecord(payload) ? payload : undefined
  const list = Array.isArray(payload)
    ? payload
    : Array.isArray(record?.servers)
      ? record.servers
      : []

  const parsed: Array<{ entry: McpCatalogEntry; latest: boolean }> = []
  for (const item of list) {
    const server = unwrap(item)
    if (!server) continue
    const name = asString(server.name)
    if (!name) continue
    const official = officialMeta(item)
    if (asString(official?.status) === 'deleted') continue
    const config = toTemplate(server)
    if (!config) continue

    const title = asString(server.title)
    const description = asString(server.description)
    parsed.push({
      latest: official?.isLatest === true,
      entry: {
        id: registryId(name),
        name: title ?? name,
        ...(description ? { description } : {}),
        source,
        config,
      },
    })
  }
  return dedupe(parsed)
}

function toTemplate(server: Record<string, unknown>): McpServerTemplate | undefined {
  const remotes = Array.isArray(server.remotes) ? server.remotes : []
  for (const remote of remotes) {
    if (!isRecord(remote)) continue
    const url = asString(remote.url)
    const transport = normalizeRemoteType(asString(remote.type))
    if (!url || !transport) continue
    const headers = headerRecord(remote.headers)
    return {
      transport,
      url,
      ...(headers ? { headers } : {}),
    }
  }

  const packages = Array.isArray(server.packages) ? server.packages : []
  for (const item of packages) {
    if (!isRecord(item)) continue
    const template = packageTemplate(item)
    if (template) return template
  }
  return undefined
}

function packageTemplate(pkg: Record<string, unknown>): McpServerTemplate | undefined {
  const identifier = asString(pkg.identifier)
  if (!identifier) return undefined
  const runtime = pickRuntime(asString(pkg.registryType), asString(pkg.runtimeHint))
  if (!runtime) return undefined

  const version = asString(pkg.version)
  const pinned = version ? `${identifier}@${version}` : identifier
  const runtimeArgs = resolveArgs(pkg.runtimeArguments)
  const packageArgs = resolveArgs(pkg.packageArguments)
  const env = envRecord(pkg.environmentVariables)

  const args = runtime === 'docker'
    ? ['run', '-i', '--rm', ...runtimeArgs, pinned, ...packageArgs]
    : [...(runtime === 'npx' ? ['-y'] : []), ...runtimeArgs, pinned, ...packageArgs]

  return {
    command: runtime,
    args,
    ...(env ? { env } : {}),
  }
}

function pickRuntime(registryType: string | undefined, hint: string | undefined): string | undefined {
  const first = hint?.trim().split(/\s+/u)[0]?.toLowerCase()
  if (first && KNOWN_RUNTIMES.has(first)) return first
  switch (registryType?.toLowerCase()) {
    case 'npm': return 'npx'
    case 'pypi': return 'uvx'
    case 'oci': return 'docker'
    default: return undefined
  }
}

function resolveArgs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const output: string[] = []
  for (const item of raw) {
    if (typeof item === 'string') {
      output.push(item)
      continue
    }
    if (!isRecord(item)) continue
    const value = asString(item.value) ?? asString(item.valueHint)
    const name = asString(item.name)
    if (item.type === 'named' && name) {
      output.push(name)
      if (value !== undefined) output.push(value)
      continue
    }
    if (value !== undefined) output.push(value)
  }
  return output
}

function envRecord(raw: unknown): Record<string, string> | undefined {
  if (!Array.isArray(raw)) return undefined
  const env: Record<string, string> = {}
  for (const item of raw) {
    if (!isRecord(item)) continue
    const name = asString(item.name)
    if (!name) continue
    const value = asString(item.value)
    if (value !== undefined) env[name] = value
    else if (item.isRequired === true || item.isSecret === true) env[name] = credentialRef(name)
  }
  return Object.keys(env).length > 0 ? env : undefined
}

function headerRecord(raw: unknown): Record<string, string> | undefined {
  if (!Array.isArray(raw)) return undefined
  const headers: Record<string, string> = {}
  for (const item of raw) {
    if (!isRecord(item)) continue
    const name = asString(item.name)
    if (!name) continue
    const value = asString(item.value)
    if (value !== undefined) headers[name] = value
    else if (item.isRequired === true || item.isSecret === true) headers[name] = credentialRef(name)
  }
  return Object.keys(headers).length > 0 ? headers : undefined
}

function credentialRef(name: string): string {
  return `\${credential:${name}}`
}

function normalizeRemoteType(type: string | undefined): McpTransportName | undefined {
  if (!type) return undefined
  const key = type.toLowerCase().replace(/[-_]/gu, '')
  if (key === 'sse') return 'sse'
  if (key === 'streamablehttp' || key === 'http') return 'http'
  return undefined
}

function unwrap(item: unknown): Record<string, unknown> | undefined {
  if (!isRecord(item)) return undefined
  return isRecord(item.server) ? item.server : item
}

function nextCursorOf(payload: unknown): string | undefined {
  if (!isRecord(payload)) return undefined
  const metadata = isRecord(payload.metadata) ? payload.metadata : undefined
  return asString(metadata?.nextCursor) ?? asString(payload.nextCursor)
}

function sourceLabel(url: string): string {
  try {
    return `registry:${new URL(url).host}`
  } catch {
    return `registry:${url}`
  }
}

/** registry 名是反向域名（含 / 与 .），这里压成可用作 server id 的形式。 */
function registryId(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9_-]/gu, '_')
    .replace(/_+/gu, '_')
    .replace(/^_+|_+$/gu, '')
  return (cleaned || 'registry_server').slice(0, 64)
}

/** 同一个 server 的多个版本只留一个：优先 isLatest，其次先到先得。 */
function dedupe(items: Array<{ entry: McpCatalogEntry; latest: boolean }>): McpCatalogEntry[] {
  const merged = new Map<string, { entry: McpCatalogEntry; latest: boolean }>()
  for (const item of items) {
    const previous = merged.get(item.entry.id)
    if (!previous || item.latest) merged.set(item.entry.id, item)
  }
  return [...merged.values()].map((item) => item.entry)
}

/** registry 官方元数据：版本新旧、删除状态都在这里。 */
function officialMeta(item: unknown): Record<string, unknown> | undefined {
  if (!isRecord(item)) return undefined
  const meta = isRecord(item._meta) ? item._meta : undefined
  if (!meta) return undefined
  const official = meta['io.modelcontextprotocol.registry/official']
  return isRecord(official) ? official : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}
