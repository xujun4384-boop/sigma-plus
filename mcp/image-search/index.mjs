/**
 * 关键词图片搜索 MCP server（stdio）。
 *
 * 默认走火山引擎「豆包搜索」Custom 版 image 搜索：
 *   POST https://open.feedcoopapi.com/search_api/web_search
 *   { Query, SearchType: "image", Count, Filter?, QueryControl? }
 *
 * 单次最多返回 5 张，返回图片 URL、来源页、尺寸、形状、清晰度、水印与分类。
 * 服务端会把前几张图下载下来作为 MCP image block 返回，让模型直接看到图。
 */

const SERVER_INFO = { name: 'sigma-image-search', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const PROVIDER = process.env.IMAGE_SEARCH_PROVIDER || 'volcengine'
const ENDPOINT = process.env.VOLCENGINE_SEARCH_ENDPOINT || 'https://open.feedcoopapi.com/search_api/web_search'
const API_KEY = process.env.VOLCENGINE_SEARCH_API_KEY || ''
const TIMEOUT_MS = Number(process.env.IMAGE_SEARCH_TIMEOUT_MS || 20000)
const MAX_COUNT = 5
const MAX_PREVIEW = 3
const MAX_PREVIEW_BYTES = 3 * 1024 * 1024
const ALLOW_PRIVATE = process.env.IMAGE_SEARCH_ALLOW_PRIVATE === '1'
const SHAPES = { landscape: '横长方形', portrait: '竖长方形', square: '方形' }

const TOOLS = [
  {
    name: 'image_search',
    description: '按关键词搜索互联网图片（火山引擎豆包搜索，单次最多 5 张）。'
      + '返回标题、图片 URL、来源页、宽高、形状、清晰度、水印与分类，并把前几张图作为附件直接交给你看。'
      + '适合找参考图、配图、产品图、新闻图与素材；不生成图片，也不做以图搜图。'
      + '图片版权不随结果返回，商用或公开发布前必须回来源页核对。',
    inputSchema: {
      type: 'object',
      required: ['query'],
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '搜索词，1-100 字符，具体主体 + 场景/风格效果更好' },
        count: { type: 'integer', minimum: 1, maximum: MAX_COUNT, default: 5, description: '返回数量，最多 5 张' },
        orientation: {
          type: 'string',
          enum: ['landscape', 'portrait', 'square'],
          description: '只要横图 / 竖图 / 方图',
        },
        min_width: { type: 'integer', minimum: 1, description: '最小宽度（像素）' },
        min_height: { type: 'integer', minimum: 1, description: '最小高度（像素）' },
        max_width: { type: 'integer', minimum: 1, description: '最大宽度（像素）' },
        max_height: { type: 'integer', minimum: 1, description: '最大高度（像素）' },
        rewrite: { type: 'boolean', default: false, description: '是否开启查询改写（会增加耗时）' },
        preview: { type: 'boolean', default: true, description: '是否把前几张图下载下来作为图片附件返回' },
        preview_count: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_PREVIEW,
          default: 3,
          description: '返回几张预览图，最多 3 张',
        },
      },
    },
  },
  {
    name: 'image_search_status',
    description: '查看图片搜索配置：provider、endpoint、API Key 是否已配置。搜索报错时先用它排查。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function status() {
  return {
    provider: PROVIDER,
    endpoint: ENDPOINT,
    key_configured: API_KEY !== '',
    max_count: MAX_COUNT,
    max_preview: MAX_PREVIEW,
    timeout_ms: TIMEOUT_MS,
  }
}

function ensureKey() {
  if (!API_KEY) {
    throw new Error('未配置火山引擎 API Key。请在 MCP 设置里为 image-search 填写 '
      + 'VOLCENGINE_SEARCH_API_KEY（火山引擎控制台 → 联网搜索 → API Key 管理），然后重启或重新加载插件。')
  }
}

function isPrivateHost(hostname) {
  const host = hostname.toLowerCase()
  if (host === 'localhost' || host.endsWith('.localhost')) return true
  if (host === '[::1]' || host === '::1' || host === '0.0.0.0') return true
  if (/^127\./u.test(host) || /^10\./u.test(host) || /^192\.168\./u.test(host) || /^169\.254\./u.test(host)) return true
  const match = /^172\.(\d+)\./u.exec(host)
  if (match) {
    const second = Number(match[1])
    if (second >= 16 && second <= 31) return true
  }
  return false
}

function normalizeUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return ''
  let url
  try {
    url = new URL(value)
  } catch {
    return ''
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return ''
  if (!ALLOW_PRIVATE && isPrivateHost(url.hostname)) return ''
  return url.toString()
}

