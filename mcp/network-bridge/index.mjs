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

import { execFile, spawn } from 'node:child_process'
import { existsSync, promises as fsp } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebSocketServer } from 'ws'

const SERVER_INFO = { name: 'sigma-network-bridge', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const HOST = process.env.NETWORK_BRIDGE_HOST || '127.0.0.1'
const PORT = Number(process.env.NETWORK_BRIDGE_PORT || 8765)
const TIMEOUT_MS = Number(process.env.NETWORK_BRIDGE_TIMEOUT_MS || 60000)
// 扩展未连接时是否自动拉起浏览器；由插件配置开启，避免测试或纯查询场景误启动应用。
const AUTO_LAUNCH = process.env.NETWORK_BRIDGE_AUTO_LAUNCH === '1'
// 浏览器已开着但 MV3 service worker 休眠时，等待 keepalive 自行重连的时间。
const RECONNECT_GRACE_MS = Number(process.env.NETWORK_BRIDGE_RECONNECT_GRACE_MS || 4000)
// 启动一个候选浏览器后，等待扩展连上的时间（扩展 keepalive alarm 最长 30s 唤醒一次）。
const LAUNCH_WAIT_MS = Number(process.env.NETWORK_BRIDGE_LAUNCH_WAIT_MS || 12000)
const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const STATE_FILE = process.env.NETWORK_BRIDGE_STATE_FILE
  || path.join(PROJECT_ROOT, '.sigma-plus', 'network-bridge.json')
const MAX_TEXT_CHARS = 12000
const COMPACT_TEXT_CHARS = 6000
const COMPACT_DATA_KEYS = ['tabId', 'url', 'title', 'navigated', 'typed', 'keypressed', 'clicked', 'waited', 'closed', 'count', 'text_preview', 'element_count', 'elements', 'note']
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
let lastKnownBrowser = ''
let browserEnsureTask = null
// 控制客户端（/ws/control）：crawler 等确定性程序连入，命令被转发给扩展执行。
const controlClients = new Set()

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** 执行 PowerShell 片段；失败或超时返回空串，调用方按“没探测到”处理。 */
function runPowerShell(script, timeout = 8000) {
  if (process.platform !== 'win32') return Promise.resolve('')
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { windowsHide: true, timeout, maxBuffer: 1024 * 1024 },
      (error, stdout) => {
        resolve(error ? '' : String(stdout || '').trim())
      },
    )
  })
}

/** 从 shell\open\command 的命令行里取出可执行文件（兼容带引号与不带引号两种写法）。 */
function executableFromCommand(command) {
  const text = String(command || '').trim()
  if (!text) return ''
  const quoted = text.match(/^"([^"]+)"/)
  if (quoted) return quoted[1]
  const bare = text.match(/^(.+?\.exe)(?=\s|$)/i)
  if (bare) return bare[1]
  return text.split(/\s+/)[0]
}

async function readStateFile() {
  try {
    const raw = await fsp.readFile(STATE_FILE, 'utf8')
    const data = JSON.parse(raw)
    return data && typeof data === 'object' ? data : {}
  } catch {
    return {}
  }
}

async function writeStateFile(next) {
  try {
    await fsp.mkdir(path.dirname(STATE_FILE), { recursive: true })
    await fsp.writeFile(STATE_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  } catch {
    // 状态文件只用于下次加速，写入失败不影响当前调用。
  }
}

/**
 * 扩展连上时，通过这条 TCP 连接反查占用它的进程，得到浏览器可执行文件路径。
 * 这样“哪个浏览器装了扩展”由实际连接决定，不依赖浏览器名称或安装路径。
 */
async function rememberConnectorBrowser(remotePort) {
  const port = Number(remotePort)
  if (!Number.isInteger(port) || port <= 0) return
  const output = await runPowerShell(`
$ErrorActionPreference = 'SilentlyContinue'
$conn = Get-NetTCPConnection -State Established -LocalPort ${PORT} |
  Where-Object { $_.RemotePort -eq ${port} } | Select-Object -First 1
if ($conn) { (Get-Process -Id $conn.OwningProcess).Path }
`)
  const self = process.execPath.toLowerCase()
  const candidate = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line && existsSync(line) && line.toLowerCase() !== self)
  if (!candidate) return
  lastKnownBrowser = candidate
  const state = await readStateFile()
  if (state.browser !== candidate) {
    await writeStateFile({ ...state, browser: candidate, updated_at: new Date().toISOString() })
  }
}

