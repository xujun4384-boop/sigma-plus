import type {
  Context,
  CredentialStore,
  JsonSchema,
  KernelPaths,
  PluginRpcRegistry,
  ToolRegistry,
  ToolResult,
} from '@sigma-plus/core'
import { errorMessage } from '@sigma-plus/core'
import {
  McpClient,
  type McpCallToolResult,
  type McpContentBlock,
  type McpServerConfig,
  type McpToolInfo,
  type McpTransportKind,
} from './client.ts'
import { resolveCredentials, resolvePaths } from './resolve.ts'

export interface McpServerEntry extends McpServerConfig {
  enabled?: boolean
  toolPrefix?: string
}

export interface McpClientConfig {
  servers?: McpServerEntry[]
  strict?: boolean
}

/** 单个 server 的运行状态：UI 与排障都只读这份快照。 */
export interface McpServerStatus {
  id: string
  transport: McpTransportKind
  tools: string[]
  error?: string
}

export interface McpService {
  statuses(): McpServerStatus[]
}

interface McpCatalogService {
  list(): Promise<unknown[]>
  pending(): boolean
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    strict: { type: 'boolean', default: false },
    servers: {
      type: 'array',
      default: [],
      // 逐条校验交给 apply：单个坏 server 只跳过自己，不能让整个 mcp-client 配置校验失败。
      items: { type: 'object' },
    },
  },
}

export const inject = ['tools', 'credentials', 'rpc', 'paths']

type NormalizedServerEntry = McpServerEntry & { settingsSchema?: unknown[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 配置面板字段只保留 mcp-client / ui-mcp 认识的形状，未知字段直接丢弃。 */
function normalizeSettingsSchema(value: unknown): unknown[] | undefined {
  if (!Array.isArray(value)) return undefined
  const fields: unknown[] = []
  for (const item of value) {
    if (!isRecord(item)) continue
    const credential = typeof item.credential === 'string' ? item.credential.trim() : ''
    const label = typeof item.label === 'string' ? item.label.trim() : ''
    const type = item.type === 'select' ? 'select' : item.type === 'text' ? 'text' : ''
    if (!credential || !label || !type) continue
    const field: Record<string, unknown> = { credential, label, type }
    if (typeof item.allowCustom === 'boolean') field.allowCustom = item.allowCustom
    for (const key of ['customPlaceholder', 'placeholder', 'help']) {
      if (typeof item[key] === 'string') field[key] = item[key]
    }
    if (Array.isArray(item.options)) {
      field.options = item.options
        .filter(isRecord)
        .map((option) => ({ value: String(option.value ?? ''), label: String(option.label ?? '') }))
        .filter((option) => option.value !== '' && option.label !== '')
    }
    fields.push(field)
  }
  return fields
}

/**
 * 逐条校验 MCP server。坏条目返回 error 而不是抛错，
 * 由 apply 记到 statuses 并继续加载其它 server。
 */
function normalizeServerEntry(value: unknown, index: number): {
  entry?: NormalizedServerEntry
  error?: string
} {
  if (!isRecord(value)) return { error: `第 ${index + 1} 个 MCP 配置不是对象` }
  const id = typeof value.id === 'string' ? value.id.trim() : ''
  if (!id) return { error: `第 ${index + 1} 个 MCP 缺少 id` }

  if (value.transport !== undefined && !['stdio', 'http', 'sse'].includes(String(value.transport))) {
    return { error: `${id} 的 transport 不合法` }
  }
  const transport = value.transport as McpServerConfig['transport']
  const command = typeof value.command === 'string' && value.command.trim() ? value.command : undefined
  const url = typeof value.url === 'string' && value.url.trim() ? value.url : undefined
  const kind = transport ?? (url ? 'http' : 'stdio')
  if (kind === 'stdio' && !command) return { error: `${id} 缺少 command` }
  if (kind !== 'stdio' && !url) return { error: `${id} 缺少 url` }

  const args = value.args
  if (args !== undefined && (!Array.isArray(args) || args.some((item) => typeof item !== 'string'))) {
    return { error: `${id} 的 args 必须是字符串数组` }
  }
  const env = value.env
  if (env !== undefined && (!isRecord(env) || Object.values(env).some((item) => typeof item !== 'string'))) {
    return { error: `${id} 的 env 必须是字符串键值` }
  }
  const headers = value.headers
  if (headers !== undefined && (!isRecord(headers) || Object.values(headers).some((item) => typeof item !== 'string'))) {
    return { error: `${id} 的 headers 必须是字符串键值` }
  }
  const timeoutMs = value.timeoutMs
  if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0)) {
    return { error: `${id} 的 timeoutMs 必须是非负数字` }
  }

  const entry: NormalizedServerEntry = {
    id,
    ...(transport ? { transport } : {}),
    ...(command ? { command } : {}),
    ...(Array.isArray(args) ? { args: args as string[] } : {}),
    ...(isRecord(env) ? { env: env as Record<string, string> } : {}),
    ...(typeof value.cwd === 'string' ? { cwd: value.cwd } : {}),
    ...(url ? { url } : {}),
    ...(isRecord(headers) ? { headers: headers as Record<string, string> } : {}),
    ...(value.enabled === false ? { enabled: false } : {}),
    ...(typeof timeoutMs === 'number' ? { timeoutMs } : {}),
    ...(typeof value.toolPrefix === 'string' ? { toolPrefix: value.toolPrefix } : {}),
  }
  const settingsSchema = normalizeSettingsSchema(value.settingsSchema)
  if (settingsSchema && settingsSchema.length > 0) entry.settingsSchema = settingsSchema
  return { entry }
}

