import type { LlmFailure } from './llm.ts'

/**
 * SSE 与 HTTP 错误的通用处理。协议差异不在这里，
 * 这里只做"所有厂商都长得一样"的那部分：切事件、映射状态码。
 */

export interface SseEvent {
  event?: string
  data: string
}

/** 逐条读取 Server-Sent Events；注释行与空行按规范忽略。 */
export async function* readSse(response: Response): AsyncGenerator<SseEvent> {
  const body = response.body
  if (!body) return
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      for (;;) {
        const boundary = findBoundary(buffer)
        if (boundary === undefined) break
        const raw = buffer.slice(0, boundary.start)
        buffer = buffer.slice(boundary.end)
        const event = parseEvent(raw)
        if (event) yield event
      }
    }
    buffer += decoder.decode()
    const tail = parseEvent(buffer)
    if (tail) yield tail
  } finally {
    reader.releaseLock()
  }
}

function findBoundary(buffer: string): { start: number; end: number } | undefined {
  const lf = buffer.indexOf('\n\n')
  const crlf = buffer.indexOf('\r\n\r\n')
  if (lf < 0 && crlf < 0) return undefined
  if (crlf >= 0 && (lf < 0 || crlf < lf)) return { start: crlf, end: crlf + 4 }
  return { start: lf, end: lf + 2 }
}

function parseEvent(raw: string): SseEvent | undefined {
  let event: string | undefined
  const data: string[] = []
  for (const line of raw.split(/\r?\n/u)) {
    if (!line || line.startsWith(':')) continue
    const separator = line.indexOf(':')
    const field = separator < 0 ? line : line.slice(0, separator)
    let value = separator < 0 ? '' : line.slice(separator + 1)
    if (value.startsWith(' ')) value = value.slice(1)
    if (field === 'event') event = value
    else if (field === 'data') data.push(value)
  }
  if (data.length === 0 && event === undefined) return undefined
  return { ...(event === undefined ? {} : { event }), data: data.join('\n') }
}

/** 从错误响应体里尽量抠出人能看懂的一句话。 */
export function errorTextOf(body: string): string {
  if (!body.trim()) return ''
  try {
    const parsed = JSON.parse(body) as unknown
    if (typeof parsed === 'string') return parsed
    if (typeof parsed === 'object' && parsed !== null) {
      const record = parsed as Record<string, unknown>
      const error = record.error
      if (typeof error === 'string') return error
      if (typeof error === 'object' && error !== null) {
        const message = (error as Record<string, unknown>).message
        if (typeof message === 'string') return message
      }
      if (typeof record.message === 'string') return record.message
    }
  } catch {
    // 非 JSON 错误体：截断原始文本即可。
  }
  return body.length > 500 ? `${body.slice(0, 500)}…` : body
}

/** 各厂商对"上下文超限"的措辞不同，统一在这张表里识别。 */
const CONTEXT_OVERFLOW_HINTS = [
  'context_length_exceeded',
  'context window',
  'maximum context length',
  'prompt is too long',
  'too many tokens',
  'input is too long',
  'exceeds the maximum',
]

export function isContextOverflow(text: string): boolean {
  const lower = text.toLowerCase()
  return CONTEXT_OVERFLOW_HINTS.some((hint) => lower.includes(hint))
}

export function httpFailure(status: number, body: string, retryAfterMs?: number): LlmFailure {
  const detail = errorTextOf(body)
  const suffix = detail ? `：${detail}` : ''
  const withRetry = retryAfterMs === undefined ? {} : { retryAfterMs }

  if (status === 401 || status === 403) {
    return { code: 'AUTH', message: `凭据被拒绝（${status}）${suffix}`, status }
  }
  if (status === 402) {
    return { code: 'QUOTA', message: `账户额度不足${suffix}`, status }
  }
  if (status === 429) {
    return { code: 'RATE_LIMIT', message: `请求过于频繁或被限流${suffix}`, status, ...withRetry }
  }
  if (status === 413) {
    return {
      code: 'INVALID_REQUEST',
      message: `请求体积过大（413）${suffix}。常见原因是历史中图片过多；可新开会话，或减少读取大图后重试。`,
      status,
    }
  }
  if (status === 400 || status === 404 || status === 422) {
    if (isContextOverflow(detail)) {
      return { code: 'CONTEXT_WINDOW_EXCEEDED', message: `上下文超出模型窗口${suffix}`, status }
    }
    return { code: 'INVALID_REQUEST', message: `请求不合法（${status}）${suffix}`, status }
  }
  if (status >= 500) {
    return { code: 'SERVER', message: `服务端错误（${status}）${suffix}`, status, ...withRetry }
  }
  return { code: 'UNKNOWN', message: `请求失败（${status}）${suffix}`, status }
}

export function retryAfterMsOf(response: Response): number | undefined {
  const header = response.headers.get('retry-after')
  if (!header) return undefined
  const seconds = Number(header)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const date = Date.parse(header)
  if (Number.isFinite(date)) return Math.max(0, date - Date.now())
  return undefined
}

/** fetch 抛出的异常归一化：取消与网络失败要区分开。 */
export function transportFailure(error: unknown, provider: string): LlmFailure {
  const name = (error as { name?: string } | undefined)?.name
  if (name === 'AbortError') {
    return { code: 'ABORTED', message: `${provider} 请求已取消` }
  }
  const message = error instanceof Error ? error.message : String(error)
  return { code: 'NETWORK', message: `${provider} 网络请求失败：${message}` }
}

/**
 * 拼请求地址：基址已带版本段（/v1、/api/v3、/compatible-mode/v1…）就直接接路径，
 * 否则补一个 /v1。各家的基址写法不统一，缺了这一段就是 404。
 *
 * 配置来自界面输入，粘贴时常带首尾空格或换行；不清理会让 URL 里夹空格，
 * 表现为难以定位的 “Failed to parse URL”。
 */
export function endpointUrl(baseUrl: string, path: string): string {
  const base = baseUrl.trim().replace(/\/+$/u, '')
  const url = /\/v\d+$/u.test(base) ? `${base}${path}` : `${base}/v1${path}`
  try {
    new URL(url)
  } catch {
    throw new Error(`接口基址不合法：${baseUrl.trim() || '(空)'}；请检查是否包含空格、换行，或缺少 https://`)
  }
  return url
}
