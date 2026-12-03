#!/usr/bin/env node
/**
 * Figma 设计稿读取 MCP server。
 *
 * 依赖为零：stdio + 一行一条 JSON-RPC。
 * Personal Access Token 由宿主通过环境变量注入（FIGMA_TOKEN / FIGMA_API_KEY），
 * 本进程不会把 token 写进任何输出，也不会回显带 token 的请求。
 */

const API_BASE = 'https://api.figma.com/v1'
const SERVER_INFO = { name: 'sigma-figma', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'

const TOOLS = [
  {
    name: 'figma_get_file',
    description:
      '读取 Figma 文件的完整结构：页面列表、图层树、每个节点的文案、尺寸、颜色、字体、圆角、描边、填充等样式。'
      + '可只读整份文件，也可通过 nodeIds 只读指定节点（如某个画板）。'
      + 'fileKey 可从 Figma 链接 /design/<fileKey>/<name> 中取得。',
    inputSchema: {
      type: 'object',
      required: ['fileKey'],
      properties: {
        fileKey: { type: 'string', description: 'Figma 文件 key，例如 e5jICMALE13Rq58NMaXz39' },
        nodeIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选，只读这些节点（如 2461-1381）。留空读整份文件。',
        },
        depth: { type: 'number', description: '可选，图层树深度上限。留空表示不限。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_text',
    description:
      '从 Figma 文件里提取所有可见文案，按「页面 → 画板/分组」分组编号列出，保留层级关系与节点类型。'
      + '适合把设计稿里的标题/正文/标签一次性抽出来用于写稿、排版参考。'
      + '可用 frameFilter 只保留名字匹配的画板，用 includeTypes 限定只抽某些类型的文本节点。',
    inputSchema: {
      type: 'object',
      required: ['fileKey'],
      properties: {
        fileKey: { type: 'string', description: 'Figma 文件 key' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: '可选，限定节点范围' },
        frameFilter: {
          type: 'string',
          description: '可选，只保留画板名包含该关键字的分组（不区分大小写），如 "公众号"。',
        },
        includeTypes: {
          type: 'array',
          items: { type: 'string' },
          description: '可选，只抽这些节点类型，默认 ["TEXT"]。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_styles',
    description:
      '提取 Figma 文件里的样式与设计令牌：填充色、描边色、圆角、阴影、字体族/字重/字号、网格与自动布局参数，按类型汇总。',
    inputSchema: {
      type: 'object',
      required: ['fileKey'],
      properties: {
        fileKey: { type: 'string', description: 'Figma 文件 key' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: '可选，限定节点范围' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_copy',
    description:
      '把设计稿里的文案整理成可直接写稿用的清单：按画板分组、按字号倒序列出每条文案（含字号/字重/node-id），'
      + '并在末尾按字号归类汇总，便于挑选候选标题与正文。适合公众号、长图文等以文字为主的场景。',
    inputSchema: {
      type: 'object',
      required: ['fileKey'],
      properties: {
        fileKey: { type: 'string', description: 'Figma 文件 key' },
        nodeIds: { type: 'array', items: { type: 'string' }, description: '可选，限定节点范围' },
        frameFilter: {
          type: 'string',
          description: '可选，只保留画板名包含该关键字的分组，如 "公众号"。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_render',
    description:
      '把 Figma 文件里的指定节点渲染成 PNG 并下载到本地目录，返回本地文件路径。用于直接看设计稿长什么样。',
    inputSchema: {
      type: 'object',
      required: ['fileKey', 'nodeIds'],
      properties: {
        fileKey: { type: 'string', description: 'Figma 文件 key' },
        nodeIds: {
          type: 'array',
          items: { type: 'string' },
          description: '要渲染的节点 id 列表，如 ["2461-1381"]。',
        },
        scale: { type: 'number', description: '缩放倍数，默认 2。' },
        format: { type: 'string', description: 'png 或 svg，默认 png。' },
        outputDir: { type: 'string', description: '保存目录，默认当前工作目录下的 figma-output。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_list_pages',
    description: '列出 Figma 文件的所有页面（Page）名称与顶层节点，用于快速了解文件结构。',
    inputSchema: {
      type: 'object',
      required: ['fileKey'],
      properties: {
        fileKey: { type: 'string', description: 'Figma 文件 key' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_get_comments',
    description: '读取 Figma 文件里的评论（含评论人、时间、回复），用于了解设计稿的评审意见。',
    inputSchema: {
      type: 'object',
      required: ['fileKey'],
      properties: {
        fileKey: { type: 'string', description: 'Figma 文件 key' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'figma_parse_link',
    description:
      '从一段 Figma 链接或纯文本里解析出 fileKey 与 node-id，并检查当前 token 是否有权限访问该文件。',
    inputSchema: {
      type: 'object',
      required: ['input'],
      properties: {
        input: { type: 'string', description: 'Figma 链接，例如 https://www.figma.com/design/KEY/name?node-id=1-2' },
      },
      additionalProperties: false,
    },
  },
]

function token() {
  return process.env.FIGMA_TOKEN || process.env.FIGMA_API_KEY || ''
}

function toolByName(name) {
  return TOOLS.find((tool) => tool.name === name)
}

async function figmaFetch(path, query) {
  const key = token()
  if (!key) {
    throw new Error(
      'Figma Token 未配置：请在 Sigma 的 MCP 设置里为 Figma 填写 FIGMA_TOKEN（Personal Access Token），然后重新启用该 server。',
    )
  }
  const url = new URL(API_BASE + path)
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) {
      if (value.length === 0) continue
      url.searchParams.set(name, value.join(','))
    } else {
      url.searchParams.set(name, String(value))
    }
  }

  let response
  try {
    response = await fetch(url, {
      headers: { 'X-Figma-Token': key, accept: 'application/json' },
      signal: AbortSignal.timeout(60_000),
    })
  } catch (error) {
    throw new Error(`访问 Figma API 失败：${error instanceof Error ? error.message : String(error)}`)
  }

  const raw = await response.text()
  if (!response.ok) {
    let detail = raw.slice(0, 400)
    try {
      const parsed = JSON.parse(raw)
      detail = parsed?.err ?? parsed?.message ?? detail
    } catch {
      // 保留原始文本
    }
    const hint = response.status === 403
      ? '（403：token 缺少对应 scope，或无权访问该文件；检查是否勾选了 file_content:read / file_metadata:read）'
      : response.status === 404
        ? '（404：fileKey 错误，或该文件不在当前账号可访问范围内）'
        : ''
    throw new Error(`Figma API 返回 HTTP ${response.status}: ${detail}${hint}`)
  }
  try {
    return JSON.parse(raw)
  } catch {
    throw new Error('Figma API 返回了非 JSON 内容')
  }
}

/** 读取文件（可选只取部分节点）。 */
async function readFile(fileKey, nodeIds) {
  if (nodeIds && nodeIds.length > 0) {
    const payload = await figmaFetch(`/files/${encodeURIComponent(fileKey)}/nodes`, { ids: nodeIds })
    const nodes = payload?.nodes ?? {}
    return { ...payload, document: nodes }
  }
  const payload = await figmaFetch(`/files/${encodeURIComponent(fileKey)}`)
  return { ...payload, document: payload?.document ?? {} }
}

function colorToHex(color) {
  if (!color || typeof color !== 'object') return undefined
  const toHex = (value) => Math.round((value ?? 0) * 255).toString(16).padStart(2, '0')
  const r = toHex(color.r)
  const g = toHex(color.g)
  const b = toHex(color.b)
  const alpha = color.a === undefined ? 1 : color.a
  return alpha >= 1 ? `#${r}${g}${b}`.toUpperCase() : `#${r}${g}${b}${toHex(alpha)}`.toUpperCase()
}

function paintSummary(paints) {
  if (!Array.isArray(paints) || paints.length === 0) return undefined
  const parts = []
  for (const paint of paints) {
    if (paint.visible === false) continue
    if (paint.type === 'SOLID') {
      const hex = colorToHex(paint.color)
      if (hex) parts.push(hex)
    } else if (typeof paint.type === 'string' && paint.type.startsWith('GRADIENT')) {
      const stops = (paint.gradientStops ?? [])
        .map((stop) => `${colorToHex(stop.color)}@${Math.round((stop.position ?? 0) * 100)}%`)
        .join(' → ')
      parts.push(`渐变(${stops})`)
    } else if (paint.type === 'IMAGE') {
      parts.push('图片填充')
    }
  }
  return parts.length > 0 ? parts.join(', ') : undefined
}

/** 把一个节点压缩成「类型/名称/文案/尺寸/样式」的紧凑描述。 */
function describeNode(node, depth, maxDepth) {
  if (!node || typeof node !== 'object') return undefined
  const lines = []
  const indent = '  '.repeat(Math.max(0, depth))
  const type = node.type ?? 'NODE'
  const name = node.name ?? ''
  const parts = [`${type}${name ? ` "${name}"` : ''}`]

  if (node.absoluteBoundingBox) {
    const box = node.absoluteBoundingBox
    parts.push(`${Math.round(box.width)}×${Math.round(box.height)}`)
  }
  if (node.layoutMode && node.layoutMode !== 'NONE') {
    const gap = node.itemSpacing !== undefined ? ` gap:${node.itemSpacing}` : ''
    const pad = node.paddingTop !== undefined
      ? ` pad:${node.paddingTop}/${node.paddingRight}/${node.paddingBottom}/${node.paddingLeft}`
      : ''
    parts.push(`layout:${node.layoutMode}${gap}${pad}`)
  }
  if (node.constraints) {
    const c = node.constraints
    parts.push(`constraint:${c.horizontal}/${c.vertical}`)
  }
  if (node.cornerRadius !== undefined) parts.push(`radius:${node.cornerRadius}`)
  if (node.rectangleCornerRadii) parts.push(`radii:${node.rectangleCornerRadii.join('/')}`)
  const fills = paintSummary(node.fills)
  if (fills) parts.push(`fill:${fills}`)
  if (node.strokeWeight !== undefined && node.strokeWeight > 0) parts.push(`strokeWeight:${node.strokeWeight}`)
  const strokes = paintSummary(node.strokes)
  if (strokes) parts.push(`stroke:${strokes}`)
  if (node.opacity !== undefined && node.opacity !== 1) parts.push(`opacity:${node.opacity}`)
  if (Array.isArray(node.effects) && node.effects.length > 0) {
    const effects = node.effects
      .filter((effect) => effect.visible !== false)
      .map((effect) => {
        if (effect.type === 'DROP_SHADOW') {
          return `shadow(${colorToHex(effect.color)},${effect.radius ?? 0}px,${effect.offset?.x ?? 0}/${effect.offset?.y ?? 0})`
        }
        if (effect.type === 'LAYER_BLUR') return `blur(${effect.radius ?? 0}px)`
        return effect.type
      })
      .filter(Boolean)
    if (effects.length > 0) parts.push(`effects:${effects.join(',')}`)
  }
  if (node.style?.fontFamily) {
    const style = node.style
    parts.push(`font:${style.fontFamily}/${style.fontWeight ?? 400}/${Math.round(style.fontSize ?? 0)}px${style.lineHeightPx ? `/lh:${Math.round(style.lineHeightPx)}` : ''}`)
    if (style.letterSpacing) parts.push(`ls:${style.letterSpacing}`)
    if (style.textAlignHorizontal) parts.push(`align:${style.textAlignHorizontal}`)
  }
  if (node.visible === false) parts.push('hidden')

  const chars = typeof node.characters === 'string' ? node.characters : undefined
  if (chars !== undefined) {
    const flat = chars.replace(/\s+/gu, ' ').trim()
    parts.push(`text:"${flat}"`)
  }

  lines.push(`${indent}- ${parts.join(' | ')}`)

  const children = Array.isArray(node.children) ? node.children : undefined
  if (children && (maxDepth === undefined || depth < maxDepth)) {
    for (const child of children) {
      const line = describeNode(child, depth + 1, maxDepth)
      if (line) lines.push(line)
    }
  }
  return lines.join('\n')
}

function fileHeader(fileKey, document) {
  const name = document?.name ?? '(未命名)'
  const lastModified = document?.lastModified ? new Date(document.lastModified).toISOString() : '未知'
  return [
    `文件: ${name}`,
    `fileKey: ${fileKey}`,
    `最后修改: ${lastModified}`,
    `版本: ${document?.version ?? '未知'}`,
  ].join('\n')
}

function pagesOf(document) {
  const root = document?.document ?? document
  const children = Array.isArray(root?.children) ? root.children : []
  return children.filter((child) => child.type === 'CANVAS')
}

function renderFile(fileKey, document, args) {
  const depth = args.depth
  const pages = pagesOf(document)
  const header = fileHeader(fileKey, document)
  const body = pages
    .map((page) => describeNode(page, 0, depth))
    .filter(Boolean)
    .join('\n')
  return `${header}\n\n${body}`
}

function collectText(node, depth, out, includeTypes) {
  if (!node || typeof node !== 'object') return
  const chars = typeof node.characters === 'string' ? node.characters : undefined
  const indent = '  '.repeat(Math.max(0, depth))
  const type = node.type ?? 'NODE'
  if (chars !== undefined && chars.trim() !== '' && includeTypes.has(type)) {
    const flat = chars.replace(/\s+/gu, ' ').trim()
    out.push(`${indent}[${type}] ${node.name ? `${node.name} → ` : ''}${flat}`)
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectText(child, depth + 1, out, includeTypes)
  }
}

/** 判断一个顶层节点是否是「画板/容器」：有子节点且名字有意义。 */
function isContainer(node) {
  if (!node || !Array.isArray(node.children) || node.children.length === 0) return false
  return node.type !== 'TEXT'
}

function renderText(fileKey, document, args) {
  const includeTypes = new Set(
    Array.isArray(args.includeTypes) && args.includeTypes.length > 0
      ? args.includeTypes
      : ['TEXT'],
  )
  const frameFilter = typeof args.frameFilter === 'string' ? args.frameFilter.trim().toLowerCase() : ''
  const pages = pagesOf(document)
  const out = []
  let frameIndex = 0

  for (const page of pages) {
    const pageName = page.name ?? '未命名'
    const lines = []
    for (const top of page.children ?? []) {
      if (frameFilter && !String(top.name ?? '').toLowerCase().includes(frameFilter)) continue
      if (!isContainer(top)) {
        // 顶层就是文本节点，直接列出
        const single = []
        collectText(top, 0, single, includeTypes)
        if (single.length === 0) continue
        frameIndex += 1
        lines.push(`  【${frameIndex}】${top.type} "${top.name ?? ''}"`)
        lines.push(...single.map((line) => `      ${line.trim()}`))
        continue
      }
      const single = []
      collectText(top, 0, single, includeTypes)
      if (single.length === 0) continue
      frameIndex += 1
      lines.push(`  【${frameIndex}】${top.type} "${top.name ?? ''}"`)
      lines.push(...single)
    }
    if (lines.length === 0) continue
    out.push(`## 页面：${pageName}`)
    out.push(...lines)
    out.push('')
  }

  if (out.length === 0) return '没有匹配到任何文本节点（可放宽 frameFilter 或 includeTypes）。'
  out.unshift(`文件：${document?.document?.name ?? '(未命名)'}　fileKey: ${fileKey}`)
  out.unshift(`共提取 ${frameIndex} 个画板/分组内的文案。`)
  return out.join('\n')
}

function collectStyles(node, depth, out) {
  if (!node || typeof node !== 'object') return
  const indent = '  '.repeat(Math.max(0, depth))
  const parts = []
  const fills = paintSummary(node.fills)
  const strokes = paintSummary(node.strokes)
  if (fills) parts.push(`fill:${fills}`)
  if (strokes) parts.push(`stroke:${strokes}`)
  if (node.cornerRadius !== undefined && node.cornerRadius > 0) parts.push(`radius:${node.cornerRadius}`)
  if (node.strokeWeight !== undefined && node.strokeWeight > 0) parts.push(`strokeWeight:${node.strokeWeight}`)
  if (node.style?.fontFamily) {
    const style = node.style
    parts.push(`font:${style.fontFamily}/${style.fontWeight ?? 400}/${Math.round(style.fontSize ?? 0)}px`)
  }
  if (node.layoutMode && node.layoutMode !== 'NONE') parts.push(`layout:${node.layoutMode}`)
  if (parts.length > 0) {
    out.push(`${indent}${node.type ?? 'NODE'} "${node.name ?? ''}" → ${parts.join(' | ')}`)
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectStyles(child, depth + 1, out)
  }
}

function renderStyles(fileKey, document) {
  const pages = pagesOf(document)
  const out = []
  for (const page of pages) {
    out.push(`## 页面: ${page.name ?? '未命名'}`)
    collectStyles(page, 0, out)
    out.push('')
  }
  return out.join('\n')
}

function renderPages(fileKey, document) {
  const pages = pagesOf(document)
  const lines = [`文件: ${document?.document?.name ?? '(未命名)'}`, `fileKey: ${fileKey}`, '']
  for (const page of pages) {
    lines.push(`- 页面 "${page.name ?? '未命名'}"：${page.children?.length ?? 0} 个顶层节点`)
    for (const frame of page.children ?? []) {
      const box = frame.absoluteBoundingBox
      const size = box ? `${Math.round(box.width)}×${Math.round(box.height)}` : '尺寸未知'
      lines.push(`    - ${frame.type} "${frame.name ?? ''}" (${size})`)
    }
  }
  return lines.join('\n')
}

function collectCopy(node, depth, out, includeTypes) {
  if (!node || typeof node !== 'object') return
  const chars = typeof node.characters === 'string' ? node.characters : undefined
  const type = node.type ?? 'NODE'
  if (chars !== undefined && chars.trim() !== '' && includeTypes.has(type)) {
    const flat = chars.replace(/\s+/gu, ' ').trim()
    const size = node.style?.fontSize ? Math.round(node.style.fontSize) : undefined
    const weight = node.style?.fontWeight ?? undefined
    out.push({ text: flat, depth, type, name: node.name ?? '', size, weight, nodeId: node.id })
  }
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectCopy(child, depth + 1, out, includeTypes)
  }
}

/**
 * 把设计稿文案整理成「标题 / 副标题 / 正文 / 标签」四类清单，
 * 按字号粗细推断层级，直接可用于写公众号时选材。
 */
function renderCopy(fileKey, document, args) {
  const includeTypes = new Set(['TEXT'])
  const frameFilter = typeof args.frameFilter === 'string' ? args.frameFilter.trim().toLowerCase() : ''
  const pages = pagesOf(document)
  const blocks = []
  let frameIndex = 0

  for (const page of pages) {
    for (const top of page.children ?? []) {
      if (frameFilter && !String(top.name ?? '').toLowerCase().includes(frameFilter)) continue
      const items = []
      collectCopy(top, 0, items, includeTypes)
      if (items.length === 0) continue
      frameIndex += 1
      blocks.push({ index: frameIndex, page: page.name ?? '未命名', name: top.name ?? '', items })
    }
  }

  if (blocks.length === 0) return '没有匹配到任何文本节点（可放宽 frameFilter）。'

  const out = [
    `文件：${document?.document?.name ?? '(未命名)'}　fileKey: ${fileKey}`,
    `共 ${blocks.length} 个画板/分组。`,
    '',
  ]

  for (const block of blocks) {
    out.push(`━━━ 【${block.index}】${block.page} / ${block.name} ━━━`)
    const sorted = [...block.items].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))
    for (const item of sorted) {
      const size = item.size ? `${item.size}px` : '未知字号'
      const weight = item.weight ? `/${item.weight}` : ''
      out.push(`  · [${size}${weight}] ${item.text}`)
      if (item.nodeId) out.push(`      node: ${item.nodeId}`)
    }
    out.push('')
  }

  out.push('─── 按字号归类（候选标题/正文） ───')
  const bySize = new Map()
  for (const block of blocks) {
    for (const item of block.items) {
      const key = item.size ?? 0
      if (!bySize.has(key)) bySize.set(key, [])
      bySize.get(key).push(item.text)
    }
  }
  for (const size of [...bySize.keys()].sort((a, b) => b - a)) {
    const items = bySize.get(size)
    const unique = [...new Set(items)]
    out.push(`  ${size}px（${items.length} 条，${unique.length} 条去重）：${unique.slice(0, 30).join(' / ')}`)
  }

  return out.join('\n')
}

async function renderImages(fileKey, nodeIds, args) {
  const format = (args.format ?? 'png').toLowerCase()
  const scale = args.scale ?? 2
  const outputDir = args.outputDir ?? 'figma-output'
  const payload = await figmaFetch(`/images/${encodeURIComponent(fileKey)}`, {
    ids: nodeIds,
    format,
    scale: format === 'png' ? scale : undefined,
  })
  const images = payload?.images ?? {}
  const errors = payload?.err ?? null
  if (errors && Object.keys(errors).length > 0) {
    throw new Error(`Figma 渲染出错：${JSON.stringify(errors)}`)
  }
  const { mkdir, writeFile } = await import('node:fs/promises')
  const { resolve } = await import('node:path')
  const dir = resolve(process.cwd(), outputDir)
  await mkdir(dir, { recursive: true })
  const saved = []
  for (const [nodeId, url] of Object.entries(images)) {
    if (!url) continue
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) })
    if (!response.ok) continue
    const buffer = Buffer.from(await response.arrayBuffer())
    const safe = String(nodeId).replace(/[^A-Za-z0-9_-]/gu, '_')
    const file = resolve(dir, `${safe}.${format}`)
    await writeFile(file, buffer)
    saved.push(file)
  }
  return saved
}

async function callTool(name, args) {
  switch (name) {
    case 'figma_get_file': {
      const document = await readFile(args.fileKey, args.nodeIds)
      return renderFile(args.fileKey, document, args)
    }
    case 'figma_get_text': {
      const document = await readFile(args.fileKey, args.nodeIds)
      return renderText(args.fileKey, document, args)
    }
    case 'figma_get_copy': {
      const document = await readFile(args.fileKey, args.nodeIds)
      return renderCopy(args.fileKey, document, args)
    }
    case 'figma_get_styles': {
      const document = await readFile(args.fileKey, args.nodeIds)
      return renderStyles(args.fileKey, document)
    }
    case 'figma_list_pages': {
      const document = await readFile(args.fileKey, undefined)
      return renderPages(args.fileKey, document)
    }
    case 'figma_get_comments': {
      const payload = await figmaFetch(`/files/${encodeURIComponent(args.fileKey)}/comments`)
      const comments = payload?.comments ?? []
      if (comments.length === 0) return '该文件暂无评论。'
      return comments.map((comment, index) => {
        const user = comment.user?.handle ?? comment.user?.email ?? '未知用户'
        const when = comment.created_at ? new Date(comment.created_at).toISOString() : '未知时间'
        const message = (comment.message ?? '').replace(/\s+/gu, ' ').trim()
        return `[${index + 1}] ${user} @ ${when}: ${message}`
      }).join('\n')
    }
    case 'figma_render': {
      const saved = await renderImages(args.fileKey, args.nodeIds ?? [], args)
      if (saved.length === 0) return '没有渲染出任何图片（节点可能不存在或无渲染权限）。'
      return `已渲染并保存到本地：\n${saved.join('\n')}`
    }
    case 'figma_parse_link': {
      const input = String(args.input ?? '')
      const design = input.match(/figma\.com\/(?:file|design|board)\/([A-Za-z0-9]+)/u)
      const node = input.match(/node-id=([0-9]+[-:][0-9]+)/u)
      const fileKey = design?.[1] ?? input.trim()
      const nodeId = node?.[1]
      const lines = [`fileKey: ${fileKey}`]
      if (nodeId) lines.push(`nodeId: ${nodeId.replace('-', ':')}`)
      if (design) {
        try {
          const document = await readFile(fileKey, undefined)
          lines.push(`✓ token 可访问该文件：${document?.document?.name ?? '未知名称'}`)
        } catch (error) {
          lines.push(`✗ 无法访问该文件：${error instanceof Error ? error.message : String(error)}`)
        }
      } else {
        lines.push('（未识别出 Figma 链接，只做了格式解析）')
      }
      return lines.join('\n')
    }
    default:
      throw new Error(`未知工具: ${name}`)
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
    if (!toolByName(name)) {
      respondError(id, -32602, `未知工具: ${String(name)}`)
      return
    }
    try {
      const text = await callTool(name, params?.arguments ?? {})
      respond(id, { content: [{ type: 'text', text }] })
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