/**
 * 把外部 MCP server 接进内核：每个 server 的每个工具都注册成普通工具，
 * 对 loop 来说和内置工具没有区别。
 * 凭据只在连接前用 `${credential:NAME}` 占位符解析，不落进配置本身。
 */
export async function apply(ctx: Context, config: McpClientConfig): Promise<void> {
  const tools = ctx.require<ToolRegistry>('tools')
  const credentials = ctx.require<CredentialStore>('credentials')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const paths = ctx.get<KernelPaths>('paths')
  const logger = ctx.logger
  const statuses: McpServerStatus[] = []
  ctx.provide<McpService>('mcp', { statuses: () => statuses.map((item) => ({ ...item, tools: [...item.tools] })) })
  ctx.effect(() => rpc.register(ctx, 'state', {
    execute: async () => {
      const catalog = ctx.get<McpCatalogService>('mcp-catalog')
      return {
        servers: statuses.map((item) => ({ ...item, tools: [...item.tools] })),
        catalog: catalog ? await catalog.list() : [],
        pending: catalog?.pending() ?? false,
      }
    },
  }))

  const rawServers: unknown[] = Array.isArray(config.servers) ? config.servers : []
  const servers: NormalizedServerEntry[] = []
  const seen = new Set<string>()
  for (const [index, raw] of rawServers.entries()) {
    const { entry, error } = normalizeServerEntry(raw, index)
    if (!entry) {
      const id = isRecord(raw) && typeof raw.id === 'string' && raw.id ? raw.id : `invalid-${index + 1}`
      statuses.push({ id, transport: 'stdio', tools: [], error: error ?? '配置不合法' })
      logger.error(`MCP server 配置无效，已跳过: ${error}`)
      continue
    }
    if (seen.has(entry.id)) {
      statuses.push({ id: entry.id, transport: entry.transport ?? 'stdio', tools: [], error: 'server id 重复，已跳过' })
      logger.error(`MCP server id 重复，已跳过: ${entry.id}`)
      continue
    }
    seen.add(entry.id)
    if (entry.enabled === false) continue
    servers.push(entry)
  }

  if (servers.length === 0) {
    logger.info(statuses.length > 0
      ? '没有可用的 MCP server（坏配置已跳过）'
      : '未配置 MCP server，mcp-client 空载')
    return
  }

  let connected = 0
  for (const server of servers) {
    const status: McpServerStatus = {
      id: server.id,
      transport: server.transport ?? (server.url ? 'http' : 'stdio'),
      tools: [],
    }
    statuses.push(status)
    try {
      status.tools = await startServer(ctx, tools, credentials, server, paths)
      connected += 1
    } catch (error) {
      status.error = errorMessage(error)
      if (config.strict) throw error
      logger.error(`MCP server 接入失败: ${server.id}`, error)
    }
  }
  logger.info(`MCP 客户端就绪: ${connected}/${servers.length} 个 server`)
}

