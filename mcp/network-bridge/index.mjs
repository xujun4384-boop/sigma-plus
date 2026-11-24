/**
 * NetworkBridge MCP server（stdio + 本地 WebSocket 桥）。
 *
 * 浏览器扩展已经装好并连到 ws://127.0.0.1:8765/ws/browser；
 * 这里只负责把模型给出的 actions 转发给扩展，并把结果（含截图）回传给模型。
 *
 * 协议：
 *   服务端 → 扩展: { id, action, params }
 *   扩展 → 服务端: { id, success, data | error }
 *   扩展心跳:     { id: "hb-...", action: "heartbeat", params: { ts } }
 */

import { WebSocketServer } from 'ws'

const SERVER_INFO = { name: 'sigma-network-bridge', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const HOST = process.env.NETWORK_BRIDGE_HOST || '127.0.0.1'
const PORT = Number(process.env.NETWORK_BRIDGE_PORT || 8765)
const TIMEOUT_MS = Number(process.env.NETWORK_BRIDGE_TIMEOUT_MS || 60000)
const MAX_TEXT_CHARS = 120000
const SNAPSHOT_ACTIONS = new Set([
  'snapshot',
  'ax_snapshot',
  'screenshot',
  'cdp_screenshot',
  'get_page_text',
  'analyze_screenshot',
])

let socket = null
let connectedAt = 0
let bindError = ''
let pending = new Map()
let counter = 0

const wss = new WebSocketServer({ host: HOST, port: PORT })
wss.on('connection', (ws, request) => {
  const path = (request.url || '').split('?')[0]
  if (path !== '/ws/browser') {
    try {
      ws.close(4004, 'unknown path')
    } catch {
      // 连接可能已经关闭。
    }
    return
  }
  if (socket && socket !== ws) {
    try {
      socket.close(1000, 'new connection')
    } catch {
      // 旧连接可能已经关闭。
    }
  }
  socket = ws
  connectedAt = Date.now()
  ws.on('message', (raw) => {
    let message
    try {
      message = JSON.parse(String(raw))
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    if (message.action === 'heartbeat') return
    if (message.type === 'set_llm_config') return
    if (typeof message.id !== 'string') return
    const entry = pending.get(message.id)
    if (!entry) return
    pending.delete(message.id)
    clearTimeout(entry.timer)
    entry.resolve(message)
  })
  ws.on('close', () => {
    if (socket === ws) {
      socket = null
      connectedAt = 0
    }
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer)
      entry.reject(new Error('浏览器扩展已断开'))
      pending.delete(id)
    }
  })
  ws.on('error', () => {
    // 连接错误由 close 收尾。
  })
})
wss.on('error', (error) => {
  bindError = error?.code === 'EADDRINUSE'
    ? `端口 ${PORT} 已被占用（可能 Sigma 副本后端正在运行）。请关闭占用进程，或改用其他端口并同步修改浏览器扩展的 WebSocket 地址。`
    : `WebSocket 服务启动失败: ${error instanceof Error ? error.message : String(error)}`
})

function status() {
  return {
    running: wss.address() !== null && !bindError,
    host: HOST,
    port: PORT,
    extension_connected: socket !== null,
    ...(connectedAt ? { connected_at: new Date(connectedAt).toISOString() } : {}),
    ...(bindError ? { error: bindError } : {}),
  }
}

function ensureReady() {
  if (bindError) throw new Error(bindError)
  if (!socket) {
    throw new Error('浏览器扩展未连接。请确认 Edge 已安装并启用 NetworkBridge 扩展，'
      + `且扩展的 WebSocket 地址是 ws://${HOST}:${PORT}/ws/browser。`)
  }
}

function sendCommand(action, params, timeoutMs = TIMEOUT_MS) {
  ensureReady()
  const id = `cmd-${++counter}`
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`浏览器操作超时 (${timeoutMs}ms): ${action}`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    try {
      socket.send(JSON.stringify({ id, action, params: params || {} }))
    } catch (error) {
      pending.delete(id)
      clearTimeout(timer)
      reject(new Error(`向扩展发送命令失败: ${error instanceof Error ? error.message : String(error)}`))
    }
  })
}

