import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

export interface WakeInput {
  appId: string
  type: string
  payload: unknown
  dedupeKey?: string
}

export interface ToolInput {
  appId: string
  name: string
  args: Record<string, unknown>
  callId?: string
}

export interface LogInput {
  appId: string
  level: string
  message: string
  fields?: Record<string, unknown>
}

export interface HostServerHooks {
  tokenFor(appId: string): string | undefined
  onWake(input: WakeInput): Promise<{ ok: boolean; eventId?: string; duplicate?: boolean; error?: string }>
  onTool(input: ToolInput): Promise<{ ok: boolean; content?: string; data?: unknown; error?: string }>
  onLog(input: LogInput): Promise<void>
}

export interface HostServer {
  url: string
  close(): Promise<void>
}

const MAX_BODY = 2 * 1024 * 1024

class HttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'HttpError'
    this.status = status
  }
}

export async function startHostServer(hooks: HostServerHooks): Promise<HostServer> {
  const server = createServer((request, response) => {
    void handle(request, response, hooks).catch((error: unknown) => {
      const status = error instanceof HttpError ? error.status : 500
      const message = error instanceof Error ? error.message : String(error)
      sendJson(response, status, { ok: false, error: message })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (typeof address !== 'object' || address === null) {
    throw new Error('无法获取 App 控制面端口')
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve())
    }),
  }
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  hooks: HostServerHooks,
): Promise<void> {
  const url = new URL(request.url ?? '/', 'http://127.0.0.1')
  if (request.method === 'GET' && url.pathname === '/v1/ping') {
    sendJson(response, 200, { ok: true })
    return
  }
  if (request.method !== 'POST') {
    sendJson(response, 404, { ok: false, error: '未知的 App 控制面路径' })
    return
  }
  const appId = header(request, 'x-sigma-app-id')
  const token = header(request, 'x-sigma-app-token')
  if (!appId || !token) throw new HttpError(401, '缺少 App 身份')
  const expected = hooks.tokenFor(appId)
  if (!expected || expected !== token) throw new HttpError(403, 'App 身份不匹配')

  const body = await readJson(request)
  const payload = isRecord(body) ? body : {}

  if (url.pathname === '/v1/wake') {
    const type = typeof payload.type === 'string' ? payload.type.trim() : ''
    if (!type) throw new HttpError(400, 'wake 缺少 type')
    const dedupeKey = typeof payload.dedupeKey === 'string' ? payload.dedupeKey : undefined
    const result = await hooks.onWake({
      appId,
      type,
      payload: payload.payload ?? null,
      ...(dedupeKey ? { dedupeKey } : {}),
    })
    sendJson(response, result.ok ? 200 : 400, result)
    return
  }

  if (url.pathname === '/v1/tool') {
    const name = typeof payload.name === 'string' ? payload.name.trim() : ''
    if (!name) throw new HttpError(400, 'tool 缺少 name')
    if (payload.args !== undefined && !isRecord(payload.args)) throw new HttpError(400, 'tool.args 必须是对象')
    const callId = typeof payload.callId === 'string' ? payload.callId : undefined
    const result = await hooks.onTool({
      appId,
      name,
      args: isRecord(payload.args) ? payload.args : {},
      ...(callId ? { callId } : {}),
    })
    sendJson(response, result.ok ? 200 : 400, result)
    return
  }

  if (url.pathname === '/v1/log') {
    const message = typeof payload.message === 'string' ? payload.message : ''
    if (!message) throw new HttpError(400, 'log 缺少 message')
    const level = typeof payload.level === 'string' && payload.level ? payload.level : 'info'
    await hooks.onLog({
      appId,
      level,
      message,
      ...(isRecord(payload.fields) ? { fields: payload.fields } : {}),
    })
    sendJson(response, 200, { ok: true })
    return
  }

  sendJson(response, 404, { ok: false, error: '未知的 App 控制面路径' })
}

function header(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name]
  if (Array.isArray(value)) return value[0]
  return value
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY) throw new HttpError(413, '请求体过大')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON')
  }
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  if (response.writableEnded) return
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  response.end(JSON.stringify(body))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
