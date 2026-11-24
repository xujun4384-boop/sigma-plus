#!/usr/bin/env node
/**
 * 联网搜索 MCP server（stdio，一行一条 JSON-RPC）。
 *
 * 一个进程只对一个引擎负责；市场里 Kimi / DeepSeek 各自是独立的 MCP server：
 *   - Kimi Search：POST {KIMI_SEARCH_BASE_URL}/search
 *   - DeepSeek Search：POST {DEEPSEEK_SEARCH_BASE_URL}/v1/tools/search
 *
 * WEB_SEARCH_STRICT_PROVIDER=1 时锁定 WEB_SEARCH_PROVIDER 指定的引擎：
 * 缺 Key 直接返回可操作提示，绝不回退到另一个引擎——否则会绕过用户在
 * MCP 设置里对这个 server 的启停控制。未设置 strict 时保留自动选择，
 * 兼容只有一个 server 的老配置。本进程不会把 key 写进日志或结果。
 */

const SERVER_INFO = { name: 'sigma-web-search', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const DEFAULT_LIMIT = 5
const MAX_LIMIT = 10

const KIMI_BASE = (process.env.KIMI_SEARCH_BASE_URL || 'https://api.kimi.com/coding/v1').replace(/\/+$/u, '')
const DEEPSEEK_BASE = (process.env.DEEPSEEK_SEARCH_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/u, '')
const PREFERRED_PROVIDER = (process.env.WEB_SEARCH_PROVIDER || 'kimi').toLowerCase() === 'deepseek'
  ? 'deepseek'
  : 'kimi'
const LOCKED_PROVIDER = process.env.WEB_SEARCH_STRICT_PROVIDER === '1' ? PREFERRED_PROVIDER : undefined
const PROVIDER_LABEL = { kimi: 'Kimi Search', deepseek: 'DeepSeek Search' }

const TOOLS = [createTool()]

function createTool() {
  const properties = {
    query: {
      type: 'string',
      description: '搜索词，1-128 字。DeepSeek 支持 site:、-site:、引号、after:/before:/lang: 等语法。',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: MAX_LIMIT,
      default: DEFAULT_LIMIT,
      description: `返回条数，默认 ${DEFAULT_LIMIT}，最大 ${MAX_LIMIT}`,
    },
  }
  if (!LOCKED_PROVIDER) {
    properties.provider = {
      type: 'string',
      enum: ['kimi', 'deepseek'],
      description: '搜索引擎；省略时按配置自动选择',
    }
  }
  return {
    name: 'web_search',
    description: LOCKED_PROVIDER
      ? `联网搜索（${PROVIDER_LABEL[LOCKED_PROVIDER]}），返回带标题、链接和摘要的结果。`
      : '联网搜索，返回带标题、链接和摘要的结果。支持 Kimi Search 与 DeepSeek Search；provider 省略时自动选择已配置 Key 的引擎。',
    inputSchema: {
      type: 'object',
      required: ['query'],
      additionalProperties: false,
      properties,
    },
  }
}

function kimiKey() {
  return process.env.KIMI_API_KEY || process.env.MOONSHOT_API_KEY || ''
}

function deepseekKey() {
  return process.env.DEEPSEEK_API_KEY || ''
}

function hasKey(provider) {
  return provider === 'deepseek' ? Boolean(deepseekKey()) : Boolean(kimiKey())
}

function pickProvider(requested) {
  if (LOCKED_PROVIDER) return LOCKED_PROVIDER
  if (requested === 'kimi' || requested === 'deepseek') return requested
  if (hasKey(PREFERRED_PROVIDER)) return PREFERRED_PROVIDER
  const other = PREFERRED_PROVIDER === 'kimi' ? 'deepseek' : 'kimi'
  return hasKey(other) ? other : PREFERRED_PROVIDER
}

function missingKeyMessage(provider) {
  const name = provider === 'deepseek' ? 'DEEPSEEK_API_KEY' : 'KIMI_API_KEY'
  const hint = LOCKED_PROVIDER
    ? `本 server 只使用 ${PROVIDER_LABEL[provider]}；不需要它时可以在 MCP 设置里停用这个 server。`
    : '也可以只配置另一个引擎，provider 省略时会自动切换。'
  return `搜索 Key 未配置：请在 Sigma 的 MCP 设置里为 ${LOCKED_PROVIDER ? '这个 server' : 'web-search'} 填写 ${name}；${hint}`
}

function truncate(text, length) {
  const value = String(text ?? '').trim()
  return value.length > length ? `${value.slice(0, length)}…` : value
}

async function searchKimi(query, limit) {
  const key = kimiKey()
  if (!key) return { isError: true, text: missingKeyMessage('kimi') }

  let response
  try {
    response = await fetch(`${KIMI_BASE}/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        text_query: query,
        limit,
        enable_page_crawling: false,
        timeout_seconds: 30,
      }),
      signal: AbortSignal.timeout(30000),
    })
  } catch (error) {
    return { isError: true, text: `Kimi 搜索请求失败: ${error instanceof Error ? error.message : String(error)}` }
  }

  if (!response.ok) return { isError: true, text: await httpError('Kimi', response) }
  const data = await response.json().catch(() => ({}))
  const results = Array.isArray(data.search_results) ? data.search_results : []
  return { text: formatResults(query, 'kimi', results, limit) }
}

async function searchDeepseek(query, limit) {
  const key = deepseekKey()
  if (!key) return { isError: true, text: missingKeyMessage('deepseek') }

  let response
  try {
    response = await fetch(`${DEEPSEEK_BASE}/v1/tools/search`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({ query, count: limit, need_content: false }),
      signal: AbortSignal.timeout(30000),
    })
  } catch (error) {
    return { isError: true, text: `DeepSeek 搜索请求失败: ${error instanceof Error ? error.message : String(error)}` }
  }

  if (!response.ok) return { isError: true, text: await httpError('DeepSeek', response) }
  const data = await response.json().catch(() => ({}))
  const results = Array.isArray(data.results) ? data.results : []
  return { text: formatResults(query, 'deepseek', results, limit) }
}

async function httpError(provider, response) {
  let detail = ''
  try {
    const data = await response.json()
    detail = data?.error?.message || JSON.stringify(data)
  } catch {
    detail = await response.text().catch(() => '')
  }
  return `${provider} 搜索失败 HTTP ${response.status}: ${truncate(detail, 300)}`
}

function formatResults(query, provider, results, limit) {
  if (!Array.isArray(results) || results.length === 0) {
    const extra = provider === 'deepseek' ? '，或用 site:/after: 等语法缩小范围' : ''
    return `搜索 "${query}" 未找到结果（引擎: ${provider}）。可以换关键词${extra}。`
  }

  const lines = [`搜索: "${query}"（引擎: ${provider}，${Math.min(results.length, limit)} 条）`, '']
  results.slice(0, limit).forEach((item, index) => {
    const title = item?.title || '无标题'
    const url = item?.url || ''
    const summary = item?.summary || item?.snippet || item?.content || item?.description || ''
    lines.push(`${index + 1}. ${title}`)
    if (url) lines.push(`   URL: ${url}`)
    if (summary) lines.push(`   摘要: ${truncate(summary, 500)}`)
    const meta = []
    if (item?.site_name) meta.push(`站点: ${item.site_name}`)
    if (item?.date) meta.push(`日期: ${item.date}`)
    if (typeof item?.rerank_score === 'number') meta.push(`相关度: ${item.rerank_score}`)
    if (typeof item?.authority === 'number' && item.authority >= 0) meta.push(`权威性: ${item.authority}`)
    if (meta.length > 0) lines.push(`   ${meta.join('  ')}`)
    lines.push('')
  })
  return lines.join('\n').trim()
}

async function callTool(args) {
  const query = typeof args?.query === 'string' ? args.query.trim() : ''
  if (!query) return { isError: true, text: 'query 不能为空' }
  if ([...query].length > 128) return { isError: true, text: 'query 最多 128 个字符' }

  const rawLimit = Number.isInteger(args?.limit) ? args.limit : DEFAULT_LIMIT
  const limit = Math.min(Math.max(rawLimit, 1), MAX_LIMIT)
  const provider = pickProvider(args?.provider)
  // strict 模式下不回退：这个 server 只代表一个引擎，缺 Key 就该让用户看见。
  if (!hasKey(provider)) return { isError: true, text: missingKeyMessage(provider) }

  return provider === 'deepseek'
    ? searchDeepseek(query, limit)
    : searchKimi(query, limit)
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function respond(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') {
    respond(id, {
      protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
    return
  }
  if (method === 'notifications/initialized') return
  if (method === 'ping') {
    respond(id, {})
    return
  }
  if (method === 'tools/list') {
    respond(id, { tools: TOOLS })
    return
  }
  if (method === 'tools/call') {
    if (params?.name !== 'web_search') {
      respondError(id, -32602, `未知工具: ${String(params?.name)}`)
      return
    }
    try {
      const outcome = await callTool(params?.arguments ?? {})
      respond(id, {
        content: [{ type: 'text', text: outcome.text }],
        ...(outcome.isError ? { isError: true } : {}),
      })
    } catch (error) {
      respondError(id, -32603, error instanceof Error ? error.message : String(error))
    }
    return
  }
  if (id !== undefined) respondError(id, -32601, `不支持的方法: ${String(method)}`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\n')
    if (newline < 0) break
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      respondError(null, -32700, 'JSON 解析失败')
      continue
    }
    void handle(message).catch((error) => {
      if (message?.id !== undefined) {
        respondError(message.id, -32603, error instanceof Error ? error.message : String(error))
      }
    })
  }
})
process.stdin.on('end', () => process.exit(0))