/** 参数别名与兼容处理，和 Sigma 副本的 skill 行为保持一致。 */
function resolveAction(action, params) {
  const next = { ...(params || {}) }
  let resolved = action

  if (resolved === 'open_url') resolved = 'navigate'
  if (resolved === 'navigate') {
    if (next.url === undefined && next.query !== undefined) next.url = next.query
    if (next.url === undefined) throw new Error('navigate 需要 url 参数')
    lastSnapshotId = 0
  }
  if (resolved === 'fill' || resolved === 'input') {
    resolved = 'fill'
    if (next.value === undefined && next.text !== undefined) next.value = next.text
  }
  if (['click', 'force_click', 'fill', 'scroll_to', 'hover', 'select'].includes(resolved)) {
    if (next.selector === undefined && next.ref !== undefined) next.selector = next.ref
  }
  if (resolved === 'click' && typeof next.selector === 'string' && next.selector.startsWith('@e') && lastSnapshotId > 0) {
    if (next.snapshotId === undefined) next.snapshotId = lastSnapshotId
  }
  if (resolved === 'js_click') resolved = 'force_click'
  if (resolved === 'screenshot' || resolved === 'cdp_screenshot') {
    delete next.analyze
    delete next.prompt
  }
  if (resolved === 'get_bookmarks' && next.query === undefined && next.keyword !== undefined) {
    next.query = next.keyword
  }
  return { action: resolved, params: next }
}

let lastSnapshotId = 0

function splitImage(value) {
  if (typeof value !== 'string' || value === '') return undefined
  if (!value.startsWith('data:')) return { mimeType: 'image/jpeg', data: value }
  const comma = value.indexOf(',')
  if (comma < 0) return undefined
  const meta = value.slice(5, comma)
  const mimeType = meta.split(';')[0] || 'image/jpeg'
  return { mimeType, data: value.slice(comma + 1) }
}

async function executeStep(action, params) {
  if (action === 'analyze_screenshot') {
    const source = params?.source === 'full' ? 'cdp_screenshot' : 'screenshot'
    const shotParams = { ...(params || {}) }
    delete shotParams.action
    delete shotParams.source
    delete shotParams.prompt
    delete shotParams.analyze
    const response = await sendCommand(source, shotParams)
    if (!response.success) {
      return { action, success: false, error: response.error || '截图失败' }
    }
    const data = response.data || {}
    const image = splitImage(data.screenshot)
    return {
      action,
      success: true,
      data: {
        ...(image ? { mimeType: data.mimeType || image.mimeType } : {}),
        ...(data.tabId !== undefined ? { tabId: data.tabId } : {}),
        ...(data.viewport !== undefined ? { viewport: data.viewport } : {}),
        note: '截图已作为图片附加，请直接查看。',
      },
      ...(image ? { images: [image] } : {}),
    }
  }

  const resolved = resolveAction(action, params)
  const response = await sendCommand(resolved.action, resolved.params)
  if (!response.success) {
    return { action, success: false, error: response.error || '浏览器操作失败' }
  }
  const data = response.data ?? response
  if ((action === 'snapshot' || action === 'ax_snapshot') && data && typeof data === 'object') {
    const id = data.snapshotId
    if (typeof id === 'number') lastSnapshotId = id
  }

  if (action === 'screenshot' || action === 'cdp_screenshot') {
    const raw = data && typeof data === 'object' ? data.screenshot : undefined
    const image = splitImage(raw)
    const rest = data && typeof data === 'object' ? { ...data } : {}
    delete rest.screenshot
    delete rest.analyze
    delete rest.prompt
    return {
      action,
      success: true,
      data: { ...rest, ...(image ? { note: '截图已作为图片附加，请直接查看。' } : {}) },
      ...(image ? { images: [image] } : {}),
    }
  }

  return { action, success: true, data }
}

