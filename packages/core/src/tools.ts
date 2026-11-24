import { validateConfig, type JsonSchema, type JsonType } from './config.ts'
import { toDisposable, type Disposable } from './disposable.ts'
import { ToolError } from './errors.ts'
import type { LlmToolCall, LlmToolSpec } from './llm.ts'
import type { Logger } from './logger.ts'
import type { SessionEvent } from './session-types.ts'

export interface ToolParameter {
  type: JsonType
  description?: string
  required?: boolean
  enum?: readonly unknown[]
  default?: unknown
  items?: ToolParameter
  properties?: Record<string, ToolParameter>
  additionalProperties?: boolean
}

/** 工具产出的图片；loop 会把它转成一条带图片的用户消息交给模型。 */
export interface ToolImage {
  mediaType: string
  /** base64；外部来源（MCP 图片块等）直接给这个字段。 */
  data: string
  name?: string
}

/** 工具结果的统一形状：content 给模型看，data 给 UI/代码用，images 是模型可见的图片。 */
export interface ToolResult {
  ok: boolean
  content: string
  data?: unknown
  images?: readonly ToolImage[]
}

export interface ToolExecutionContext {
  sessionId: string
  /** 会话工作目录：文件、命令类工具解析相对路径的基准。 */
  cwd: string
  signal: AbortSignal
  logger: Logger
  /** 模型发起的工具调用 id；界面据此把结果或问题挂回同一条调用。 */
  callId?: string
  /** 由子代理发起：需要人机交互的能力应当拒绝。 */
  delegated?: boolean
  /** 委派深度：顶层为 0，直接子代理为 1。 */
  depth?: number
  /** 本次运行使用的模型路由；代理类工具据此让子任务继承父级的模型选择。 */
  provider?: string
  model?: string
  reasoning?: string
  progress(message: string, data?: unknown): void
  emit(type: string, data?: unknown): Promise<SessionEvent>
  /** 实时通知界面，不落会话日志；用于工具内部的子流程。 */
  stream?(type: string, data?: unknown): void
}

export interface ToolDefinition<Args = Record<string, unknown>> {
  name: string
  description: string
  /** 手写参数声明；与 inputSchema 二选一。 */
  parameters?: Record<string, ToolParameter>
  /** 外部工具（如 MCP）直接给出的 JSON Schema，优先于 parameters。 */
  inputSchema?: JsonSchema
  execute(args: Args, context: ToolExecutionContext): Promise<ToolResult> | ToolResult
}

export function parameterSchema(parameter: ToolParameter): JsonSchema {
  const schema: JsonSchema = { type: parameter.type }
  if (parameter.description) schema.description = parameter.description
  if (parameter.enum) schema.enum = parameter.enum
  if (parameter.default !== undefined) schema.default = parameter.default
  if (parameter.items) schema.items = parameterSchema(parameter.items)
  if (parameter.properties) {
    const properties: Record<string, JsonSchema> = {}
    const required: string[] = []
    for (const [key, child] of Object.entries(parameter.properties)) {
      properties[key] = parameterSchema(child)
      if (child.required) required.push(key)
    }
    schema.properties = properties
    if (required.length > 0) schema.required = required
    schema.additionalProperties = parameter.additionalProperties ?? false
  }
  return schema
}

export function toolJsonSchema(definition: ToolDefinition<never>): JsonSchema {
  if (definition.inputSchema) return definition.inputSchema
  const properties: Record<string, JsonSchema> = {}
  const required: string[] = []
  for (const [key, parameter] of Object.entries(definition.parameters ?? {})) {
    properties[key] = parameterSchema(parameter)
    if (parameter.required) required.push(key)
  }
  return {
    type: 'object',
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  }
}

export function validateToolArguments(
  definition: ToolDefinition<never>,
  args: Record<string, unknown>,
): string[] {
  const issues = validateConfig(toolJsonSchema(definition), args)
  return issues.map((issue) => `${issue.path}: ${issue.message}`)
}

/**
 * 工具注册表。所有工具插件只通过这里贡献能力；
 * 需要调用其它工具时请注入 tools 服务，不要直接 import 别的插件。
 */
export class ToolRegistry {
  #tools = new Map<string, ToolDefinition<never>>()
  #listeners = new Set<() => void>()

  get size(): number {
    return this.#tools.size
  }

  register<Args>(definition: ToolDefinition<Args>): Disposable {
    if (!definition.name || typeof definition.name !== 'string') {
      throw new ToolError('工具必须有非空的 name')
    }
    if (!definition.description) {
      throw new ToolError(`工具 ${definition.name} 必须有 description`)
    }
    if (typeof definition.execute !== 'function') {
      throw new ToolError(`工具 ${definition.name} 必须有 execute()`)
    }
    if (this.#tools.has(definition.name)) {
      throw new ToolError(`工具名重复注册: ${definition.name}`)
    }
    this.#tools.set(definition.name, definition as ToolDefinition<never>)
    this.#notify()
    return toDisposable(() => {
      if (this.#tools.get(definition.name) === definition) {
        this.#tools.delete(definition.name)
        this.#notify()
      }
    })
  }

  get(name: string): ToolDefinition<never> | undefined {
    return this.#tools.get(name)
  }

  list(): ToolDefinition<never>[] {
    return [...this.#tools.values()]
  }

  /** 转成中立工具描述，具体 provider 自行适配成 OpenAI/Anthropic 格式。 */
  toLlmTools(): LlmToolSpec[] {
    return this.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: toolJsonSchema(tool) as unknown as Record<string, unknown>,
    }))
  }

  onChange(listener: () => void): Disposable {
    this.#listeners.add(listener)
    return toDisposable(() => {
      this.#listeners.delete(listener)
    })
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) {
      try {
        listener()
      } catch {
        // 监听器异常不影响注册结果。
      }
    }
  }
}

export function failure(message: string): ToolResult {
  return { ok: false, content: message }
}

export function success(content: string, data?: unknown): ToolResult {
  return data === undefined ? { ok: true, content } : { ok: true, content, data }
}

export function toolCallSummary(call: LlmToolCall): string {
  const args = JSON.stringify(call.arguments ?? {})
  return `${call.name}(${args.length > 200 ? `${args.slice(0, 200)}…` : args})`
}
