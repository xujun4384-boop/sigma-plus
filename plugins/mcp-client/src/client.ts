import { randomUUID } from 'node:crypto'
import type { Logger } from '@sigma-plus/core'
import { JsonRpcError, JsonRpcStdioClient } from '@sigma-plus/jsonrpc-stdio'
import { McpError } from './errors.ts'
import { McpHttpTransport } from './http.ts'
import type { RpcTransport } from './transport.ts'

export type McpTransportKind = 'stdio' | 'http' | 'sse'

export interface McpServerConfig {
  id: string
  /** 省略时按字段推断：有 url 走 http，否则走 stdio。 */
  transport?: McpTransportKind
  command?: string
  args?: string[]
  env?: Record<string, string>
  cwd?: string
  url?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface McpToolInfo {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export interface McpContentBlock {
  type: string
  text?: string
  data?: string
  mimeType?: string
  uri?: string
  resource?: { uri?: string }
  [key: string]: unknown
}

export interface McpCallToolResult {
  content?: McpContentBlock[]
  structuredContent?: unknown
  isError?: boolean
}

export interface McpCallOptions {
  signal?: AbortSignal
  timeoutMs?: number
  onProgress?: (message: string, raw: unknown) => void
}

export { McpError } from './errors.ts'

interface McpInitializeResult {
  protocolVersion?: string
  serverInfo?: { name?: string; version?: string }
  capabilities?: Record<string, unknown>
}

interface McpListToolsResult {
  tools?: McpToolInfo[]
  nextCursor?: string
}

const DEFAULT_TIMEOUT_MS = 120_000
const INITIALIZE_TIMEOUT_MS = 30_000
const PROTOCOL_VERSION = '2024-11-05'

/**
 * 一个 MCP server 的最小客户端：initialize → tools/list / tools/call → 关闭。
 * 传输层（stdio / HTTP / SSE）由 RpcTransport 抽象，这里只处理 MCP 语义。
 */
export class McpClient {
  static async connect(config: McpServerConfig, logger: Logger): Promise<McpClient> {
    const transport = await createTransport(config, logger)
    try {
      const initialized = await transport.request<McpInitializeResult>('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: 'sigma-plus', version: '0.1.0' },
      }, { timeoutMs: INITIALIZE_TIMEOUT_MS })
      transport.notify('notifications/initialized', {})
      return new McpClient(transport, config, initialized.serverInfo)
    } catch (error) {
      await transport.close()
      throw toMcpError(error)
    }
  }

  readonly #transport: RpcTransport
  readonly #config: McpServerConfig
  readonly #serverInfo: McpInitializeResult['serverInfo']

  private constructor(
    transport: RpcTransport,
    config: McpServerConfig,
    serverInfo: McpInitializeResult['serverInfo'],
  ) {
    this.#transport = transport
    this.#config = config
    this.#serverInfo = serverInfo
  }

  get serverInfo(): McpInitializeResult['serverInfo'] {
    return this.#serverInfo
  }

  async listTools(): Promise<McpToolInfo[]> {
    const tools: McpToolInfo[] = []
    let cursor: string | undefined
    try {
      do {
        const result = await this.#transport.request<McpListToolsResult>(
          'tools/list',
          cursor ? { cursor } : {},
          { timeoutMs: this.#timeout() },
        )
        tools.push(...(result.tools ?? []))
        cursor = result.nextCursor
      } while (cursor)
      return tools
    } catch (error) {
      throw toMcpError(error)
    }
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: McpCallOptions = {},
  ): Promise<McpCallToolResult> {
    const progressToken = options.onProgress ? randomUUID() : undefined
    const subscription = progressToken
      ? this.#transport.onNotification((method, params) => {
        if (method !== 'notifications/progress') return
        const data = params as {
          progressToken?: string
          progress?: number
          total?: number
          message?: string
        } | undefined
        if (data?.progressToken !== progressToken) return
        const text = data.message
          ?? (data.total !== undefined ? `${data.progress ?? 0}/${data.total}` : String(data.progress ?? ''))
        options.onProgress?.(text, data)
      })
      : undefined

    try {
      return await this.#transport.request<McpCallToolResult>('tools/call', {
        name,
        arguments: args,
        ...(progressToken ? { _meta: { progressToken } } : {}),
      }, {
        timeoutMs: options.timeoutMs ?? this.#timeout(),
        ...(options.signal ? { signal: options.signal } : {}),
      })
    } catch (error) {
      throw toMcpError(error)
    } finally {
      subscription?.dispose()
    }
  }

  async close(): Promise<void> {
    await this.#transport.close()
  }

  #timeout(): number {
    return this.#config.timeoutMs ?? DEFAULT_TIMEOUT_MS
  }
}

async function createTransport(config: McpServerConfig, logger: Logger): Promise<RpcTransport> {
  const kind = config.transport ?? (config.url ? 'http' : 'stdio')
  if (kind === 'stdio') {
    if (!config.command) {
      throw new McpError('INVALID_CONFIG', `MCP server ${config.id} 缺少 command（stdio 传输必需）`)
    }
    const rpc = await JsonRpcStdioClient.start({
      command: config.command,
      ...(config.args ? { args: config.args } : {}),
      ...(config.cwd ? { cwd: config.cwd } : {}),
      ...(config.env ? { env: config.env } : {}),
      name: `mcp:${config.id}`,
      logger,
      ...(config.timeoutMs ? { defaultTimeoutMs: config.timeoutMs } : {}),
    })
    return {
      request: (method, params, options) => rpc.request(method, params, options),
      notify: (method, params) => rpc.notify(method, params),
      onNotification: (listener) => rpc.onNotification(listener),
      close: () => rpc.close(),
    }
  }

  if (!config.url) {
    throw new McpError('INVALID_CONFIG', `MCP server ${config.id} 缺少 url（${kind} 传输必需）`)
  }
  return McpHttpTransport.start({
    id: config.id,
    url: config.url,
    mode: kind,
    ...(config.headers ? { headers: config.headers } : {}),
    ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
  }, logger)
}

function toMcpError(error: unknown): Error {
  if (error instanceof McpError) return error
  if (error instanceof JsonRpcError) {
    return new McpError(String(error.code), error.message, { cause: error })
  }
  return error instanceof Error ? error : new Error(String(error))
}
