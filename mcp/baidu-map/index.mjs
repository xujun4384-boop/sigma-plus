#!/usr/bin/env node
/**
 * 百度地图 Agent Plan MCP server（路线语义规划）。
 *
 * 鉴权：Authorization: Bearer <BAIDU_MAP_AUTH_TOKEN>
 * Base：https://api.map.baidu.com
 * 接口：/agent_plan/v1/place | direction | geocoding | reverse_geocoding | weather
 *
 * 环境变量：
 *   BAIDU_MAP_AUTH_TOKEN  必填，百度地图 Agent Plan Service Key
 *   BAIDU_MAP_BASE_URL    可选，默认 https://api.map.baidu.com
 *   BAIDU_MAP_TIMEOUT_MS  可选，默认 30000
 */

const SERVER_INFO = { name: 'sigma-baidu-map', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const DEFAULT_BASE_URL = 'https://api.map.baidu.com'
const DEFAULT_TIMEOUT_MS = 30000

function env(name) {
  return String(process.env[name] ?? '').trim()
}

function token() {
  return env('BAIDU_MAP_AUTH_TOKEN')
}

function baseUrl() {
  return (env('BAIDU_MAP_BASE_URL') || DEFAULT_BASE_URL).replace(/\/+$/u, '')
}

function timeoutMs() {
  const value = Number(env('BAIDU_MAP_TIMEOUT_MS'))
  return Number.isFinite(value) && value >= 1000 ? value : DEFAULT_TIMEOUT_MS
}

const TOOLS = [
  {
    name: 'baidu_map_direction',
    description:
      '百度地图语义化路线规划：自然语言描述起点/终点/途经点/沿途需求，支持驾车、步行、骑行、公交。'
      + '可返回路线方案，或返回需要消歧的地点列表。用于查“怎么走”“路上顺便买咖啡”这类路线需求。',
    inputSchema: {
      type: 'object',
      required: ['user_raw_request', 'location'],
      additionalProperties: false,
      properties: {
        user_raw_request: {
          type: 'string',
          description: '用户原始路线需求，完整传入，保留“最快/少收费/路上买咖啡”等约束，不要压缩成关键词',
        },
        location: {
          type: 'string',
          description: '用户当前位置，格式 lat,lng（GCJ-02，纬度在前），至少 6 位小数',
        },
        refer_pois: {
          type: 'string',
          description: '地点消歧映射，格式：地点名称:uid,纬度,经度;地点名称:uid,纬度,经度',
        },
      },
    },
  },
  {
    name: 'baidu_map_place',
    description: '百度地图语义化地点检索：按自然语言需求搜索 POI，支持“评分最高/最近/3公里内”等约束。',
    inputSchema: {
      type: 'object',
      required: ['user_raw_request', 'region'],
      additionalProperties: false,
      properties: {
        user_raw_request: { type: 'string', description: '用户原始需求，完整传入，保留约束词' },
        region: { type: 'string', description: '城市或区域，如“北京市”“延庆区”' },
        center: { type: 'string', description: '排序参考点，格式 lat,lng（GCJ-02）' },
        sort: { type: 'string', enum: ['distance', 'relevance'], description: '排序方式，默认 relevance；distance 需要 center' },
      },
    },
  },
  {
    name: 'baidu_map_geocoding',
    description: '百度地图地理编码：完整地址 → GCJ-02 坐标（lat,lng）。',
    inputSchema: {
      type: 'object',
      required: ['address'],
      additionalProperties: false,
      properties: {
        address: { type: 'string', description: '完整地址，越完整越稳定' },
        region: { type: 'string', description: '城市/区域提示，减少歧义' },
      },
    },
  },
  {
    name: 'baidu_map_reverse_geocoding',
    description: '百度地图逆地理编码：GCJ-02 坐标（lat,lng）→ 语义化地址。',
    inputSchema: {
      type: 'object',
      required: ['location'],
      additionalProperties: false,
      properties: {
        location: { type: 'string', description: '坐标，格式 lat,lng（GCJ-02），至少 6 位小数' },
      },
    },
  },
  {
    name: 'baidu_map_weather',
    description: '百度地图天气查询：按行政区名称或坐标查询天气。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        region: { type: 'string', description: '行政区名称，如“北京市”' },
        location: { type: 'string', description: '坐标 lat,lng（GCJ-02）；与 region 至少传一个' },
      },
    },
  },
  {
    name: 'baidu_map_render',
    description: '把 place / direction 返回的 resource_key 转成可打开的百度地图展示链接。',
    inputSchema: {
      type: 'object',
      required: ['resource_key'],
      additionalProperties: false,
      properties: {
        resource_key: { type: 'string', description: 'place / direction 响应里的 resource_key' },
      },
    },
  },
  {
    name: 'baidu_map_status',
    description: '查看百度地图配置：Token 是否配置、服务端点、超时。调用报错时先用它排查。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function status() {
  return {
    provider: 'baidu-agent-plan',
    base_url: baseUrl(),
    token_configured: token() !== '',
    timeout_ms: timeoutMs(),
    tools: TOOLS.map((tool) => tool.name),
  }
}