/** 系统默认浏览器：查询 https 的 URL 关联（UserChoice → ProgId → shell\open\command）。 */
async function detectDefaultBrowser() {
  const output = await runPowerShell(`
$ErrorActionPreference = 'SilentlyContinue'
$choice = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice')
if (-not $choice) { exit }
$prog = $choice.GetValue('ProgId')
if (-not $prog) { exit }
$cmdKey = [Microsoft.Win32.Registry]::ClassesRoot.OpenSubKey($prog + '\\shell\\open\\command')
if ($cmdKey) {
  $cmd = $cmdKey.GetValue('')
  if ($cmd) { Write-Output $cmd }
}
`)
  return executableFromCommand(output.split(/\r?\n/)[0])
}

/**
 * 已安装的浏览器：枚举 Windows「默认程序」里的浏览器注册（StartMenuInternet），
 * 以及能力声明中包含 https URL 关联的已注册应用（RegisteredApplications → URLAssociations）。
 * 两处都是系统级的“能打开网页的应用”定义，不涉及浏览器名称或安装路径。
 */
async function detectInstalledBrowsers() {
  // 用 .NET Registry API 而不是 PowerShell 注册表 Provider：后者在部分机器上枚举会长时间卡住。
  const output = await runPowerShell(`
$ErrorActionPreference = 'SilentlyContinue'
$hives = @(
  @('HKCU', [Microsoft.Win32.Registry]::CurrentUser),
  @('HKLM', [Microsoft.Win32.Registry]::LocalMachine)
)
foreach ($pair in $hives) {
  $root = $pair[1].OpenSubKey('Software\\Clients\\StartMenuInternet')
  if (-not $root) { continue }
  foreach ($name in $root.GetSubKeyNames()) {
    $cmdKey = $root.OpenSubKey($name + '\\shell\\open\\command')
    if (-not $cmdKey) { continue }
    $cmd = $cmdKey.GetValue('')
    if ($cmd) { Write-Output $cmd }
  }
}
foreach ($pair in $hives) {
  $apps = $pair[1].OpenSubKey('Software\\RegisteredApplications')
  if (-not $apps) { continue }
  foreach ($name in $apps.GetValueNames()) {
    $caps = $apps.GetValue($name)
    if (-not $caps) { continue }
    foreach ($hive in $hives) {
      $uaKey = $hive[1].OpenSubKey($caps + '\\URLAssociations')
      if (-not $uaKey) { continue }
      $prog = $uaKey.GetValue('https')
      if (-not $prog) { continue }
      $cmdKey = [Microsoft.Win32.Registry]::ClassesRoot.OpenSubKey($prog + '\\shell\\open\\command')
      if (-not $cmdKey) { continue }
      $cmd = $cmdKey.GetValue('')
      if ($cmd) { Write-Output $cmd }
    }
  }
}
`)
  return output
    .split(/\r?\n/)
    .map((line) => executableFromCommand(line.trim()))
    .filter(Boolean)
}

async function browserCandidates() {
  const state = await readStateFile()
  const raw = []
  if (process.env.NETWORK_BRIDGE_BROWSER) raw.push(process.env.NETWORK_BRIDGE_BROWSER)
  if (typeof state.browser === 'string') raw.push(state.browser)
  if (process.platform === 'win32') {
    raw.push(await detectDefaultBrowser())
    raw.push(...await detectInstalledBrowsers())
  }
  const seen = new Set()
  return raw.filter((item) => {
    if (!item) return false
    const key = item.toLowerCase()
    if (seen.has(key)) return false
    seen.add(key)
    try {
      return existsSync(item)
    } catch {
      return false
    }
  })
}

function launchExecutable(executable) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok) => {
      if (settled) return
      settled = true
      resolve(ok)
    }
    try {
      const child = spawn(executable, [], { detached: true, stdio: 'ignore', windowsHide: true })
      child.once('error', () => finish(false))
      child.once('spawn', () => {
        child.unref()
        finish(true)
      })
    } catch {
      finish(false)
    }
  })
}

async function waitForExtension(ms) {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (socket) return true
    await sleep(250)
  }
  return socket !== null
}

/**
 * 保证调用前浏览器侧已经连上：
 * 1. 扩展可能只是 service worker 休眠，先等一个重连窗口；
 * 2. 依次用「显式指定 → 上次连上的浏览器 → 系统默认浏览器 → 其它 https 处理器」启动，直到扩展连上。
 */
