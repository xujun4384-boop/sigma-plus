import { randomUUID } from 'node:crypto'
import { delimiter, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  JsonRpcError,
  JsonRpcStdioClient,
} from '@sigma-plus/jsonrpc-stdio'
import {
  errorMessage,
  manifestEntry,
  type JsonSchema,
  type Logger,
  type PluginRuntime,
  type RuntimeLoadRequest,
  type RuntimeOperationSpec,
  type RuntimePluginInstance,
  type RuntimeToolSpec,
  type ToolResult,
} from '@sigma-plus/core'

export interface PythonBridgeConfig {
  command?: string
  args?: string[]
  env?: Record<string, string>
  sdkPath?: string
  timeoutMs?: number
  initTimeoutMs?: number
}

interface PythonToolDescription {
  name: string
  description?: string
  inputSchema?: JsonSchema
}

interface PythonOperationDescription {
  name: string
  description?: string
  inputSchema?: JsonSchema
}

interface PythonPluginDescription {
  id?: string
  name?: string
  version?: string
  description?: string
  tools?: PythonToolDescription[]
  operations?: PythonOperationDescription[]
}

interface PythonInitializeResult {
  protocolVersion?: number
  plugin?: PythonPluginDescription
}

interface PythonToolResult {
  ok?: boolean
  content?: string
  data?: unknown
}

/** 默认 SDK 位置：仓库根目录的 python/（plugins/python-bridge/src -> ../../../python）。 */
const DEFAULT_SDK_PATH = fileURLToPath(new URL('../../../python', import.meta.url))

/**
 * Python 运行时：每个 Python 插件一个常驻子进程。
 * 宿主只做 stdio JSON-RPC，不 import Python，也不共享进程状态。
 */
export class PythonRuntime implements PluginRuntime {
  readonly name = 'python'
  readonly #config: PythonBridgeConfig
  readonly #logger: Logger

  constructor(config: PythonBridgeConfig, logger: Logger) {
    this.#config = config
    this.#logger = logger
  }

  async load(request: RuntimeLoadRequest): Promise<RuntimePluginInstance> {
    const sdkPath = this.#config.sdkPath ?? DEFAULT_SDK_PATH
    const entry = resolve(request.dir, manifestEntry(request.manifest))
    const env: Record<string, string> = {
      ...this.#config.env,
      PYTHONPATH: [sdkPath, process.env.PYTHONPATH].filter(Boolean).join(delimiter),
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
    }
    const args = [
      ...(this.#config.args ?? []),
      '-m',
      'sigma_plugin_sdk',
      entry,
    ]

    const rpc = await JsonRpcStdioClient.start({
      command: this.#config.command ?? 'python',
      args,
      cwd: request.dir,
      env,
      name: `python:${request.manifest.id}`,
      logger: this.#logger,
      ...(this.#config.timeoutMs ? { defaultTimeoutMs: this.#config.timeoutMs } : {}),
    })

    try {
      const initialized = await rpc.request<PythonInitializeResult>('initialize', {
        config: request.config,
        cwd: request.dir,
        plugin: {
          id: request.manifest.id,
          version: request.manifest.version,
        },
      }, { timeoutMs: this.#config.initTimeoutMs ?? 60_000 })

      const tools = initialized.plugin?.tools ?? []
      const operations = initialized.plugin?.operations ?? []
      return {
        tools: tools.map((tool) => this.#toolSpec(rpc, tool, request)),
        operations: operations.map((operation) => this.#operationSpec(rpc, operation, request)),
        dispose: () => rpc.close(),
      }
    } catch (error) {
      await rpc.close()
      throw error
    }
  }

  #operationSpec(
    rpc: JsonRpcStdioClient,
    described: PythonOperationDescription,
    request: RuntimeLoadRequest,
  ): RuntimeOperationSpec {
    const timeoutMs = this.#config.timeoutMs
    return {
      name: described.name,
      ...(described.description ? { description: described.description } : {}),
      ...(described.inputSchema ? { inputSchema: described.inputSchema } : {}),
      async invoke(payload) {
        try {
          return await rpc.request<unknown>('operation/invoke', {
            name: described.name,
            arguments: payload ?? {},
          }, timeoutMs ? { timeoutMs } : {})
        } catch (error) {
          throw new Error(`Python 操作 ${request.manifest.id}.${described.name} 执行失败: ${errorMessage(error)}`)
        }
      },
    }
  }

  #toolSpec(
    rpc: JsonRpcStdioClient,
    described: PythonToolDescription,
    request: RuntimeLoadRequest,
  ): RuntimeToolSpec {
    const timeoutMs = this.#config.timeoutMs
    return {
      name: described.name,
      description: described.description ?? `[python:${request.manifest.id}] ${described.name}`,
      ...(described.inputSchema ? { inputSchema: described.inputSchema } : {}),
      async invoke(args, exec) {
        const callId = randomUUID()
        const subscription = rpc.onNotification((method, params) => {
          if (method !== 'notifications/progress') return
          const data = params as { requestId?: string; message?: string; data?: unknown } | undefined
          if (data?.requestId !== callId) return
          exec.progress(String(data.message ?? ''), data.data)
        })

        try {
          const result = await rpc.request<PythonToolResult>('tool/invoke', {
            name: described.name,
            arguments: args,
          }, {
            id: callId,
            signal: exec.signal,
            ...(timeoutMs ? { timeoutMs } : {}),
          })
          return normalizeResult(result)
        } catch (error) {
          if (error instanceof JsonRpcError && error.code === 'CANCELLED') {
            return { ok: false, content: '用户已取消任务' }
          }
          return { ok: false, content: `Python 工具执行失败: ${errorMessage(error)}` }
        } finally {
          subscription.dispose()
        }
      },
    }
  }
}

function normalizeResult(result: PythonToolResult | undefined): ToolResult {
  if (result && typeof result.content === 'string') {
    return {
      ok: result.ok !== false,
      content: result.content,
      ...(result.data === undefined ? {} : { data: result.data }),
    }
  }
  return { ok: false, content: 'Python 工具返回了非法结果' }
}