async function runActions(actions) {
  const info = status()
  if (info.error) throw new Error(info.error)
  if (!info.extension_connected) throw new Error('浏览器扩展未连接，无法执行浏览器操作')
  if (!Array.isArray(actions) || actions.length === 0) {
    throw new Error('actions 不能为空：请提供 [{action, ...}, ...]')
  }

  const results = []
  const images = []
  let stoppedEarly = false

  for (let index = 0; index < actions.length; index += 1) {
    const step = actions[index]
    if (typeof step !== 'object' || step === null || typeof step.action !== 'string' || step.action === '') {
      results.push({ index, success: false, error: '步骤缺少 action' })
      stoppedEarly = true
      break
    }
    const params = { ...step }
    delete params.action
    let outcome
    try {
      outcome = await executeStep(step.action, params)
    } catch (error) {
      outcome = {
        action: step.action,
        success: false,
        error: error instanceof Error ? error.message : String(error),
      }
    }
    if (outcome.images) images.push(...outcome.images)
    results.push({ index, ...outcome })
    if (!outcome.success) {
      stoppedEarly = true
      break
    }
  }

  // 没有任何“看页面”的操作时补一次 snapshot，方便模型决定下一步。
  const hasSnapshot = actions.some((step) => (
    typeof step === 'object' && step !== null && SNAPSHOT_ACTIONS.has(step.action)
  ))
  if (!hasSnapshot) {
    try {
      const auto = await executeStep('snapshot', {})
      results.push({ index: results.length, auto: true, ...auto })
    } catch {
      // 自动快照失败不影响已执行结果。
    }
  }

  const summary = {
    total: actions.length,
    completed: results.filter((item) => item.success).length,
    stopped_early: stoppedEarly,
    results: results.map((item) => ({
      ...item,
      ...(item.data && typeof item.data === 'object' && 'screenshot' in item.data
        ? { data: { ...item.data, screenshot: '[image]' } }
        : {}),
    })),
  }
  let text = JSON.stringify(summary, null, 2)
  if (text.length > MAX_TEXT_CHARS) {
    text = `${text.slice(0, MAX_TEXT_CHARS)}\n…（结果过长已截断，请用更小的批次或只看关键字段）`
  }
  return { text, images, ok: !stoppedEarly }
}

const TOOLS = [
  {
    name: 'network_bridge',
    description: '操控用户真实浏览器。通过 actions 数组逐步骤操作：打开网页、快照、点击、填表、截图、标签页管理等。'
      + '一次 3-5 步为宜；一步失败即停止剩余步骤，没有快照类操作时会自动补一次 snapshot。'
      + '优先 DOM：先用 snapshot / get_page_text / ax_snapshot 看懂页面，再用 ref / smart_click 操作；'
      + '只有 DOM 看不到、点不上或需要确认视觉效果时才截图（截图像素会消耗大量视觉 token，不要连续截）。'
      + '动态网页/弹窗优先用 snapshot + smart_click 按语义点击，不要手写易变的 CSS 选择器；'
      + '需要去某个网站时先 get_bookmarks 搜收藏夹，找到真实 URL 再 navigate。',
    inputSchema: {
      type: 'object',
      required: ['actions'],
      additionalProperties: false,
      properties: {
        actions: {
          type: 'array',
          description: '浏览器操作序列；每步是 {action, ...参数}，例如 [{"action":"navigate","url":"https://example.com"},{"action":"snapshot"}]',
          items: {
            type: 'object',
            required: ['action'],
            additionalProperties: true,
            properties: {
              action: { type: 'string', description: '动作名，例如 navigate / snapshot / smart_click / fill / screenshot' },
            },
          },
        },
        session: {
          type: 'string',
          description: '会话标识（兼容旧调用，当前不参与路由）',
        },
      },
    },
  },
  {
    name: 'network_bridge_status',
    description: '查看浏览器桥状态：端口是否监听、扩展是否已连接、失败原因。操作报“扩展未连接”时先用它排查。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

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
      if (name === 'network_bridge_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      if (name === 'network_bridge') {
        const outcome = await runActions(args.actions)
        const content = [{ type: 'text', text: outcome.text }]
        for (const image of outcome.images) {
          content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
        }
        respond(id, { content, ...(outcome.ok ? {} : { isError: true }) })
        return
      }
      respond(id, {
        content: [{ type: 'text', text: `未知工具: ${String(name)}` }],
        isError: true,
      })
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

function shutdown() {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer)
    entry.reject(new Error('桥接服务已退出'))
    pending.delete(id)
  }
  try {
    socket?.close()
  } catch {
    // 忽略关闭错误。
  }
  try {
    wss.close()
  } catch {
    // 忽略关闭错误。
  }
}

process.stdin.on('end', () => {
  shutdown()
  process.exit(0)
})
process.on('SIGTERM', () => {
  shutdown()
  process.exit(0)
})
