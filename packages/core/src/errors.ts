/** 统一的结构化错误。插件边界上只抛这几种，便于上层分类处理。 */

export class SigmaError extends Error {
  readonly code: string

  constructor(code: string, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = new.target.name
    this.code = code
  }
}

export class ConfigError extends SigmaError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('CONFIG_INVALID', message, options)
  }
}

export class PluginError extends SigmaError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('PLUGIN_FAILED', message, options)
  }
}

export class ToolError extends SigmaError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('TOOL_FAILED', message, options)
  }
}

export class PermissionError extends SigmaError {
  constructor(message: string, options?: { cause?: unknown }) {
    super('PERMISSION_DENIED', message, options)
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error)
  } catch {
    return String(error)
  }
}