function buildRequest(args) {
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) throw new Error('query 不能为空')
  const count = Math.min(MAX_COUNT, Math.max(1, Number.isInteger(args.count) ? args.count : MAX_COUNT))
  const body = { Query: query.slice(0, 100), SearchType: 'image', Count: count }

  const filter = {}
  if (Number.isInteger(args.min_width)) filter.ImageWidthMin = args.min_width
  if (Number.isInteger(args.min_height)) filter.ImageHeightMin = args.min_height
  if (Number.isInteger(args.max_width)) filter.ImageWidthMax = args.max_width
  if (Number.isInteger(args.max_height)) filter.ImageHeightMax = args.max_height
  if (typeof args.orientation === 'string' && SHAPES[args.orientation]) {
    filter.ImageShapes = [SHAPES[args.orientation]]
  }
  if (Object.keys(filter).length > 0) body.Filter = filter
  if (args.rewrite === true) body.QueryControl = { QueryRewrite: true }
  return body
}

async function search(body) {
  ensureKey()
  let response
  try {
    response = await fetch(ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${API_KEY}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`请求图片搜索失败: ${reason}（endpoint: ${ENDPOINT}）`)
  }
  const text = await response.text()
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new Error(`图片搜索返回非 JSON（HTTP ${response.status}）: ${text.slice(0, 300)}`)
  }
  if (!response.ok) {
    throw new Error(`图片搜索 HTTP ${response.status}: ${text.slice(0, 300)}`)
  }
  const error = payload?.ResponseMetadata?.Error
  if (error) {
    throw new Error(`图片搜索接口错误 ${error.Code || ''}: ${error.Message || JSON.stringify(error)}`.trim())
  }
  const result = payload?.Result
  if (!result) throw new Error('图片搜索没有返回 Result，请检查账号是否开通【web搜索】')
  return Array.isArray(result.ImageResults) ? result.ImageResults : []
}

function toResult(item, index) {
  const image = item?.Image || {}
  const watermark = image.Watermark === '1' ? true : image.Watermark === '0' ? false : undefined
  return {
    index,
    title: typeof item?.Title === 'string' ? item.Title : '',
    image_url: typeof image.Url === 'string' ? image.Url : '',
    page_url: typeof item?.Url === 'string' ? item.Url : '',
    site: typeof item?.SiteName === 'string' ? item.SiteName : '',
    width: Number.isFinite(image.Width) ? image.Width : undefined,
    height: Number.isFinite(image.Height) ? image.Height : undefined,
    shape: typeof image.Shape === 'string' ? image.Shape : '',
    clarity: typeof image.BlurDes === 'string' ? image.BlurDes : '',
    category: typeof image.Category === 'string' ? image.Category : '',
    ...(watermark === undefined ? {} : { watermark }),
  }
}

async function fetchPreview(url) {
  const safe = normalizeUrl(url)
  if (!safe) throw new Error('图片地址不可用')
  const response = await fetch(safe, {
    signal: AbortSignal.timeout(8000),
    redirect: 'follow',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120 Safari/537.36',
      Accept: 'image/avif,image/webp,image/*,*/*;q=0.8',
    },
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim()
  if (!mimeType.startsWith('image/')) throw new Error(`不是图片: ${mimeType || 'unknown'}`)
  const length = Number(response.headers.get('content-length') || 0)
  if (length > MAX_PREVIEW_BYTES) throw new Error('图片超过 3MB')
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.length > MAX_PREVIEW_BYTES) throw new Error('图片超过 3MB')
  return { mimeType, data: buffer.toString('base64') }
}

async function runSearch(args) {
  const body = buildRequest(args)
  const items = await search(body)
  const results = items.map((item, index) => toResult(item, index + 1))
  if (results.length === 0) {
    return {
      text: `没有找到「${body.Query}」的图片。可以尝试：换更短/更常见的词、去掉尺寸或形状限制、关闭 filter 后重试。`,
      images: [],
    }
  }

  const images = []
  const previewed = []
  const failed = []
  if (args.preview !== false) {
    const limit = Math.min(MAX_PREVIEW, Math.max(1, Number.isInteger(args.preview_count) ? args.preview_count : MAX_PREVIEW))
    const candidates = results.filter((item) => item.image_url).slice(0, limit)
    const settled = await Promise.allSettled(candidates.map((item) => fetchPreview(item.image_url)))
    settled.forEach((outcome, index) => {
      const item = candidates[index]
      if (outcome.status === 'fulfilled') {
        images.push(outcome.value)
        previewed.push(item.index)
      } else {
        failed.push({
          index: item.index,
          reason: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
        })
      }
    })
  }

  const summary = {
    provider: PROVIDER,
    query: body.Query,
    count: results.length,
    results,
    preview: {
      requested: args.preview !== false,
      attached: previewed,
      ...(failed.length > 0 ? { failed } : {}),
    },
    notes: [
      '图片版权信息不随搜索结果返回；商用或公开发布前请打开 page_url 核对授权。',
      'image_url 可能被站点防盗链或失效，附件预览失败时可换一张或打开来源页。',
    ],
  }
  return { text: JSON.stringify(summary, null, 2), images }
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
      if (name === 'image_search_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      if (name === 'image_search') {
        const outcome = await runSearch(args)
        const content = [{ type: 'text', text: outcome.text }]
        for (const image of outcome.images) {
          content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
        }
        respond(id, { content })
        return
      }
      respond(id, { content: [{ type: 'text', text: `未知工具: ${String(name)}` }], isError: true })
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