async function startServer(
  ctx: Context,
  tools: ToolRegistry,
  credentials: CredentialStore,
  entry: McpServerEntry,
  paths: KernelPaths | undefined,
): Promise<string[]> {
  const logger = ctx.logger.child(`mcp:${entry.id}`)
  const resolved = resolveCredentials(entry, credentials)
  if (paths) {
    const { enabled: _enabled, toolPrefix, ...rest } = resolved
    const server = resolvePaths(rest, paths)
    return startResolvedServer(ctx, tools, server, toolPrefix, logger)
  }
  const { enabled: _enabled, toolPrefix, ...server } = resolved
  return startResolvedServer(ctx, tools, server, toolPrefix, logger)
}

async function startResolvedServer(
  ctx: Context,
  tools: ToolRegistry,
  server: McpServerConfig,
  toolPrefix: string | undefined,
  logger: ReturnType<Context['logger']['child']>,
): Promise<string[]> {
  const client = await McpClient.connect(server, logger)
  ctx.effect(() => ({ dispose: () => client.close() }))

  let infos: McpToolInfo[]
  try {
    infos = await client.listTools()
  } catch (error) {
    await client.close()
    throw error
  }

  const names = new Map<string, string>()
  const used = new Set<string>()
  for (const info of infos) {
    const registeredName = resolveToolName(server, info.name, toolPrefix)
    if (tools.get(registeredName) || used.has(registeredName)) {
      await client.close()
      throw new Error(`MCP 工具名冲突: ${registeredName}（来源 ${server.id}/${info.name}）`)
    }
    used.add(registeredName)
    names.set(info.name, registeredName)
  }

  for (const info of infos) {
    const registeredName = names.get(info.name) ?? resolveToolName(server, info.name, toolPrefix)
    ctx.effect(() => tools.register({
      name: registeredName,
      description: info.description ?? `[${server.id}] ${info.name}`,
      ...(info.inputSchema ? { inputSchema: info.inputSchema as JsonSchema } : {}),
      async execute(args: Record<string, unknown>, exec) {
        const result = await client.callTool(info.name, args, {
          signal: exec.signal,
          onProgress: (message) => {
            exec.progress(message, { server: server.id, tool: info.name })
          },
        })
        return toToolResult(result)
      },
    }))
  }

  logger.info(`已接入 ${infos.length} 个工具`)
  return [...names.values()]
}

function resolveToolName(server: McpServerConfig, toolName: string, toolPrefix?: string): string {
  // 显式空串表示不额外加前缀，工具名由 server 自己决定。
  const prefix = toolPrefix ?? `mcp_${server.id}`
  return sanitizeToolName(prefix ? `${prefix}_${toolName}` : toolName)
}

function sanitizeToolName(value: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9_-]/gu, '_')
    .replace(/_+/gu, '_')
    .replace(/^_+|_+$/gu, '')
  return (cleaned || 'mcp_tool').slice(0, 64)
}

function toToolResult(result: McpCallToolResult): ToolResult {
  const blocks = result.content ?? []
  const parts = blocks.map(describeBlock)
  const ok = result.isError !== true
  const content = parts.join('\n') || (ok ? '(MCP 工具返回空结果)' : 'MCP 工具执行失败')
  // 图片原样交给 loop，由它转成用户消息里的图片块；文本里保留占位便于排障。
  const images = blocks
    .filter((block) => block.type === 'image' && typeof block.data === 'string' && block.data !== '')
    .map((block) => ({ mediaType: block.mimeType ?? 'image/png', data: block.data as string }))
  return {
    ok,
    content,
    ...(result.structuredContent === undefined ? {} : { data: result.structuredContent }),
    ...(images.length > 0 ? { images } : {}),
  }
}

function describeBlock(block: McpContentBlock): string {
  switch (block.type) {
    case 'text':
      return block.text ?? ''
    case 'image':
    case 'audio':
      return `[${block.type} ${block.mimeType ?? 'unknown'}, ~${estimateBytes(block.data)} bytes]`
    case 'resource':
      return `[resource ${block.resource?.uri ?? block.uri ?? 'unknown'}]`
    case 'resource_link':
      return `[resource_link ${block.uri ?? 'unknown'}]`
    default:
      return `[${block.type}]`
  }
}

function estimateBytes(base64: string | undefined): number {
  if (!base64) return 0
  return Math.round((base64.length * 3) / 4)
}
