#!/usr/bin/env node
/**
 * 风鸟（Riskbird）企业查询 MCP server。
 *
 * 依赖为零：stdio + 一行一条 JSON-RPC。
 * API Key 由宿主通过环境变量注入（FENGNIAO_API_KEY / FN_API_KEY），
 * 本进程不会把 key 写进任何输出，也不会回显带 key 的 URL。
 */

const API_BASE = 'https://m.riskbird.com/prod-qbb-api'
const SERVER_INFO = { name: 'sigma-fengniao', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'

const DIMENSIONS = {
  basic_info: { path: '/skills/dataDimension?version=B1', label: '工商基本信息' },
  shareholders: { path: '/skills/dataDimension?version=B2', label: '股东信息' },
  executives: { path: '/skills/dataDimension?version=B3', label: '高级职员' },
  investments: { path: '/skills/dataDimension?version=B4', label: '对外投资' },
  changes: { path: '/skills/dataDimension?version=B5', label: '工商变更' },
  executed: { path: '/skills/dataDimension?version=C2', label: '被执行人' },
  dishonest: { path: '/skills/dataDimension?version=C3', label: '失信被执行人' },
  limit_consumption: { path: '/skills/dataDimension?version=C4', label: '限制高消费' },
  abnormal_operation: { path: '/skills/dataDimension?version=D1', label: '经营异常' },
  serious_illegal: { path: '/skills/dataDimension?version=D2', label: '严重违法' },
  admin_penalty: { path: '/skills/dataDimension?version=D11', label: '行政处罚' },
}

const ENTRY_SCHEMA = {
  type: 'object',
  required: ['entid'],
  properties: {
    entid: {
      type: 'string',
      description: '企业唯一标识，通过 fengniao_search 获取；不要展示给用户',
    },
  },
  additionalProperties: false,
}

const TOOLS = [
  {
    name: 'fengniao_search',
    description: '企业模糊搜索：按中文企业名称关键词搜索，返回企业全称、entid 和经营状态。必须先调用它拿到 entid，才能查其他维度。',
    inputSchema: {
      type: 'object',
      required: ['key'],
      properties: {
        key: { type: 'string', description: '企业简称或全称，例如：腾讯、阿里巴巴、华为' },
      },
      additionalProperties: false,
    },
  },
  ...Object.entries(DIMENSIONS).map(([key, dimension]) => ({
    name: `fengniao_${key}`,
    description: `查询企业${dimension.label}。entid 通过 fengniao_search 获取，不要展示给用户。`,
    inputSchema: ENTRY_SCHEMA,
  })),
]

function apiKey() {
  return process.env.FENGNIAO_API_KEY || process.env.FN_API_KEY || ''
}

function toolByName(name) {
  if (name === 'fengniao_search') {
    return { path: '/skills/searchHint', label: '企业模糊搜索' }
  }
  const key = name.startsWith('fengniao_') ? name.slice('fengniao_'.length) : ''
  const dimension = DIMENSIONS[key]
  return dimension ? { path: dimension.path, label: dimension.label } : undefined
}

async function callApi(tool, args) {
  const key = apiKey()
  if (!key) {
    return {
      isError: true,
      text: 'API Key 未配置：请在 Sigma 的 MCP 设置里为风鸟填写 FENGNIAO_API_KEY，然后重新启用该 server。',
    }
  }

  const url = new URL(API_BASE + tool.path)
  url.searchParams.set('apikey', key)
  for (const [name, value] of Object.entries(args)) {
    if (value === undefined || value === null || value === '') continue
    url.searchParams.set(name, String(value))
  }

  let response
  try {
    response = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    })
  } catch (error) {
    return { isError: true, text: `请求风鸟接口失败：${error instanceof Error ? error.message : String(error)}` }
  }

  const raw = await response.text()
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    return {
      isError: !response.ok,
      text: `风鸟接口返回了非 JSON 内容（HTTP ${response.status}）`,
    }
  }
  return { isError: false, text: formatResponse(payload) }
}

function formatResponse(payload) {
  const code = payload && typeof payload === 'object' ? payload.code : undefined
  const message = payload && typeof payload === 'object' ? payload.msg : undefined
  const data = payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload

  if (typeof code === 'number' && code !== 0 && code !== 20000) {
    if (isEmpty(data)) return '未查询到相关记录。'
    return `查询失败 (code=${code}): ${message ?? ''}`.trim()
  }
  if (data === null || data === undefined) return '未查询到相关记录。'

  if (Array.isArray(data)) {
    if (data.length === 0) return '未查询到相关记录。'
    return data.map((item, index) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) {
        const fields = Object.entries(item)
          .filter(([, value]) => value !== undefined && value !== null && value !== '')
          .map(([field, value]) => `${field}: ${render(value)}`)
        return `[${index + 1}] ${fields.join(' | ')}`
      }
      return `[${index + 1}] ${render(item)}`
    }).join('\n')
  }

  if (typeof data === 'object') {
    const lines = Object.entries(data)
      .filter(([, value]) => value !== undefined && value !== null && value !== '')
      .map(([field, value]) => `${field}: ${render(value)}`)
    return lines.length > 0 ? lines.join('\n') : '查询成功，但无详细数据返回。'
  }

  return render(data)
}

function isEmpty(value) {
  if (value === null || value === undefined) return true
  if (Array.isArray(value)) return value.length === 0
  if (typeof value === 'object') return Object.keys(value).length === 0
  return false
}

function render(value) {
  if (value !== null && typeof value === 'object') return JSON.stringify(value)
  return String(value)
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
    const name = params?.name
    const tool = typeof name === 'string' ? toolByName(name) : undefined
    if (!tool) {
      respondError(id, -32602, `未知工具: ${String(name)}`)
      return
    }
    try {
      const outcome = await callApi(tool, params?.arguments ?? {})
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
