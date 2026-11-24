import type { Context } from './context.ts'
import type { JsonSchema } from './config.ts'
import { toDisposable, type Disposable } from './disposable.ts'
import type { PluginManifest } from './manifest.ts'
import type { ToolExecutionContext, ToolResult } from './tools.ts'

/** 外部运行时（Python、Deno、HTTP…）向内核贡献的工具描述。 */
export interface RuntimeToolSpec {
  name: string
  description: string
  inputSchema?: JsonSchema
  invoke(args: Record<string, unknown>, context: ToolExecutionContext): Promise<ToolResult>
}

/**
 * 外部运行时向宿主暴露的操作，与 Node 插件的 rpc 操作等价。
 * 权限仍由插件清单声明：rpc:<插件id>:<操作名>。
 */
export interface RuntimeOperationSpec {
  name: string
  description?: string
  inputSchema?: JsonSchema
  invoke(payload: unknown): Promise<unknown> | unknown
}

export interface RuntimePluginInstance {
  tools: RuntimeToolSpec[]
  operations?: RuntimeOperationSpec[]
  dispose(): void | Promise<void>
}

export interface RuntimeLoadRequest {
  manifest: PluginManifest
  dir: string
  config: Record<string, unknown>
  context: Context
}

/** 一种插件运行时的加载器。内核只认这个名字和 load()，不认具体语言。 */
export interface PluginRuntime {
  readonly name: string
  load(request: RuntimeLoadRequest): Promise<RuntimePluginInstance>
}

/**
 * 运行时注册表。Python 桥、未来的 HTTP 运行时都往这里注册；
 * 内核据此决定非 node 插件何时可以激活。
 */
export class RuntimeRegistry {
  readonly #runtimes = new Map<string, PluginRuntime>()

  register(runtime: PluginRuntime): Disposable {
    if (!runtime.name) {
      throw new Error('运行时必须有 name')
    }
    if (this.#runtimes.has(runtime.name)) {
      throw new Error(`运行时重复注册: ${runtime.name}`)
    }
    this.#runtimes.set(runtime.name, runtime)
    return toDisposable(() => {
      if (this.#runtimes.get(runtime.name) === runtime) {
        this.#runtimes.delete(runtime.name)
      }
    })
  }

  get(name: string): PluginRuntime | undefined {
    return this.#runtimes.get(name)
  }

  list(): PluginRuntime[] {
    return [...this.#runtimes.values()]
  }
}
