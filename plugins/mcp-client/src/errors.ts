export class McpError extends Error {
  readonly code: string
  readonly data?: unknown

  constructor(code: string, message: string, options?: { cause?: unknown; data?: unknown }) {
    super(message, options)
    this.name = 'McpError'
    this.code = code
    if (options && 'data' in options) this.data = options.data
  }
}