async function ensureBrowserForBridge() {
  if (socket) return true
  if (!AUTO_LAUNCH) return false
  if (browserEnsureTask) return browserEnsureTask
  const task = (async () => {
    if (await waitForExtension(RECONNECT_GRACE_MS)) return true
    const candidates = await browserCandidates()
    for (const candidate of candidates) {
      console.error(`[network-bridge] 尝试启动浏览器: ${candidate}`)
      if (!(await launchExecutable(candidate))) continue
      if (await waitForExtension(LAUNCH_WAIT_MS)) {
        lastKnownBrowser = candidate
        const state = await readStateFile()
        await writeStateFile({ ...state, browser: candidate, updated_at: new Date().toISOString() })
        return true
      }
    }
    return socket !== null
  })()
  browserEnsureTask = task.finally(() => {
    browserEnsureTask = null
  })
  return browserEnsureTask
}

void readStateFile().then((state) => {
  if (typeof state.browser === 'string' && existsSync(state.browser)) lastKnownBrowser = state.browser
})

const wss = new WebSocketServer({ host: HOST, port: PORT })
wss.on('connection', (ws, request) => {
  const path = (request.url || '').split('?')[0]
  if (path === '/ws/control') {
    // 确定性控制客户端（crawler 等）：命令转发给扩展，结果原样回传。
    controlClients.add(ws)
    ws.on('message', (raw) => {
      let message
      try {
        message = JSON.parse(String(raw))
      } catch {
        return
      }
      if (!message || typeof message !== 'object') return
      if (typeof message.id !== 'string') return
      if (message.action === 'ping') {
        try {
          ws.send(JSON.stringify({ id: message.id, success: true, data: { pong: true, ...status() } }))
        } catch {
          // 控制客户端可能已经断开。
        }
        return
      }
      if (typeof message.action !== 'string' || message.action === '') {
        try {
          ws.send(JSON.stringify({ id: message.id, success: false, error: '命令缺少 action' }))
        } catch {
          // 忽略。
        }
        return
      }
      relayToExtension(message.action, message.params, ws, message.id)
    })
    ws.on('close', () => {
      controlClients.delete(ws)
    })
    ws.on('error', () => {
      controlClients.delete(ws)
    })
    return
  }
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
  if (AUTO_LAUNCH) void rememberConnectorBrowser(request.socket?.remotePort)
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
    auto_launch: AUTO_LAUNCH,
    ...(lastKnownBrowser ? { browser: lastKnownBrowser } : {}),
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

/**
 * 把控制客户端（/ws/control）的命令转发给扩展，并把结果原样回传给该客户端。
 * 失败、超时、扩展断开都会以 { id, success: false, error } 回传，不抛异常，
 * 保证确定性客户端可以按状态码判断执行结果。
 */
function relayToExtension(action, params, ctrlWs, ctrlMsgId, timeoutMs = TIMEOUT_MS) {
  let cmdId
  let timer
  const reply = (payload) => {
    try {
      ctrlWs.send(JSON.stringify({ id: ctrlMsgId, ...payload }))
    } catch {
      // 控制客户端可能已经断开。
    }
  }
  try {
    ensureReady()
  } catch (error) {
    reply({ success: false, error: error instanceof Error ? error.message : String(error) })
    return
  }
  cmdId = `cmd-${++counter}`
  timer = setTimeout(() => {
    if (!pending.has(cmdId)) return
    pending.delete(cmdId)
    reply({ success: false, error: `浏览器操作超时 (${timeoutMs}ms): ${action}` })
  }, timeoutMs)
  pending.set(cmdId, {
    resolve: (message) => {
      clearTimeout(timer)
      pending.delete(cmdId)
      const success = Boolean(message?.success)
      reply(success
        ? { success: true, data: message?.data ?? message }
        : { success: false, error: message?.error || '浏览器操作失败' })
    },
    reject: (error) => {
      clearTimeout(timer)
      pending.delete(cmdId)
      reply({ success: false, error: error instanceof Error ? error.message : String(error) })
    },
    timer,
  })
  try {
    socket.send(JSON.stringify({ id: cmdId, action, params: params || {} }))
  } catch (error) {
    clearTimeout(timer)
    pending.delete(cmdId)
    reply({ success: false, error: `向扩展发送命令失败: ${error instanceof Error ? error.message : String(error)}` })
  }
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
  if (['navigate', 'close_tab', 'get_page_html', 'get_page_title'].includes(resolved) && next.tabId !== undefined) {
    const tabId = Number(next.tabId)
    if (!Number.isInteger(tabId)) throw new Error(`${resolved} 的 tabId 必须是整数`)
    next.tabId = tabId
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
  if (action === 'inspect_page') {
    const response = await sendCommand('snapshot', params || {})
    if (!response.success) return { action, success: false, error: response.error }
    const raw = response.data?.data || response.data || {}
    const limit = Math.max(1, Math.min(Number(params?.limit) || 12, 30))
    return {
      action,
      success: true,
      data: {
        title: raw.title,
        url: raw.url,
        text_preview: String(raw.text || '').slice(0, 1200),
        element_count: raw.elements?.length || 0,
        elements: (raw.elements || []).slice(0, limit).map((el) => ({
          ref: el.ref, tag: el.tag, selector: el.selector,
          text: String(el.text || '').slice(0, 100),
        })),
        note: '紧凑页面摘要；如需验证选择器，用 crawler YAML extract 小范围试跑，不要拉整页 HTML。',
      },
    }
  }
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

async function runActions(actions, { responseMode = 'full' } = {}) {
  let info = status()
  if (info.error) throw new Error(info.error)
  if (!info.extension_connected && AUTO_LAUNCH) {
    await ensureBrowserForBridge()
    info = status()
  }
  if (!info.extension_connected) {
    const hint = AUTO_LAUNCH
      ? `已尝试自动启动浏览器但扩展仍未连上。请确认该浏览器已安装并启用 NetworkBridge 扩展，`
        + `且扩展的 WebSocket 地址是 ws://${HOST}:${PORT}/ws/browser；`
        + '也可以用 NETWORK_BRIDGE_BROWSER 指定浏览器可执行文件路径。'
      : `请确认 Edge 已安装并启用 NetworkBridge 扩展，且扩展的 WebSocket 地址是 ws://${HOST}:${PORT}/ws/browser。`
    throw new Error(`浏览器扩展未连接，无法执行浏览器操作。${hint}`)
  }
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
  if (!hasSnapshot && responseMode !== 'compact') {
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
  if (responseMode === 'compact') {
    for (const item of summary.results) {
      if (item.data && typeof item.data === 'object') {
        item.data = Object.fromEntries(Object.entries(item.data).filter(([key]) => COMPACT_DATA_KEYS.includes(key)))
      }
    }
  }
  let text = JSON.stringify(summary, null, 2)
  const limit = responseMode === 'compact' ? COMPACT_TEXT_CHARS : MAX_TEXT_CHARS
  if (text.length > limit) {
    text = `${text.slice(0, limit)}\n…（结果过长已截断；请用紧凑模式、局部选择器或减少动作）`
  }
  return { text, images, ok: !stoppedEarly }
}

const TOOLS = [
  {
    name: 'network_bridge',
    description: '操控用户真实浏览器。通过 actions 数组逐步骤操作：打开网页、快照、点击、填表、截图、标签页管理等。'
      + '一次 3-5 步为宜；一步失败即停止剩余步骤。默认没有快照类操作时自动补 snapshot；制作采集 YAML 时必须传 response_mode=compact，关闭自动快照且不返回 HTML/DOM。'
      + '优先 DOM：先用 snapshot / get_page_text / ax_snapshot 看懂页面，再用 ref / smart_click 操作；'
      + '只有 DOM 看不到、点不上或需要确认视觉效果时才截图（截图像素会消耗大量视觉 token，不要连续截）。'
      + '动态网页/弹窗优先用 snapshot + smart_click 按语义点击，不要手写易变的 CSS 选择器；'
      + '需要去某个网站时先 get_bookmarks 搜收藏夹，找到真实 URL 再 navigate。',
    inputSchema: {
      type: 'object',
      required: ['actions'],
      additionalProperties: false,
      properties: {
        response_mode: {
          type: 'string',
          enum: ['full', 'compact'],
          description: 'compact 用于探索/制作 YAML：不自动 snapshot，动作结果仅保留少量状态字段。默认 full（普通浏览器任务）。',
        },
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
        const outcome = await runActions(args.actions, { responseMode: args.response_mode || 'full' })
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
  for (const ctrlWs of controlClients) {
    try {
      ctrlWs.send(JSON.stringify({ success: false, error: '桥接服务已退出' }))
      ctrlWs.close()
    } catch {
      // 控制客户端可能已经断开。
    }
  }
  controlClients.clear()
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