function ensureToken() {
  if (!token()) {
    throw new Error(
      '未配置百度地图 Agent Plan Token：请在 MCP 设置 → 百度地图 → 凭据 中填写 BAIDU_MAP_AUTH_TOKEN'
      + '（百度地图开放平台 → Agent Plan → Service Key），保存后重新加载。',
    )
  }
}

/** 百度 Agent Plan 的 location 是 lat,lng（纬度在前）。 */
function latLng(value, label) {
  const text = String(value ?? '').trim()
  const match = /^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/u.exec(text)
  if (!match) throw new Error(`${label} 必须是 lat,lng 格式，如 39.915,116.404`)
  const lat = Number(match[1])
  const lng = Number(match[2])
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new Error(`${label} 经纬度超出范围: ${text}`)
  }
  return `${lat},${lng}`
}

async function request(endpoint, params, label) {
  ensureToken()
  const url = new URL(`${baseUrl()}${endpoint}`)
  for (const [name, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue
    url.searchParams.set(name, String(value))
  }
  let response
  try {
    response = await fetch(url, {
      headers: {
        Authorization: `Bearer ${token()}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs()),
    })
  } catch (error) {
    throw new Error(`${label}请求失败: ${error instanceof Error ? error.message : String(error)}`)
  }
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`${label}返回非 JSON（HTTP ${response.status}）: ${text.slice(0, 300)}`)
  }
  if (!response.ok) {
    throw new Error(`${label} HTTP ${response.status}: ${text.slice(0, 300)}`)
  }
  if (payload?.error || payload?.error_code) {
    throw new Error(`${label}错误: ${payload.error || payload.error_message || payload.error_code}`)
  }
  return payload
}

async function direction(args) {
  const requestText = String(args.user_raw_request ?? '').trim()
  if (!requestText) throw new Error('user_raw_request 不能为空')
  return request('/agent_plan/v1/direction', {
    user_raw_request: requestText,
    location: latLng(args.location, 'location'),
    refer_pois: String(args.refer_pois ?? '').trim() || undefined,
  }, '百度路线规划')
}

async function place(args) {
  const requestText = String(args.user_raw_request ?? '').trim()
  const region = String(args.region ?? '').trim()
  if (!requestText) throw new Error('user_raw_request 不能为空')
  if (!region) throw new Error('region 不能为空')
  const sort = args.sort === 'distance' ? 'distance' : 'relevance'
  if (sort === 'distance' && !String(args.center ?? '').trim()) {
    throw new Error('sort=distance 时需要 center')
  }
  return request('/agent_plan/v1/place', {
    user_raw_request: requestText,
    region,
    center: String(args.center ?? '').trim() ? latLng(args.center, 'center') : undefined,
    sort,
  }, '百度地点检索')
}

async function geocoding(args) {
  const address = String(args.address ?? '').trim()
  if (!address) throw new Error('address 不能为空')
  return request('/agent_plan/v1/geocoding', {
    address,
    region: String(args.region ?? '').trim() || undefined,
  }, '百度地理编码')
}

async function reverseGeocoding(args) {
  return request('/agent_plan/v1/reverse_geocoding', {
    location: latLng(args.location, 'location'),
  }, '百度逆地理编码')
}

async function weather(args) {
  const region = String(args.region ?? '').trim()
  const location = String(args.location ?? '').trim()
  if (!region && !location) throw new Error('region 与 location 至少传一个')
  return request('/agent_plan/v1/weather', {
    region: region || undefined,
    location: location ? latLng(location, 'location') : undefined,
  }, '百度天气查询')
}

function render(args) {
  const resourceKey = String(args.resource_key ?? '').trim()
  if (!resourceKey) throw new Error('resource_key 不能为空')
  const url = `https://lbs.baidu.com/mapstatic/agentui_resource.html?resource_key=${encodeURIComponent(resourceKey)}`
  return {
    resource_key: resourceKey,
    url,
    note: '把这个链接给用户，或在支持打开链接的界面中打开；MCP 不会自动启动浏览器。',
  }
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
    const args = params?.arguments ?? {}
    try {
      if (name === 'baidu_map_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      const handlers = {
        baidu_map_direction: direction,
        baidu_map_place: place,
        baidu_map_geocoding: geocoding,
        baidu_map_reverse_geocoding: reverseGeocoding,
        baidu_map_weather: weather,
        baidu_map_render: render,
      }
      const handler = handlers[name]
      if (!handler) {
        respond(id, { content: [{ type: 'text', text: `未知工具: ${String(name)}` }], isError: true })
        return
      }
      const result = await handler(args)
      respond(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] })
    } catch (error) {
      respond(id, {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })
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
