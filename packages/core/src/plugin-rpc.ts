import { formatIssues, validateConfig, type JsonSchema } from './config.ts'
import type { Context } from './context.ts'
import { toDisposable, type Disposable } from './disposable.ts'
import { PermissionError, PluginError } from './errors.ts'

export interface PluginOperation<Payload = unknown, Result = unknown> {
  description?: string
  inputSchema?: JsonSchema
  /** 默认使用 rpc:<提供方插件ID>:<操作名>；可覆盖为跨操作共享的稳定能力名。 */
  permission?: string
  execute(payload: Payload): Promise<Result> | Result
}

/** 供设置页与声明式界面使用的操作描述（不含执行体）。 */
export interface PluginOperationInfo {
  name: string
  description?: string
  permission: string
  inputSchema?: JsonSchema
}

export function rpcPermission(pluginId: string, operation: string): string {
  return `rpc:${pluginId}:${operation}`
}

/**
 * 插件向宿主暴露的通用操作。注册归属来自内核 Context，
 * 权限由提供方声明、调用方持有，宿主只负责路由与参数校验。
 */
export class PluginRpcRegistry {
  readonly #operations = new Map<string, Map<string, PluginOperation>>()

  register<Payload, Result>(
    provider: Context,
    operation: string,
    definition: PluginOperation<Payload, Result>,
  ): Disposable {
    const pluginId = provider.pluginId
    if (!pluginId || !operation) throw new PluginError('插件操作必须由内插件 Context 注册并提供操作名')
    if (typeof definition.execute !== 'function') {
      throw new PluginError(`插件操作 ${pluginId}.${operation} 必须提供 execute()`)
    }
    const permission = definition.permission ?? rpcPermission(pluginId, operation)
    provider.permissions.assert(permission)
    const operations = this.#operations.get(pluginId) ?? new Map<string, PluginOperation>()
    if (operations.has(operation)) throw new PluginError(`插件操作重复注册: ${pluginId}.${operation}`)
    const operationDefinition = { ...definition, permission } as PluginOperation
    operations.set(operation, operationDefinition)
    this.#operations.set(pluginId, operations)
    return toDisposable(() => {
      if (operations.get(operation) !== operationDefinition) return
      operations.delete(operation)
      if (operations.size === 0) this.#operations.delete(pluginId)
    })
  }

  /** 列出某插件已注册的操作，供宿主界面按声明渲染或生成表单。 */
  describe(pluginId: string): PluginOperationInfo[] {
    const operations = this.#operations.get(pluginId)
    if (!operations) return []
    return [...operations.entries()].map(([name, operation]) => ({
      name,
      permission: operation.permission ?? rpcPermission(pluginId, name),
      ...(operation.description ? { description: operation.description } : {}),
      ...(operation.inputSchema ? { inputSchema: operation.inputSchema } : {}),
    }))
  }

  /** 不传 caller 仅供内核宿主使用；插件调用必须传自己的 Context。 */
  async invoke(
    pluginId: string,
    operation: string,
    payload: unknown = {},
    caller?: Context,
  ): Promise<unknown> {
    const definition = this.#operations.get(pluginId)?.get(operation)
    if (!definition) throw new PluginError(`未知插件操作: ${pluginId}.${operation}`)
    const permission = definition.permission ?? rpcPermission(pluginId, operation)
    if (caller && !caller.permissions.has(permission)) {
      throw new PermissionError(`插件 ${caller.pluginId ?? caller.scope} 缺少调用 ${pluginId}.${operation} 的权限: ${permission}`)
    }
    if (definition.inputSchema) {
      const issues = validateConfig(definition.inputSchema, payload)
      if (issues.length > 0) {
        throw new PluginError(`插件操作参数不合法: ${pluginId}.${operation}（${formatIssues(issues)}）`)
      }
    }
    return definition.execute(payload)
  }
}
