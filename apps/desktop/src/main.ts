import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, protocol, shell, Tray } from 'electron'
import type { NativeImage } from 'electron'
import type { OpenDialogOptions } from 'electron'
import { existsSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path'
import {
  Kernel,
  SESSION_EVENT,
  countConversationTurns,
  countUnreadReplies,
  errorMessage,
  formatIssues,
  replayMessages,
  replaySessionMessages,
  selfWorkspaceTagPath,
  splitLines,
  touchesTaggedSelfWorkspace,
  uiRpcPermissions,
  validateConfig,
  pendingQuestionsFromEvents,
  type Agent,
  type JsonSchema,
  type LlmImagePart,
  type SessionEvent,
  type ToolDefinition,
  type UserQuestionAnswerItem,
  type UserQuestionReply,
  type UserQuestionResult,
} from '@sigma-plus/core'
import {
  bundleEntry,
  loadUiPlugins,
  renderShellHtml,
  resolvePluginConfig,
  type UiRuntimePlugin,
} from '@sigma-plus/ui-bundler'
import { listDirectory, readTextFile, resolveWithin } from './fs.ts'
import { WorkspaceWatcher, type WorkspaceFileEvent } from './fs-watch.ts'
import { LEGACY_SHELL_NOTICE, clipTitle, sessionTitleFromEvents, userSearchText } from './session-title.ts'
import {
  APPROVAL_SCRIPT,
  ASK_USER_SCRIPT,
  BRAND_SCRIPT,
  CHAT_SCRIPT,
  CHAT_TURNS_SCRIPT,
  COMPACT_ADAPT_SCRIPT,
  DETAIL_SCRIPT,
  elementPointScript,
  FILE_RELOAD_SCRIPT,
  FONT_SCRIPT,
  FS_WATCH_SCRIPT,
  LAYOUT_SCRIPT,
  MARKET_SCRIPT,
  MCP_SCRIPT,
  MODELS_SCRIPT,
  PLUGIN_PANEL_SCRIPT,
  PREVIEW_SCRIPT,
  PROJECT_MEMORY_SCRIPT,
  RESIZE_SCRIPT,
  SESSION_SEARCH_SCRIPT,
  SCHEDULE_SCRIPT,
  TOGGLE_SCRIPT,
  TOOLS_SCRIPT,
  TERMINAL_SCRIPT,
  TODO_SCRIPT,
  UI_CONFIG_SCRIPT,
  WATCH_SCRIPT,
  WORKSPACE_SCRIPT,
  WINDOW_SCRIPT,
} from './smoke-scripts.ts'
import { UiStateStore, type LayoutValue, type ThemeMode } from './ui-state.ts'
import { UserProfileStore } from './user-profile.ts'

protocol.registerSchemesAsPrivileged([{
  scheme: 'sigma',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
  },
}])

const projectRoot = resolve(__dirname, '../../..')
const homeDir = process.env.SIGMA_PLUS_HOME
  ? resolve(process.env.SIGMA_PLUS_HOME)
  : join(projectRoot, '.sigma-plus')
/** 首次启动没有保存过工作目录时用它；smoke 用环境变量指到临时目录。 */
const initialWorkspace = process.env.SIGMA_PLUS_WORKSPACE
  ? resolve(process.env.SIGMA_PLUS_WORKSPACE)
  : projectRoot
const smoke = process.env.SIGMA_SMOKE === '1'
const runtimeEntry = join(projectRoot, 'packages', 'ui', 'src', 'browser.ts')
/** 界面静态资源目录（应用图标等）：通过 sigma://app/assets/ 只读分发。 */
const assetsDir = join(projectRoot, 'apps', 'desktop', 'assets')
/** 任务栏图标用深色版：蓝色在深色任务栏上过于抢眼。 */
const appIcon = join(assetsDir, 'sigma-icon-dark.png')
const bundleCache = new Map<string, string>()
const uiState = new UiStateStore(join(homeDir, 'ui-state.json'))
/** 内核插件的用户覆盖（启停 + 配置）。 */
const userProfile = new UserProfileStore(join(homeDir, 'profile.json'))
/** 界面插件的用户覆盖；与内核清单分文件，避免把界面条目混进内核 profile。 */
const uiProfile = new UserProfileStore(join(homeDir, 'ui-plugins.json'))
/** 本进程发起的运行：runId → 取消信号 + 会话 id（新会话在第一条事件后回填）。 */
const runs = new Map<string, { controller: AbortController; sessionId?: string }>()
/** 会话列表最多扫这么多个文件；只展示属于当前工作目录的会话。 */
const SESSION_SCAN_LIMIT = 200
const SESSION_LIST_LIMIT = 50
/** 搜索结果数量限制只作用于展示，不影响扫描全部会话。 */
const SESSION_SEARCH_RESULT_LIMIT = 100
const ATTACHMENT_PROMPT_PREFIX = '以下文件已附加到本轮对话，请先用 read 工具读取：'

/** 外观模式解析：自动模式按时间（19:00–08:00 深色，其余浅色）。 */
function resolveThemeMode(mode: ThemeMode): 'dark' | 'light' {
  if (mode !== 'auto') return mode
  const hour = new Date().getHours()
  return hour >= 19 || hour < 8 ? 'dark' : 'light'
}

/** 最新一轮的结果：完成 / 中断（取消、超步数、未收尾）/ 失败。 */
function sessionTurnStatus(events: readonly SessionEvent[]): 'completed' | 'interrupted' | 'failed' {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event) continue
    if (event.type === 'turn/end') {
      const reason = (event.data as { reason?: unknown } | undefined)?.reason
      if (reason === 'error') return 'failed'
      if (reason === 'aborted' || reason === 'max-iterations') return 'interrupted'
      return 'completed'
    }
    // 有开始没有收尾：会话在运行中被关掉或崩溃。
    if (event.type === 'turn/start') return 'interrupted'
  }
  return 'interrupted'
}

/**
 * 最后一轮以失败收尾时的错误信息。loop 保证 error 事件紧邻对应的 turn/end，
 * 所以只在这条 turn/end 的 reason 是 error 时才回传，避免拿上一轮的旧错误。
 */
function lastTurnError(events: readonly SessionEvent[]): { message: string; at?: string } | undefined {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event) continue
    if (event.type === 'turn/start') return undefined
    if (event.type !== 'turn/end') continue
    const reason = (event.data as { reason?: unknown } | undefined)?.reason
    if (reason !== 'error') return undefined
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const prior = events[cursor]
      if (!prior) continue
      if (prior.type === 'error') {
        const message = (prior.data as { message?: unknown } | undefined)?.message
        return {
          message: typeof message === 'string' && message.trim() ? message : '运行失败',
          ...(prior.ts ? { at: prior.ts } : {}),
        }
      }
      if (prior.type === 'turn/start') break
    }
    return { message: '运行失败' }
  }
  return undefined
}

let kernel: Kernel | undefined
/** 审批事件的内核订阅；内核重建时整体替换。 */
let approvalOffs: Array<{ dispose(): void }> = []
/** 市场安装/卸载事件的订阅；内核重建时整体替换。 */
let marketOffs: Array<{ dispose(): void }> = []
/** 用户提问事件的订阅；内核重建时整体替换。 */
let questionOffs: Array<{ dispose(): void }> = []
/** 远程插件统一事件源：桌面不再只显示自己发起的 run。 */
let remoteAgentOff: { dispose(): void } | undefined
/** 定时任务投递事件的订阅；内核重建时整体替换。 */
let scheduleOffs: Array<{ dispose(): void }> = []
/** 终端会话状态事件：前端据此推送刷新，不再轮询。 */
let terminalOff: { dispose(): void } | undefined
/** 任务完成通知点击后要求打开会话；内核重建时整体替换。 */
let notifyOff: { dispose(): void } | undefined
/** 全局模型选择变化（桌面或手机/平板任一端修改）；内核重建时整体替换。 */
let llmSelectionOff: { dispose(): void } | undefined
let mainWindow: BrowserWindow | null = null
/** 系统托盘：Skydive 模式把主窗口收起来后，靠它恢复窗口。 */
let tray: Tray | null = null

function ensureTray(): void {
  if (tray) return
  try {
    const image = nativeImage.createFromPath(appIcon)
    tray = new Tray(image.isEmpty() ? appIcon : image.resize({ width: 16, height: 16 }))
  } catch {
    // 图标缺失时不阻塞隐藏窗口。
    return
  }
  tray.setToolTip('Sigma Plus')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示 Sigma', click: () => restoreMainWindowFromTray() },
    { type: 'separator' },
    { label: '退出 Sigma', click: () => app.quit() },
  ]))
  tray.on('click', () => restoreMainWindowFromTray())
  tray.on('double-click', () => restoreMainWindowFromTray())
}

function restoreMainWindowFromTray(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  mainWindow.setSkipTaskbar(false)
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

function hideMainWindowToTray(): void {
  if (!mainWindow || mainWindow.isDestroyed()) return
  ensureTray()
  mainWindow.setSkipTaskbar(true)
  mainWindow.hide()
}
/** 启动动画窗口：正式启动时盖在主界面前面，播完交叉淡出。 */
let splashWindow: BrowserWindow | null = null
/** 启动动画至少完整播一遍（HTML 里停在 4.55s）。 */
const SPLASH_MIN_MS = 4600
/** 启动动画与主界面交叉淡入淡出的时长。 */
const SPLASH_FADE_MS = 260
let plugins: UiRuntimePlugin[] = []
/** 用户打开的目标文件夹；默认先用应用目录，启动时恢复上次选择。 */
let workspaceRoot = initialWorkspace
/** 当前工作目录额外附加的目录（agent 同样可读写）。 */
let extraDirs: string[] = []
/** 每个进行中的 run 期间，工作区监听到的文件变化（runId → 路径 → add/change/unlink）。 */
const runFileEvents = new Map<string, Map<string, WorkspaceFileEvent['kind']>>()
const fsWatcher = new WorkspaceWatcher(
  (paths) => {
    mainWindow?.webContents.send('sigma:fs:changed', { paths })
  },
  (paths) => {
    mainWindow?.webContents.send('sigma:file:changed', { paths })
  },
  (events) => {
    // 工具的 write/edit 只能覆盖自己写的内容；脚本、命令等外部写入靠这里兜底。
    // 并行运行时无法可靠判断变化属于哪个会话：只信工具自身的 changes 上报。
    if (runFileEvents.size !== 1) return
    const current = runFileEvents.values().next().value
    if (!current) return
    for (const event of events) current.set(event.path, event.kind)
  },
)

interface UiReadySummary {
  slots?: number
  panels?: number
  errors?: number
}

interface WorkspaceRuntime {
  setRoot(root: string): void
  setExtras(dirs: string[]): void
}

/**
 * 兼容旧版本：界面插件的覆盖曾被写进内核 profile.json。
 * 启动时把 ui-* 条目迁到 ui-plugins.json，否则内核会看到没有 path 的条目。
 */
async function migrateUiOverrides(): Promise<void> {
  const kernelFile = join(homeDir, 'profile.json')
  let parsed: { plugins?: unknown }
  try {
    parsed = JSON.parse(await readFile(kernelFile, 'utf8')) as { plugins?: unknown }
  } catch {
    return
  }
  if (!Array.isArray(parsed.plugins)) return

  const uiEntries: Array<Record<string, unknown>> = []
  const kernelEntries: unknown[] = []
  for (const item of parsed.plugins) {
    const id = typeof item === 'object' && item !== null ? (item as { id?: unknown }).id : undefined
    if (typeof id === 'string' && id.startsWith('ui-')) uiEntries.push(item as Record<string, unknown>)
    else kernelEntries.push(item)
  }
  if (uiEntries.length === 0) return

  const uiFile = join(homeDir, 'ui-plugins.json')
  let existing: Array<Record<string, unknown>> = []
  try {
    const raw = JSON.parse(await readFile(uiFile, 'utf8')) as { plugins?: unknown }
    if (Array.isArray(raw.plugins)) existing = raw.plugins as Array<Record<string, unknown>>
  } catch {
    existing = []
  }
  const merged = new Map<string, Record<string, unknown>>()
  for (const entry of [...existing, ...uiEntries]) merged.set(entry.id as string, { ...merged.get(entry.id as string), ...entry })
  await writeFile(uiFile, `${JSON.stringify({ plugins: [...merged.values()] }, null, 2)}\n`, 'utf8')
  await writeFile(kernelFile, `${JSON.stringify({ plugins: kernelEntries }, null, 2)}\n`, 'utf8')
}

/** UI 插件的有效配置：profile 默认值 + 用户覆盖 + schema 默认值。 */
function effectiveUiConfig(plugin: UiRuntimePlugin): Record<string, unknown> {
  const override = uiProfile.get(plugin.id)?.config
  return resolvePluginConfig(
    plugin.configSchema,
    plugin.config,
    typeof override === 'object' && override !== null && !Array.isArray(override)
      ? override as Record<string, unknown>
      : undefined,
  )
}

async function getBundle(entry: string): Promise<string> {
  const cached = bundleCache.get(entry)
  if (cached !== undefined) return cached
  const code = await bundleEntry(entry)
  bundleCache.set(entry, code)
  return code
}

function js(body: string): Response {
  return new Response(body, { headers: { 'content-type': 'text/javascript; charset=utf-8' } })
}

/** 本地媒体服务器端口：PDF / 视频 / 音频 直接从这里按 http 加载。 */
let mediaServerPort = 0

/** 启动本地 HTTP 媒体服务器：Node 原生处理 Range 与流式响应。 */
function startMediaServer(): Promise<void> {
  const { createServer } = require('node:http') as typeof import('node:http')
  const { statSync, createReadStream } = require('node:fs') as typeof import('node:fs')

  const server = createServer((req, res) => {
    try {
      const raw = (req.url ?? '').slice(1) // 去掉前导 /
      let filePath = decodeURIComponent(raw)
      // Windows 盘符路径 /C:/... 去掉前导斜杠
      if (/^\/[a-zA-Z]:/u.test(filePath)) filePath = filePath.slice(1)
      // 校验目标在工作区或附加目录内
      try {
        resolveFsTarget(filePath)
      } catch {
        res.writeHead(403)
        res.end('forbidden')
        return
      }

      const fileStat = statSync(filePath)
      if (!fileStat.isFile()) {
        res.writeHead(400)
        res.end('not a file')
        return
      }

      const mime = SIGMA_FILE_MIME[filePath.slice(filePath.lastIndexOf('.')).toLowerCase()] ?? 'application/octet-stream'
      const range = req.headers.range
      if (range) {
        const match = /^bytes=(\d*)-(\d*)$/u.exec(range)
        if (match) {
          let start = match[1] ? Number.parseInt(match[1], 10) : 0
          let end = match[2] ? Number.parseInt(match[2], 10) : fileStat.size - 1
          if (Number.isNaN(start)) start = 0
          if (Number.isNaN(end) || end >= fileStat.size) end = fileStat.size - 1
          if (start > end || start >= fileStat.size) {
            res.writeHead(416, { 'Content-Range': `bytes */${fileStat.size}` })
            res.end()
            return
          }
          if (end - start + 1 > MAX_MEDIA_CHUNK) end = Math.min(start + MAX_MEDIA_CHUNK - 1, fileStat.size - 1)
          const size = end - start + 1
          res.writeHead(206, {
            'Content-Type': mime,
            'Content-Length': String(size),
            'Content-Range': `bytes ${start}-${end}/${fileStat.size}`,
            'Accept-Ranges': 'bytes',
          })
          createReadStream(filePath, { start, end }).pipe(res)
          return
        }
      }
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': String(fileStat.size),
        'Accept-Ranges': 'bytes',
      })
      createReadStream(filePath).pipe(res)
    } catch (error) {
      res.writeHead(500)
      res.end(error instanceof Error ? error.message : String(error))
    }
  })

  return new Promise((resolveStart) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address === 'object') mediaServerPort = address.port
      console.log(`[media] 本地媒体服务器已启动: http://127.0.0.1:${mediaServerPort}`)
      resolveStart()
    })
  })
}

function registerProtocol(): void {
  protocol.handle('sigma', async (request) => {
    const url = new URL(request.url)
    if (url.host !== 'app') return new Response('not found', { status: 404 })
    const pathname = decodeURIComponent(url.pathname)

    try {
      if (pathname === '/' || pathname === '/index.html') {
        return new Response(renderShellHtml(plugins, {
          includeConfigScript: false,
          theme: resolveThemeMode(uiState.get().theme),
        }), {
          headers: {
            'content-type': 'text/html; charset=utf-8',
            // 媒体与 PDF 由本地 http 媒体服务器直出（见 startMediaServer）。
            'content-security-policy': `default-src 'self' sigma:; script-src 'self' sigma: 'unsafe-inline'; style-src 'self' 'unsafe-inline' sigma:; img-src 'self' data: sigma: https: http://127.0.0.1:*; media-src 'self' http://127.0.0.1:*; frame-src 'self' sigma: http://127.0.0.1:*;`,
          },
        })
      }

      if (pathname === '/runtime.js') {
        return js(await getBundle(runtimeEntry))
      }

      if (pathname.startsWith('/assets/')) {
        const file = resolveWithin(assetsDir, pathname.slice('/assets/'.length))
        const mime = SIGMA_FILE_MIME[extname(file).toLowerCase()]
        if (!mime) return new Response('not found', { status: 404 })
        return new Response(await readFile(file), {
          headers: { 'content-type': mime, 'cache-control': 'no-cache' },
        })
      }

      if (pathname.startsWith('/plugins/') && pathname.endsWith('.js')) {
        const id = pathname.slice('/plugins/'.length, -'.js'.length)
        const plugin = plugins.find((item) => item.id === id)
        if (!plugin) return new Response(`未找到 UI 插件: ${id}`, { status: 404 })
        return js(await getBundle(plugin.entry))
      }

      return new Response('not found', { status: 404 })
    } catch (error) {
      return new Response(errorMessage(error), { status: 500 })
    }
  })
}

/** PDF / 视频 / 音频的 MIME 表，本地媒体服务器按扩展名分发。 */
const SIGMA_FILE_MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo', '.mkv': 'video/x-matroska', '.m4v': 'video/x-m4v',
  '.ogv': 'video/ogg', '.flv': 'video/x-flv', '.wmv': 'video/x-ms-wmv',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg', '.opus': 'audio/opus', '.wma': 'audio/x-ms-wma',
  '.aif': 'audio/aiff', '.aiff': 'audio/aiff',
  '.pdf': 'application/pdf',
  // Markdown 里的相对图片也走本地媒体服务器
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp',
  '.ico': 'image/x-icon', '.avif': 'image/avif', '.svg': 'image/svg+xml',
}
/**
 * 会话媒体文件名是 <hash>.<ext>：按扩展名还原 mediaType，
 * 让界面不用再传一遍类型就能直接拼 data URL。
 */
function mediaTypeFromRef(ref: string): string {
  const dot = ref.lastIndexOf('.')
  if (dot < 0) return 'application/octet-stream'
  return SIGMA_FILE_MIME[ref.slice(dot).toLowerCase()] ?? 'application/octet-stream'
}

/** 单次 Range 响应的最大字节数：太大 FFmpegDemuxer 会读错。 */
const MAX_MEDIA_CHUNK = 4 * 1024 * 1024

/** 当前 UI 插件清单：启动注入与市场安装后的增量同步共用。 */
function uiPluginEntries(): Array<Record<string, unknown>> {
  return plugins.map((plugin) => ({
    id: plugin.id,
    ...(plugin.name ? { name: plugin.name } : {}),
    url: `/plugins/${plugin.id}.js`,
    enabled: uiState.isEnabled(plugin.id),
    locked: plugin.locked === true,
    config: effectiveUiConfig(plugin),
  }))
}

/** 市场安装/卸载后重算 UI 插件清单；清单变化时通知渲染进程就地加载/卸下。 */
async function refreshUiPlugins(): Promise<void> {
  const before = plugins.map((plugin) => plugin.id).join(',')
  try {
    plugins = await loadUiPlugins(
      projectRoot,
      join(projectRoot, 'profiles', 'ui.json'),
      [join(homeDir, 'plugins')],
    )
  } catch (error) {
    console.error('UI 插件清单刷新失败:', error)
    return
  }
  bundleCache.clear()
  const after = plugins.map((plugin) => plugin.id).join(',')
  if (before === after) return
  mainWindow?.webContents.send('sigma:ui:plugins-changed', { plugins: uiPluginEntries() })
}

function registerIpc(): void {
  ipcMain.on('sigma:ui-config', (event) => {
    event.returnValue = {
      activeLayoutId: uiState.get().activeLayoutId,
      theme: uiState.get().theme,
      plugins: uiPluginEntries(),
    }
  })

  ipcMain.handle('sigma:ui:theme:get', () => uiState.get().theme)
  ipcMain.handle('sigma:ui:theme:set', async (_event, payload: unknown) => {
    const mode = (payload as { mode?: unknown } | undefined)?.mode
    await uiState.setTheme(mode === 'light' || mode === 'dark' ? mode : 'auto')
    return {}
  })

  // 工作区文件监听开关：默认关闭，打开后立即重建监听，关闭后立即停止。
  ipcMain.handle('sigma:ui:watch-workspace:get', () => uiState.get().watchWorkspace)

  ipcMain.handle('sigma:ui:watch-workspace:set', async (_event, payload: unknown) => {
    const enabled = (payload as { enabled?: unknown } | undefined)?.enabled
    if (typeof enabled !== 'boolean') throw new Error('参数不合法')
    await uiState.setWatchWorkspace(enabled)
    restartFsWatcher()
    // 刚打开监听时补一次整树刷新：关闭期间产生的文件不在 chokidar 的事件里。
    if (enabled) mainWindow?.webContents.send('sigma:fs:changed', { paths: [] })
    return { enabled }
  })

  ipcMain.handle('sigma:ui:list-plugins', () => (
    plugins.map((plugin) => ({
      id: plugin.id,
      ...(plugin.name ? { name: plugin.name } : {}),
      enabled: uiState.isEnabled(plugin.id),
      locked: plugin.locked === true,
    }))
  ))

  ipcMain.handle('sigma:ui:set-enabled', async (_event, payload: unknown) => {
    const data = payload as { id?: unknown; enabled?: unknown } | undefined
    const id = typeof data?.id === 'string' ? data.id : ''
    const enabled = data?.enabled
    if (!id || typeof enabled !== 'boolean') throw new Error('参数不合法')

    const plugin = plugins.find((item) => item.id === id)
    if (!plugin) throw new Error(`未知 UI 插件: ${id}`)
    if (plugin.locked && !enabled) throw new Error('内置插件不能禁用')

    await uiState.setPluginEnabled(id, enabled)
  })

  ipcMain.handle('sigma:ui:get-layout-state', (_event, payload: unknown) => {
    const id = (payload as { id?: unknown } | undefined)?.id
    if (typeof id !== 'string' || !id) throw new Error('缺少布局 id')
    return uiState.layoutState(id)
  })

  ipcMain.handle('sigma:ui:set-layout-state', async (_event, payload: unknown) => {
    const data = payload as { id?: unknown; state?: unknown } | undefined
    const id = typeof data?.id === 'string' ? data.id : ''
    const state = data?.state
    if (!id || typeof state !== 'object' || state === null || Array.isArray(state)) {
      throw new Error('参数不合法')
    }
    await uiState.setLayoutState(id, sanitizeLayoutValues(state as Record<string, unknown>))
    return {}
  })

  ipcMain.handle('sigma:ui:set-active-layout', async (_event, payload: unknown) => {
    const id = (payload as { id?: unknown } | undefined)?.id
    if (id !== null && id !== undefined && typeof id !== 'string') {
      throw new Error('布局 id 不合法')
    }
    await uiState.setActiveLayout(typeof id === 'string' ? id : null)
  })

  ipcMain.handle('sigma:plugin:invoke', async (event, payload: unknown) => {
    if (!kernel) throw new Error('内核尚未就绪')
    if (!mainWindow || event.sender !== mainWindow.webContents || event.sender.isDestroyed()) {
      throw new Error('插件调用来源不受信任')
    }
    const frame = event.senderFrame
    if (!frame || frame !== mainWindow.webContents.mainFrame) {
      throw new Error('插件调用必须来自应用主页面')
    }
    const origin = new URL(frame.url)
    if (origin.protocol !== 'sigma:' || origin.host !== 'app') {
      throw new Error('插件调用来源不受信任')
    }
    const data = payload as { pluginId?: unknown; operation?: unknown; payload?: unknown } | undefined
    const pluginId = typeof data?.pluginId === 'string' ? data.pluginId : ''
    const operation = typeof data?.operation === 'string' ? data.operation : ''
    if (!pluginId || !operation) throw new Error('缺少插件 id 或操作名')
    // 当前 UI 插件共享同一 realm：权限是启用插件声明的并集，不是插件间隔离。
    // 声明式界面额外按 manifest.ui 引用自动授予最小 RPC 权限：
    // 插件声明了某个操作给界面用，界面才能调用它。
    const permissions = [
      ...plugins
        .filter((plugin) => uiState.isEnabled(plugin.id))
        .flatMap((plugin) => plugin.permissions),
      ...(kernel?.describePlugins() ?? [])
        .filter((info) => info.enabled && info.ui)
        .flatMap((info) => uiRpcPermissions(info.id, info.ui)),
    ]
    const caller = kernel.ctx.child('desktop-ui', permissions)
    return kernel.rpc.invoke(pluginId, operation, data?.payload ?? {}, caller)
  })

  ipcMain.handle('sigma:plugins:list', () => listHostPlugins())

  ipcMain.handle('sigma:plugins:set-enabled', async (_event, payload: unknown) => {
    const data = payload as { id?: unknown; enabled?: unknown } | undefined
    const id = typeof data?.id === 'string' ? data.id : ''
    const enabled = data?.enabled
    if (!id || typeof enabled !== 'boolean') throw new Error('参数不合法')

    const uiPlugin = plugins.find((plugin) => plugin.id === id)
    if (uiPlugin) {
      if (uiPlugin.locked && !enabled) throw new Error('内置插件不能禁用')
      await uiState.setPluginEnabled(id, enabled)
      return {}
    }

    const info = kernel?.describePlugins().find((plugin) => plugin.id === id)
    if (!info) throw new Error(`未知插件: ${id}`)
    if (info.locked && !enabled) throw new Error('内置插件不能禁用')
    if (enabled && info.selfWorkspaceLock === true && selfWorkspaceProtected()) {
      throw new Error(`当前工作区是 Sigma Plus 自身目录，插件「${info.name || info.id}」已锁定，无法启用`)
    }
    await userProfile.setEnabled(id, enabled)
    return await reloadKernel() ? { reloaded: true } : { restartRequired: true }
  })

  ipcMain.handle('sigma:plugins:set-config', async (_event, payload: unknown) => {
    const data = payload as { id?: unknown; config?: unknown } | undefined
    const id = typeof data?.id === 'string' ? data.id : ''
    const config = data?.config
    if (!id || typeof config !== 'object' || config === null || Array.isArray(config)) {
      throw new Error('参数不合法')
    }

    const uiPlugin = plugins.find((plugin) => plugin.id === id)
    if (uiPlugin) {
      if (!uiPlugin.configSchema) throw new Error('该插件没有配置项')
      const issues = validateConfig(uiPlugin.configSchema as JsonSchema, config)
      if (issues.length > 0) {
        throw new Error(`配置不合法: ${formatIssues(issues)}`)
      }
      await uiProfile.setConfig(id, config as Record<string, unknown>)
      const applied = effectiveUiConfig(uiPlugin)
      // 通知界面插件就地重载；不依赖调用方是哪个页面。
      mainWindow?.webContents.send('sigma:ui:config-changed', { id, config: applied })
      return { reloaded: true, config: applied }
    }

    const info = kernel?.describePlugins().find((plugin) => plugin.id === id)
    if (!info) throw new Error(`未知插件: ${id}`)
    if (!info.configSchema) throw new Error('该插件没有配置项')
    if (info.selfWorkspaceLock === true && selfWorkspaceProtected()) {
      throw new Error(`当前工作区是 Sigma Plus 自身目录，插件「${info.name || info.id}」已锁定，无法修改配置`)
    }

    const issues = validateConfig(info.configSchema as JsonSchema, config)
    if (issues.length > 0) {
      throw new Error(`配置不合法: ${formatIssues(issues)}`)
    }

    await userProfile.setConfig(id, config as Record<string, unknown>)
    return await reloadKernel() ? { reloaded: true } : { restartRequired: true }
  })

  ipcMain.handle('sigma:shell:open-external', async (event, payload: unknown) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) {
      throw new Error('打开链接的来源不受信任')
    }
    const url = (payload as { url?: unknown } | undefined)?.url
    if (typeof url !== 'string' || url.length > 4096) throw new Error('链接不合法')
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      throw new Error('链接不合法')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('只允许打开 http/https 链接')
    }
    await shell.openExternal(parsed.toString())
  })

  ipcMain.handle('sigma:approval:answer', (_event, payload: unknown) => {
    const data = payload as { id?: unknown; allow?: unknown } | undefined
    const id = typeof data?.id === 'string' ? data.id : ''
    if (!id || typeof data?.allow !== 'boolean') throw new Error('参数不合法')
    kernel?.approval.settle(id, data.allow ? 'allowed-once' : 'rejected')
    return {}
  })

  ipcMain.handle('sigma:question:pending', async () => {
    const pending = kernel?.questions.pending() ?? []
    return Promise.all(pending.map((request) => withSessionTitle(request)))
  })

  ipcMain.handle('sigma:question:answer', (_event, payload: unknown) => {
    if (!kernel) throw new Error('内核尚未就绪')
    const data = payload as { requestId?: unknown; reply?: unknown } | undefined
    const requestId = typeof data?.requestId === 'string' ? data.requestId : ''
    if (!requestId) throw new Error('缺少 requestId')
    const reply = sanitizeQuestionReply(data?.reply)
    if (!reply) throw new Error('回答格式不合法')
    return kernel.questions.answer(requestId, reply)
  })

  ipcMain.handle('sigma:window:minimize', () => {
    mainWindow?.minimize()
  })

  ipcMain.handle('sigma:window:toggle-maximize', () => {
    const win = mainWindow
    if (!win) return false
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
    return win.isMaximized()
  })

  ipcMain.handle('sigma:window:close', () => {
    mainWindow?.close()
  })

  ipcMain.handle('sigma:window:is-maximized', () => mainWindow?.isMaximized() ?? false)

  ipcMain.handle('sigma:window:hide-to-tray', () => {
    hideMainWindowToTray()
  })

  ipcMain.handle('sigma:window:show-from-tray', () => {
    restoreMainWindowFromTray()
  })

  // 工作区：用户打开的「目标文件夹」。所有文件操作与新建会话都以它为根。
  ipcMain.handle('sigma:workspace:get', () => ({ path: workspaceRoot }))

  ipcMain.handle('sigma:workspace:choose', async () => {
    // 先判空再弹目录框：让用户选完才被拒是最差的手感。
    await assertWorkspaceSwitchable()
    const path = await pickDirectory('选择目标文件夹')
    if (!path) return null
    await assertDirectory(path)
    workspaceRoot = path
    await uiState.setWorkspacePath(path)
    extraDirs = uiState.workspaceExtras(path)
    syncWorkspace()
    restartFsWatcher()
    notifyWorkspaceChanged()
    return { path }
  })

  ipcMain.handle('sigma:workspace:extras:list', () => ({ dirs: [...extraDirs] }))

  ipcMain.handle('sigma:workspace:extras:add', async () => {
    const path = await pickDirectory('添加附加目录')
    if (!path) return null
    await assertDirectory(path)
    if (isInsideRoot(workspaceRoot, path) || isInsideRoot(path, workspaceRoot)) {
      throw new Error('附加目录不能与目标文件夹重叠')
    }
    if (extraDirs.some((dir) => samePath(dir, path))) throw new Error('该目录已在附加目录中')
    extraDirs = [...extraDirs, path]
    await uiState.setWorkspaceExtras(workspaceRoot, extraDirs)
    syncWorkspace()
    restartFsWatcher()
    notifyWorkspaceChanged()
    return { dirs: [...extraDirs] }
  })

  ipcMain.handle('sigma:workspace:extras:remove', async (_event, payload: unknown) => {
    const path = (payload as { path?: unknown } | undefined)?.path
    if (typeof path !== 'string' || !path) throw new Error('缺少目录路径')
    extraDirs = extraDirs.filter((dir) => !samePath(dir, path))
    await uiState.setWorkspaceExtras(workspaceRoot, extraDirs)
    syncWorkspace()
    restartFsWatcher()
    notifyWorkspaceChanged()
    return { dirs: [...extraDirs] }
  })

  ipcMain.handle('sigma:fs:list', async (_event, payload: unknown) => {
    const path = (payload as { path?: unknown } | undefined)?.path
    const { root, relative: rel } = resolveFsTarget(typeof path === 'string' ? path : '')
    return listDirectory(root, rel)
  })

  ipcMain.handle('sigma:fs:read', async (_event, payload: unknown) => {
    const path = (payload as { path?: unknown } | undefined)?.path
    if (typeof path !== 'string' || !path) throw new Error('缺少文件路径')
    const { root, relative: rel } = resolveFsTarget(path)
    return readTextFile(root, rel)
  })

  // 读文件为 base64（用于 DOCX / XLSX / 图片等二进制预览）
  ipcMain.handle('sigma:fs:read-base64', async (_event, payload: unknown) => {
    const path = (payload as { path?: unknown } | undefined)?.path
    if (typeof path !== 'string' || !path) throw new Error('缺少文件路径')
    const { root, relative: rel } = resolveFsTarget(path)
    const full = resolveWithin(root, rel)
    const buffer = await readFile(full)
    return { path, base64: buffer.toString('base64') }
  })

  // 给 PDF / 视频 / 音频返回本地媒体服务器 URL：绕开 protocol.handle 的媒体流问题
  ipcMain.handle('sigma:fs:get-url', async (_event, payload: unknown) => {
    const path = (payload as { path?: unknown } | undefined)?.path
    if (typeof path !== 'string' || !path) throw new Error('缺少文件路径')
    const { root, relative: rel } = resolveFsTarget(path)
    const full = resolveWithin(root, rel)
    if (!mediaServerPort) throw new Error('媒体服务器尚未就绪')
    return { url: `http://127.0.0.1:${mediaServerPort}/${encodeURI(full)}` }
  })

  // 写文件（编辑器保存用）
  ipcMain.handle('sigma:fs:write', async (_event, payload: unknown) => {
    const data = payload as { path?: unknown; content?: unknown } | undefined
    const path = data?.path
    if (typeof path !== 'string' || !path) throw new Error('缺少文件路径')
    if (typeof data?.content !== 'string') throw new Error('缺少文件内容')
    const { root, relative: rel } = resolveFsTarget(path)
    const full = resolveWithin(root, rel)
    await writeFile(full, data.content, 'utf8')
    return { path }
  })

  // ── 文件树右键操作 ──

  /** IPC 传入的路径可能是工作区相对路径，也可能是附加目录的绝对路径。 */
  const resolveEntry = (path: string): { root: string; full: string } => {
    const { root, relative: rel } = resolveFsTarget(path)
    return { root, full: resolveWithin(root, rel) }
  }

  const readPathPayload = (payload: unknown, key = 'path'): string => {
    const value = (payload as Record<string, unknown> | undefined)?.[key]
    if (typeof value !== 'string' || value === '') throw new Error(`缺少 ${key}`)
    return value
  }

  const pathExists = async (target: string): Promise<boolean> => {
    try {
      await stat(target)
      return true
    } catch {
      return false
    }
  }

  /** child 是否等于 parent 或位于其内部（Windows 大小写不敏感交给 relative 处理）。 */
  const isInside = (parent: string, child: string): boolean => {
    const rel = relative(parent, child)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  }

  const isRootEntry = (full: string): boolean => (
    samePath(full, workspaceRoot) || extraDirs.some((dir) => samePath(dir, full))
  )

  ipcMain.handle('sigma:fs:create-file', async (_event, payload: unknown) => {
    const { full } = resolveEntry(readPathPayload(payload))
    if (await pathExists(full)) throw new Error('同名文件已存在')
    await writeFile(full, '', { flag: 'wx' })
    return { path: full }
  })

  ipcMain.handle('sigma:fs:mkdir', async (_event, payload: unknown) => {
    const { full } = resolveEntry(readPathPayload(payload))
    if (await pathExists(full)) throw new Error('同名文件夹已存在')
    await mkdir(full)
    return { path: full }
  })

  ipcMain.handle('sigma:fs:rename', async (_event, payload: unknown) => {
    const data = payload as { name?: unknown } | undefined
    const { root, full } = resolveEntry(readPathPayload(payload))
    if (isRootEntry(full)) throw new Error('不能重命名根目录')
    const name = typeof data?.name === 'string' ? data.name.trim() : ''
    if (!name) throw new Error('缺少新名称')
    if (/[\\/]/u.test(name)) throw new Error('名称不能包含路径分隔符')
    const dest = resolveWithin(root, join(dirname(full), name))
    if (samePath(dest, full)) return { path: full }
    if (await pathExists(dest)) throw new Error('同名文件已存在')
    await rename(full, dest)
    return { path: dest }
  })

  ipcMain.handle('sigma:fs:delete', async (_event, payload: unknown) => {
    const { full } = resolveEntry(readPathPayload(payload))
    if (isRootEntry(full)) throw new Error('不能删除根目录')
    await rm(full, { recursive: true, force: false })
    return { path: full }
  })

  /** 复制 / 移动：目标目录里同名项视为冲突；跨盘移动回落为「复制 + 删除」。 */
  const transferEntry = async (
    source: string,
    targetDir: string,
    mode: 'copy' | 'move',
  ): Promise<{ path: string }> => {
    const { full: sourceFull } = resolveEntry(source)
    const { full: targetFull } = resolveEntry(targetDir)
    if (isRootEntry(sourceFull)) throw new Error('不能复制或移动根目录')
    const info = await stat(targetFull)
    if (!info.isDirectory()) throw new Error('目标不是文件夹')
    if (mode === 'copy' && isInside(sourceFull, targetFull)) throw new Error('不能复制到自身内部')
    const dest = join(targetFull, basename(sourceFull))
    const destRoot = [workspaceRoot, ...extraDirs].find((root) => isInside(root, dest))
    if (!destRoot) throw new Error('目标路径越界')
    if (await pathExists(dest)) throw new Error('目标位置已存在同名项')
    if (mode === 'copy') {
      await cp(sourceFull, dest, { recursive: true })
    } else {
      try {
        await rename(sourceFull, dest)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
        await cp(sourceFull, dest, { recursive: true })
        await rm(sourceFull, { recursive: true, force: true })
      }
    }
    return { path: dest }
  }

  ipcMain.handle('sigma:fs:copy', (_event, payload: unknown) => (
    transferEntry(readPathPayload(payload, 'source'), readPathPayload(payload, 'targetDir'), 'copy')
  ))

  ipcMain.handle('sigma:fs:move', (_event, payload: unknown) => (
    transferEntry(readPathPayload(payload, 'source'), readPathPayload(payload, 'targetDir'), 'move')
  ))

  ipcMain.handle('sigma:shell:show-item', (_event, payload: unknown) => {
    const { full } = resolveEntry(readPathPayload(payload))
    shell.showItemInFolder(full)
  })

  // 用系统默认程序打开文件（文件树的「打开」）。
  ipcMain.handle('sigma:shell:open-path', async (_event, payload: unknown) => {
    const { full } = resolveEntry(readPathPayload(payload))
    const error = await shell.openPath(full)
    if (error) throw new Error(error)
    return { path: full }
  })

  ipcMain.handle('sigma:dialog:select-files', async () => {
    const options: OpenDialogOptions = { title: '添加附件', properties: ['openFile', 'multiSelections'] }
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, options)
      : await dialog.showOpenDialog(options)
    return result.canceled ? [] : result.filePaths.map((path) => resolve(path))
  })

  ipcMain.handle('sigma:clipboard:write', (_event, payload: unknown) => {
    const text = (payload as { text?: unknown } | undefined)?.text
    if (typeof text !== 'string') throw new Error('缺少文本')
    clipboard.writeText(text)
  })

  // PPTX → base64 图片数组：先 node-pptx-png-v2，失败回落 LibreOffice
  ipcMain.handle('sigma:fs:convert-pptx', async (_event, payload: unknown) => {
    const path = (payload as { path?: unknown } | undefined)?.path
    if (typeof path !== 'string' || !path) throw new Error('缺少文件路径')
    const { root, relative: rel } = resolveFsTarget(path)
    const full = resolveWithin(root, rel)
    return convertPptxToImages(full)
  })

  /**
   * settingsSchema 声明的非敏感配置项：允许配置面板读回显示。
   * API Key 只出现在 env/凭据区，不在 settingsSchema 里，因此不会被读取。
   */
  const configurableCredentialNames = (): Set<string> => {
    const names = new Set<string>()
    const info = kernel?.describePlugins().find((plugin) => plugin.id === 'mcp-client')
    if (!info) return names
    const pending = userProfile.get('mcp-client')
    const base = (info.config ?? {}) as Record<string, unknown>
    const pendingConfig = pending?.config && typeof pending.config === 'object'
      ? pending.config as Record<string, unknown>
      : undefined
    const config = pendingConfig ? { ...base, ...pendingConfig } : base
    const servers = Array.isArray(config.servers) ? config.servers : []
    for (const server of servers) {
      if (server === null || typeof server !== 'object' || Array.isArray(server)) continue
      const schema = (server as { settingsSchema?: unknown }).settingsSchema
      if (!Array.isArray(schema)) continue
      for (const field of schema) {
        if (field === null || typeof field !== 'object') continue
        const credential = (field as { credential?: unknown }).credential
        if (typeof credential === 'string' && credential) names.add(credential)
      }
    }
    return names
  }

  ipcMain.handle('sigma:credentials:has', (_event, payload) => {
    const ref = (payload as { ref?: unknown } | undefined)?.ref
    if (typeof ref !== 'string' || ref === '') throw new Error('缺少凭据引用')
    return kernel?.credentials.get({ key: ref, env: ref }) !== undefined
  })

  ipcMain.handle('sigma:credentials:get', (_event, payload) => {
    const ref = (payload as { ref?: unknown } | undefined)?.ref
    if (typeof ref !== 'string' || ref === '') throw new Error('缺少凭据引用')
    if (!kernel) return undefined
    if (!configurableCredentialNames().has(ref)) {
      throw new Error(`凭据 ${ref} 不是配置面板可回填的项`)
    }
    return kernel.credentials.get({ key: ref, env: ref })
  })

  ipcMain.handle('sigma:credentials:set', async (_event, payload) => {
    const data = payload as { ref?: unknown; value?: unknown } | undefined
    const ref = typeof data?.ref === 'string' ? data.ref : ''
    const value = typeof data?.value === 'string' ? data.value : ''
    if (ref === '' || value === '') throw new Error('缺少凭据引用或内容')
    if (!kernel) throw new Error('内核尚未就绪')
    await kernel.credentials.set(ref, value)
    return {}
  })

  ipcMain.handle('sigma:credentials:delete', async (_event, payload) => {
    const ref = (payload as { ref?: unknown } | undefined)?.ref
    if (typeof ref !== 'string' || ref === '') throw new Error('缺少凭据引用')
    if (!kernel) throw new Error('内核尚未就绪')
    await kernel.credentials.delete(ref)
    return {}
  })

  ipcMain.handle('sigma:llm:selection', async () => llmSelectionService()?.get() ?? uiState.get().llmSelection)

  ipcMain.handle('sigma:llm:set-selection', async (_event, payload: unknown) => {
    if (payload === null) {
      const service = llmSelectionService()
      if (service) await service.set(null)
      else {
        await uiState.setLlmSelection(null)
        mainWindow?.webContents.send('sigma:llm:selection-changed', null)
      }
      return {}
    }
    const data = payload as { provider?: unknown; model?: unknown; reasoning?: unknown } | undefined
    const provider = typeof data?.provider === 'string' ? data.provider : ''
    const model = typeof data?.model === 'string' ? data.model : ''
    if (provider === '' || model === '') throw new Error('缺少 provider 或 model')
    const reasoning = typeof data?.reasoning === 'string' && data.reasoning !== ''
      ? data.reasoning
      : undefined
    const selection = {
      provider,
      model,
      ...(reasoning === undefined ? {} : { reasoning }),
    }
    const service = llmSelectionService()
    if (service) {
      await service.set(selection)
    } else {
      await uiState.setLlmSelection(selection)
      mainWindow?.webContents.send('sigma:llm:selection-changed', selection)
    }
    return {}
  })

  // 每个模型自己的思考档位记忆：切换模型再切回来时恢复上次选择。
  ipcMain.handle('sigma:llm:reasoning-efforts', async () => (
    llmSelectionService()?.reasoningEfforts() ?? uiState.reasoningEfforts()
  ))

  ipcMain.handle('sigma:llm:reasoning-effort:set', async (_event, payload: unknown) => {
    const data = payload as { provider?: unknown; model?: unknown; effort?: unknown } | undefined
    const provider = typeof data?.provider === 'string' ? data.provider : ''
    const model = typeof data?.model === 'string' ? data.model : ''
    if (provider === '' || model === '') throw new Error('缺少 provider 或 model')
    const effort = typeof data?.effort === 'string' ? data.effort : ''
    const service = llmSelectionService()
    if (service) await service.setReasoningEffort(provider, model, effort)
    else await uiState.setReasoningEffort(provider, model, effort)
    return {}
  })

  ipcMain.handle('sigma:llm:presets', () => (
    kernel?.llm.providerPresets().map((preset) => ({
      pluginId: preset.pluginId,
      protocol: preset.protocol,
      id: preset.id,
      name: preset.name,
      ...(preset.description ? { description: preset.description } : {}),
      route: preset.route,
    })) ?? []
  ))

  ipcMain.handle('sigma:llm:list-models', () => (
    kernel?.llm.listModels().map((model) => ({
      provider: model.provider,
      ...(model.providerName ? { providerName: model.providerName } : {}),
      id: model.id,
      ...(model.name ? { name: model.name } : {}),
      ...(model.contextWindow === undefined ? {} : { contextWindow: model.contextWindow }),
      ...(model.maxOutputTokens === undefined ? {} : { maxOutputTokens: model.maxOutputTokens }),
      ...(model.displayMultiplier === undefined ? {} : { displayMultiplier: model.displayMultiplier }),
      ...(model.reasoningEfforts ? { reasoningEfforts: [...model.reasoningEfforts] } : {}),
      ...(model.defaultReasoning ? { defaultReasoning: model.defaultReasoning } : {}),
    })) ?? []
  ))

  ipcMain.handle('sigma:agent:run', async (_event, payload: unknown) => {
    if (!kernel) throw new Error('内核尚未就绪')
    const data = payload as {
      runId?: unknown
      prompt?: unknown
      provider?: unknown
      model?: unknown
      reasoning?: unknown
      sessionId?: unknown
      images?: unknown
      system?: unknown
      includeTools?: unknown
    } | undefined
    const runId = typeof data?.runId === 'string' ? data.runId : ''
    const prompt = typeof data?.prompt === 'string' ? data.prompt : ''
    if (!runId || !prompt.trim()) throw new Error('缺少 runId 或 prompt')

    const provider = typeof data?.provider === 'string' ? data.provider : ''
    const model = typeof data?.model === 'string' ? data.model : ''
    const reasoning = typeof data?.reasoning === 'string' ? data.reasoning : ''
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : ''
    const system = typeof data?.system === 'string' ? data.system : ''
    const includeTools = Array.isArray(data?.includeTools)
      ? data.includeTools.filter((item): item is string => typeof item === 'string')
      : undefined
    const images = normalizeRunImages(data?.images)

    // 普通会话统一跟随全局模型选择；只有显式配置的管家 / 智能体预设 / App 才使用自己的路由。
    const canonical = llmSelectionService()?.get() ?? uiState.get().llmSelection
    const activeProvider = canonical?.provider ?? provider
    const activeModel = canonical?.model ?? model
    const activeReasoning = canonical ? (canonical.reasoning ?? '') : reasoning

    const agent = kernel.ctx.get<Agent>('agent')
    if (!agent) throw new Error('agent 服务未就绪')

    const controller = new AbortController()
    const entry: { controller: AbortController; sessionId?: string } = { controller }
    if (sessionId) entry.sessionId = sessionId
    runs.set(runId, entry)
    runFileEvents.set(runId, new Map())
    if (smoke) {
      console.log('[agent] start', JSON.stringify({ provider, model, reasoning, sessionId, prompt: prompt.slice(0, 20) }))
    }
    try {
      const result = await agent.run({
        prompt,
        // 续写会话时不覆盖 cwd：沿用原会话记录里的工作目录。
        ...(sessionId ? { sessionId } : { cwd: workspaceRoot }),
        signal: controller.signal,
        ...(activeProvider ? { provider: activeProvider } : {}),
        ...(activeModel ? { model: activeModel } : {}),
        ...(activeReasoning ? { reasoning: activeReasoning } : {}),
        ...(system ? { system } : {}),
        ...(includeTools !== undefined ? { includeTools } : {}),
        ...(images.length > 0 ? { images } : {}),
        onEvent: (event) => {
          // 新会话的 id 由第一条事件带回来：登记它对当前工作区的归属判断有用。
          if (!entry.sessionId && event.sessionId) entry.sessionId = event.sessionId
          // 正在看的会话：这一轮结束即视为已读，未读气泡保持 0。
          if (event.type === 'turn/end' && event.sessionId && event.sessionId === uiState.lastSessionId()) {
            void uiState.markSessionRead(event.sessionId, event.ts)
          }
          // 信封必须带 sessionId：渲染层靠它给新会话回填 id。缺了它，中途停止后
          // sessionId 会一直是 null，下一条消息就另起新会话（上下文丢失）。
          mainWindow?.webContents.send('sigma:agent:event', { runId, sessionId: event.sessionId, event })
          // 后台会话结束时列表要刷新状态；remote-access 未安装时没有 state 事件可依赖。
          if (event.type === 'turn/end' && event.sessionId) {
            mainWindow?.webContents.send('sigma:session:updated', { id: event.sessionId })
          }
        },
        onDelta: (delta) => {
          mainWindow?.webContents.send('sigma:agent:delta', {
            runId,
            ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
            delta,
          })
        },
        onStream: (type, data) => {
          mainWindow?.webContents.send('sigma:agent:stream', {
            runId,
            ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
            type,
            data,
          })
        },
      })
      // 本轮由脚本/命令写出的文件，工具自己报不出来，用工作区监听补齐。
      const fileChanges = await collectRunFileChanges(runId)
      if (smoke) {
        console.log('[agent] done', result.stopReason, result.messages.length,
          result.failure ? `failure=${result.failure.code}` : '', `files=${fileChanges.length}`)
      }
      return { ...result, fileChanges }
    } finally {
      runs.delete(runId)
      runFileEvents.delete(runId)
    }
  })

  ipcMain.handle('sigma:agent:cancel', async (_event, payload: unknown) => {
    const runId = (payload as { runId?: unknown } | undefined)?.runId
    if (typeof runId !== 'string') return
    // 本地运行必须无条件中止：remote-access 用自己的 runId 登记运行，
    // 桌面这里的 runId 在插件侧通常匹配不到（返回 cancelled: false），
    // 不能据此跳过本地 abort，否则任务会继续跑并一直占着会话锁。
    runs.get(runId)?.controller.abort()
    // 远程发起的运行没有本地 controller，交给插件按它登记的 runId 取消。
    await invokeRemoteAgent('agent.cancel', { runId })
  })

  ipcMain.handle('sigma:agent:active', () => activeAgentRuns())

  // 会话历史跟着工作目录走：只列 cwd 属于当前目标文件夹的会话。
  ipcMain.handle('sigma:sessions:list', async () => {
    if (!kernel) return []
    const ids = await kernel.sessions.list()
    const activeRuns = await activeAgentRuns()
    // 没有单独阅读记录的会话以「未读起点」为准：升级前的历史不算未读，
    // 但自动化新建的会话在起点之后完成，仍会正常计数。
    const unreadSince = await uiState.ensureUnreadSince()
    const summaries = []
    for (const id of ids.slice(0, SESSION_SCAN_LIMIT)) {
      const events = await kernel.sessions.read(id)
      if (events.length === 0) continue
      const meta = events.find((item) => item.type === 'session/meta')?.data as
        | { cwd?: unknown; model?: unknown; provider?: unknown; parentSessionId?: unknown }
        | undefined
      if (typeof meta?.cwd !== 'string' || !samePath(meta.cwd, workspaceRoot)) continue
      // 子代理会话挂在父会话下，不进历史会话列表。
      if (typeof meta?.parentSessionId === 'string' && meta.parentSessionId !== '') continue
      const messages = replayMessages(events)
      if (messages.length === 0) continue
      const title = sessionTitleFromEvents(events)
      const readAt = uiState.sessionReadAt(id) ?? unreadSince
      summaries.push({
        id,
        cwd: meta.cwd,
        ...(typeof meta?.model === 'string' ? { model: meta.model } : {}),
        ...(typeof meta?.provider === 'string' ? { provider: meta.provider } : {}),
        ...(events[events.length - 1]?.ts ? { updatedAt: events[events.length - 1]?.ts } : {}),
        turnCount: countConversationTurns(messages),
        status: activeRuns.some((run) => run.sessionId === id) ? 'running' : sessionTurnStatus(events),
        // 未读数 = 上次看过之后又完成的回合数；正在看的会话会在每条 turn/end 标记已读。
        unreadCount: countUnreadReplies(events, readAt),
        ...(title ? { title } : {}),
      })
    }
    // 运行中的会话置顶，其余按更新时间；这样并行的任务不会被挤出列表。
    return summaries
      .sort((left, right) => (
        Number(right.status === 'running') - Number(left.status === 'running')
        || (right.updatedAt ?? '').localeCompare(left.updatedAt ?? '')
      ))
      .slice(0, SESSION_LIST_LIMIT)
  })

  // 搜索直接读日志，不走打开会话的 IPC，避免恢复待回答问题等副作用。
  ipcMain.handle('sigma:sessions:search', async (_event, payload: unknown) => {
    const data = payload as { query?: unknown; scope?: unknown } | undefined
    const query = typeof data?.query === 'string' ? data.query.trim() : ''
    const scope = data?.scope === 'global' ? 'global' : 'workspace'
    if (!kernel || !query) return { results: [], total: 0, truncated: false }
    const needle = normalizeSessionSearchText(query)
    const ids = await kernel.sessions.list()
    const hits = []
    for (const id of ids) {
      const events = await kernel.sessions.read(id)
      const meta = events.find((item) => item.type === 'session/meta')?.data as
        | { cwd?: unknown; parentSessionId?: unknown } | undefined
      if (typeof meta?.cwd !== 'string') continue
      if (typeof meta.parentSessionId === 'string' && meta.parentSessionId !== '') continue
      if (scope === 'workspace' && !samePath(meta.cwd, workspaceRoot)) continue
      const messages = replayMessages(events)
      let ordinal = 0
      // 搜索结果里的标题与会话列表同一口径：取第一条人类输入，不能取压缩摘要。
      const title = sessionTitleFromEvents(events)
      const sessionHits = []
      for (const [messageIndex, message] of messages.entries()) {
        const parts = messageSearchParts(message)
        if (parts.length === 0) continue
        ordinal += 1
        for (const part of parts) {
          const matchIndex = normalizeSessionSearchText(part.text).indexOf(needle)
          if (matchIndex < 0) continue
          sessionHits.push({
            id,
            cwd: meta.cwd,
            title: title || id.slice(0, 8),
            ...(events[events.length - 1]?.ts ? { updatedAt: events[events.length - 1]?.ts } : {}),
            ordinal,
            role: message.role,
            messageIndex,
            textBlockIndex: part.blockIndex,
            snippet: searchSnippet(part.text, matchIndex, needle.length),
          })
        }
      }
      for (const hit of sessionHits) {
        hits.push(hit)
      }
    }
    hits.sort((left, right) => (right.updatedAt ?? '').localeCompare(left.updatedAt ?? '') || left.ordinal - right.ordinal)
    return {
      results: hits.slice(0, SESSION_SEARCH_RESULT_LIMIT),
      total: hits.length,
      truncated: hits.length > SESSION_SEARCH_RESULT_LIMIT,
    }
  })

  ipcMain.handle('sigma:sessions:read', async (_event, payload: unknown) => {
    const id = (payload as { id?: unknown } | undefined)?.id
    if (!kernel) throw new Error('内核尚未就绪')
    if (typeof id !== 'string' || !id) throw new Error('缺少会话 id')
    const events = await kernel.sessions.read(id)
    // 打开即视为已读：未读气泡在下一次列表刷新时消失。
    await uiState.markSessionRead(id)
    // 打开会话时恢复超时后仍未回答的问题：界面收到 question/request 就能重开表单。
    for (const request of pendingQuestionsFromEvents(events)) {
      kernel.questions.restore(request)
    }
    // 工具结果的 details（写文件的 +N/-N 等）只在事件里有：按 callId 挂回消息，历史回放也能显示。
    const toolDetails = new Map<string, unknown>()
    for (const event of events) {
      if (event.type !== 'tool/result') continue
      const data = event.data as { callId?: unknown; data?: unknown } | undefined
      if (typeof data?.callId === 'string' && data.data !== undefined) {
        toolDetails.set(data.callId, data.data)
      }
    }
    const meta = events.find((item) => item.type === 'session/meta')?.data as { cwd?: unknown } | undefined
    const messages = replaySessionMessages(events).map((message) => {
      if (message.role !== 'tool') return message
      const details = toolDetails.get(message.toolCallId)
      return details === undefined ? message : { ...message, data: details }
    })
    // replaySessionMessages 只给界面副本附加 timestamp；原会话事件与模型消息保持不变。
    const failure = lastTurnError(events)
    return {
      id,
      ...(typeof meta?.cwd === 'string' ? { cwd: meta.cwd, isCurrentWorkspace: samePath(meta.cwd, workspaceRoot) } : {}),
      messages,
      ...(failure ? { lastError: failure } : {}),
    }
  })

  // 会话里的图片只存媒体引用（日志里是 ref），界面回放时按 ref 取回字节。
  ipcMain.handle('sigma:sessions:media', async (_event, payload: unknown) => {
    const data = payload as { sessionId?: unknown; ref?: unknown } | undefined
    const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : ''
    const ref = typeof data?.ref === 'string' ? data.ref : ''
    if (!kernel || !sessionId || !ref) return undefined
    try {
      const handle = await kernel.sessions.open(sessionId)
      const bytes = await handle.loadMedia(ref)
      if (!bytes) return undefined
      return { mediaType: mediaTypeFromRef(ref), base64: Buffer.from(bytes).toString('base64') }
    } catch {
      // 会话已删除、ref 越界都按「取不到」处理：界面降级成文件名，不报错。
      return undefined
    }
  })

  ipcMain.handle('sigma:sessions:delete', async (_event, payload: unknown) => {
    const id = (payload as { id?: unknown } | undefined)?.id
    if (!kernel) throw new Error('内核尚未就绪')
    if (typeof id !== 'string' || !id) throw new Error('缺少会话 id')
    // 运行中的会话不能删：日志被删而 run 还在写会重建半截文件。
    const active = await activeAgentRuns()
    if (active.some((run) => run.sessionId === id)) throw new Error('会话正在运行，不能删除')
    // 有 remote-access 时交给插件删除：它会把删除广播给手机，两端列表同步。
    const handled = await invokeRemoteAgent('sessions.delete', { sessionId: id })
    if (handled === undefined) await kernel.sessions.remove(id)
    return { id }
  })

  ipcMain.handle('sigma:sessions:last:get', () => uiState.lastSessionId())

  ipcMain.handle('sigma:sessions:last:set', async (_event, payload: unknown) => {
    const id = (payload as { id?: unknown } | undefined)?.id
    if (id !== null && id !== undefined && typeof id !== 'string') throw new Error('参数不合法')
    await uiState.setLastSessionId(typeof id === 'string' && id !== '' ? id : null)
    return {}
  })

  ipcMain.handle('sigma:tools:list', () => (
    kernel?.tools.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
    })) ?? []
  ))

  ipcMain.handle('sigma:tools:invoke', async (_event, payload: unknown) => {
    if (!kernel) throw new Error('内核尚未就绪')
    const data = payload as { name?: unknown; args?: unknown } | undefined
    const name = typeof data?.name === 'string' ? data.name : ''
    if (!name) throw new Error('缺少工具名')

    const tool = kernel.tools.get(name)
    if (!tool) throw new Error(`未知工具: ${name}`)

    const args = data?.args && typeof data.args === 'object'
      ? data.args as Record<string, unknown>
      : {}
    const session = await kernel.sessions.create({ cwd: workspaceRoot, model: 'desktop' })
    const execute = (tool as unknown as ToolDefinition<Record<string, unknown>>).execute

    try {
      return await execute(args, {
        sessionId: session.id,
        cwd: workspaceRoot,
        signal: new AbortController().signal,
        logger: kernel.ctx.logger.child(`tool:${name}`),
        progress: (message, progressData) => {
          mainWindow?.webContents.send('sigma:tool:progress', { name, message, data: progressData })
        },
        emit: (type, eventData) => session.append(type, eventData),
      })
    } catch (error) {
      throw new Error(`工具执行失败: ${errorMessage(error)}`)
    }
  })

  ipcMain.on('sigma:ui-ready', async (_event, summary: UiReadySummary) => {
    if (!smoke) {
      console.log('UI ready', summary)
      return
    }
    // 每步单独打点：超时日志能直接看出卡在哪一段。
    const step = async (name: string, script: string): Promise<string> => {
      console.log(`[smoke] -> ${name}`)
      const started = Date.now()
      const result = await evaluate(script)
      console.log(`[smoke] ${name} (${Date.now() - started}ms): ${result.slice(0, 120)}`)
      return result
    }
    console.log('[smoke] 开始执行自检流程')
    const tools = kernel?.tools.size ?? 0
    const brand = await step('brand', BRAND_SCRIPT)
    const chat = await step('chat', CHAT_SCRIPT)
    const chatTurns = await step('chat-turns', CHAT_TURNS_SCRIPT)
    // 任务清单与聊天摘要依赖当前会话，必须在布局/插件切换之前验证。
    const todo = await step('todo', TODO_SCRIPT)
    const preview = await step('preview', PREVIEW_SCRIPT)
    await writeFile(
      join(workspaceRoot, 'package.json'),
      JSON.stringify({ name: 'sigma-plus-smoke-reloaded', version: '0.0.0' }, null, 2),
      'utf8',
    )
    const fileReload = await step('file-reload', FILE_RELOAD_SCRIPT)
    const workspace = await step('workspace', WORKSPACE_SCRIPT)
    const watchMarker = join(workspaceRoot, 'smoke-watch.txt')
    await writeFile(watchMarker, 'watch', 'utf8')
    const fsWatch = await step('fs-watch', FS_WATCH_SCRIPT)
    await rm(watchMarker, { force: true })
    const resize = await step('resize', RESIZE_SCRIPT)
    const windowControls = await step('window', WINDOW_SCRIPT)
    const defaultShot = await capture('smoke-default.png')
    const toolsPage = await step('tools', TOOLS_SCRIPT)
    const mcpPage = await step('mcp', MCP_SCRIPT)
    const projectMemory = await step('project-memory', PROJECT_MEMORY_SCRIPT)
    const toggle = await step('toggle', TOGGLE_SCRIPT)
    const detail = await step('detail', DETAIL_SCRIPT)
    const settingsShot = await capture('smoke-settings.png')
    const models = await step('models', MODELS_SCRIPT)
    const modelsShot = await capture('smoke-models.png')
    // 截图时故意留着「添加服务」弹窗，后续步骤前把它关掉，避免挡住真实鼠标点击。
    await evaluate(`(() => {
      document.querySelector('.settings-modal .settings-close')?.click();
      return 'OK';
    })()`)
    const watch = await step('watch', WATCH_SCRIPT)
    const layout = await step('layout', LAYOUT_SCRIPT)
    const uiConfig = await step('ui-config', UI_CONFIG_SCRIPT)
    const font = await step('font', FONT_SCRIPT)
    const terminal = await step('terminal', TERMINAL_SCRIPT)
    const approval = await step('approval', APPROVAL_SCRIPT)
    const askUser = await step('ask-user', ASK_USER_SCRIPT)
    const pluginPanel = await step('plugin-panel', PLUGIN_PANEL_SCRIPT)
    const market = await step('market', MARKET_SCRIPT)
    const compactAdapt = await step('compact-adapt', COMPACT_ADAPT_SCRIPT)
    const sessionSearch = await step('session-search', SESSION_SEARCH_SCRIPT)
    const schedule = await step('schedule', SCHEDULE_SCRIPT)
    const settingsToggle = await checkSettingsToggle()
    await delay(300)
    const compactShot = await capture('smoke-compact.png')

    const ok = (summary?.errors ?? 0) === 0
      && tools > 0
      && (summary?.panels ?? 0) >= 3
      && toolsPage.startsWith('TOOLS_OK')
      && mcpPage.startsWith('MCP_OK')
      && projectMemory.startsWith('PM_OK')
      && brand.startsWith('BRAND_OK')
      && chat.startsWith('CHAT_OK')
      && chatTurns.startsWith('TURNS_OK')
      && preview.startsWith('PREVIEW_OK')
      && fileReload.startsWith('FILE_RELOAD_OK')
      && workspace.startsWith('WORKSPACE_OK')
      && fsWatch.startsWith('FS_WATCH_OK')
      && resize.startsWith('RESIZE_OK')
      && windowControls.startsWith('WINDOW_OK')
      && toggle.startsWith('TOGGLE_OK')
      && detail.startsWith('DETAIL_OK')
      && models.startsWith('MODELS_OK')
      && watch.startsWith('WATCH_OK')
      && layout.startsWith('LAYOUT_OK')
      && uiConfig.startsWith('UI_CONFIG_OK')
      && font.startsWith('FONT_OK')
      && terminal.startsWith('TERM_OK')
      && approval.startsWith('APPROVAL_OK')
      && askUser.startsWith('ASK_OK')
      && pluginPanel.startsWith('PANEL_OK')
      && market.startsWith('MARKET_OK')
      && todo.startsWith('TODO_OK')
      && compactAdapt.startsWith('ADAPT_OK')
      && sessionSearch.startsWith('SEARCH_OK')
      && schedule.startsWith('SCHEDULE_OK')
      && settingsToggle === 'SETTINGS_TOGGLE_OK'

    console.log(`${ok ? 'SMOKE_OK' : 'SMOKE_FAIL'} ${JSON.stringify({
      summary,
      tools,
      toolsPage,
      mcpPage,
      projectMemory,
      brand,
      chat: chat.slice(0, 160),
      chatTurns,
      preview,
      fileReload,
      workspace,
      fsWatch,
      resize,
      windowControls,
      toggle,
      detail,
      models,
      watch,
      layout,
      uiConfig,
      font,
      terminal,
      approval,
      askUser,
      pluginPanel,
      market,
      todo,
      compactAdapt,
      sessionSearch,
      schedule,
      settingsToggle,
      defaultShot,
      settingsShot,
      modelsShot,
      compactShot,
    })}`)
    app.exit(ok ? 0 : 1)
  })
}

async function capture(name: string): Promise<string> {
  if (!mainWindow) return ''
  try {
    // 窗口刚做完最大化/切换时抓图可能失败，等一拍再试一次。
    let image: NativeImage | undefined
    for (let attempt = 0; attempt < 2 && !image; attempt += 1) {
      if (attempt > 0) await delay(200)
      try {
        image = await mainWindow.webContents.capturePage()
      } catch {
        image = undefined
      }
    }
    if (!image) return 'CAPTURE_ERROR'
    await mkdir(homeDir, { recursive: true })
    const file = join(homeDir, name)
    await writeFile(file, image.toPNG())
    return file
  } catch (error) {
    return `CAPTURE_ERROR ${errorMessage(error)}`
  }
}

/** 校验界面回传的问答数据，只接受契约里的字段。 */
function sanitizeQuestionReply(value: unknown): UserQuestionReply | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  if (record.cancelled === true) return { cancelled: true }
  if (!Array.isArray(record.answers)) return undefined

  const answers: UserQuestionAnswerItem[] = []
  for (const item of record.answers) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined
    const answer = item as Record<string, unknown>
    const id = typeof answer.id === 'string' ? answer.id : ''
    if (!id || !Array.isArray(answer.selected)) return undefined
    if (!answer.selected.every((label): label is string => typeof label === 'string')) return undefined
    if (answer.custom !== undefined && typeof answer.custom !== 'string') return undefined
    answers.push({
      id,
      selected: [...answer.selected],
      ...(answer.custom === undefined ? {} : { custom: answer.custom as string }),
    })
  }
  return { answers }
}

/** 布局状态的取值只接受基元；其它类型直接丢弃。 */
function sanitizeLayoutValues(input: Record<string, unknown>): Record<string, LayoutValue> {
  const output: Record<string, LayoutValue> = {}
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'number' && Number.isFinite(value)) output[key] = value
    else if (typeof value === 'boolean') output[key] = value
    else if (typeof value === 'string' && value.length <= 200) output[key] = value
  }
  return output
}

function listHostPlugins(): Array<Record<string, unknown>> {
  const uiPlugins = plugins.map((plugin) => ({
    id: plugin.id,
    ...(plugin.name ? { name: plugin.name } : {}),
    ...(plugin.version ? { version: plugin.version } : {}),
    kind: plugin.kind ?? 'ui',
    runtime: 'browser',
    ...(plugin.description ? { description: plugin.description } : {}),
    source: 'ui',
    enabled: uiState.isEnabled(plugin.id),
    locked: plugin.locked === true,
    config: effectiveUiConfig(plugin),
    ...(plugin.configSchema ? { configSchema: plugin.configSchema } : {}),
  }))

  const selfProtected = selfWorkspaceProtected()
  const kernelPlugins = (kernel?.describePlugins() ?? [])
    .filter((info) => !(selfProtected && info.selfWorkspaceLock === true))
    .map((info) => {
      const pending = userProfile.get(info.id)
      const enabled = typeof pending?.enabled === 'boolean' ? pending.enabled : info.enabled
      const pendingConfig = pending?.config
      return {
        ...info,
        enabled,
        ...(pendingConfig && typeof pendingConfig === 'object'
          ? { config: { ...info.config, ...(pendingConfig as Record<string, unknown>) } }
          : {}),
        source: 'kernel',
      }
    })

  return [...uiPlugins, ...kernelPlugins]
}

async function evaluate(script: string): Promise<string> {
  if (!mainWindow) return 'NO_WINDOW'
  try {
    return String(await mainWindow.webContents.executeJavaScript(script))
  } catch (error) {
    return `SCRIPT_ERROR ${errorMessage(error)}`
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

let kernelReloading: Promise<boolean> | undefined
let kernelReloadRequested = false

async function performKernelReload(): Promise<boolean> {
  for (const run of runs.values()) run.controller.abort()
  runs.clear()
  remoteAgentOff?.dispose()
  remoteAgentOff = undefined
  terminalOff?.dispose()
  terminalOff = undefined
  try {
    await kernel?.dispose()
    kernel = undefined
    await startKernel()
    // 内核重建后工具/服务/声明式界面都变了，通知渲染进程刷新自己的视图。
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('sigma:kernel:changed')
    }
    return true
  } catch (error) {
    console.error('内核重新加载失败:', error)
    return false
  }
}

/**
 * 配置变更后重建内核：provider / 工具 / loop 全是插件，重建一次就生效，
 * 不需要用户重启整个应用。重建失败时保留错误日志，界面会退回"重启后生效"。
 *
 * 同一时间只允许一次重建；重建期间再次请求会排到当前重建之后合并执行，
 * 否则两个 startKernel 会并发写全局 kernel，导致服务重复注册与服务缺失。
 */
async function reloadKernel(): Promise<boolean> {
  if (kernelReloading) {
    kernelReloadRequested = true
    return kernelReloading
  }
  kernelReloading = (async () => {
    let result = true
    do {
      kernelReloadRequested = false
      result = await performKernelReload()
    } while (kernelReloadRequested && result)
    return result
  })()
  try {
    return await kernelReloading
  } finally {
    kernelReloading = undefined
  }
}

/** 单条消息最多带几张图、单张 base64 上限，避免渲染进程一次塞爆内存。 */
const MAX_RUN_IMAGES = 8
const MAX_IMAGE_BASE64 = 8 * 1024 * 1024
const IMAGE_MEDIA_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])

/** 界面传来的图片参数只接受白名单类型，其余一律丢弃。 */
function normalizeRunImages(raw: unknown): LlmImagePart[] {
  if (!Array.isArray(raw)) return []
  const images: LlmImagePart[] = []
  for (const item of raw.slice(0, MAX_RUN_IMAGES)) {
    if (item === null || typeof item !== 'object') continue
    const record = item as { mediaType?: unknown; data?: unknown; name?: unknown }
    const mediaType = typeof record.mediaType === 'string' ? record.mediaType : ''
    const data = typeof record.data === 'string' ? record.data : ''
    if (!IMAGE_MEDIA_TYPES.has(mediaType) || data === '' || data.length > MAX_IMAGE_BASE64) continue
    images.push({
      mediaType,
      data,
      ...(typeof record.name === 'string' && record.name ? { name: record.name } : {}),
    })
  }
  return images
}

/**
 * 用真实鼠标事件点击元素：先取坐标再 sendInputEvent。
 * element.click() 直接调用监听器、不经过命中测试，掩盖不了「点击落在拖拽区上」这类问题。
 */
async function clickElement(selector: string): Promise<boolean> {
  const raw = await evaluate(elementPointScript(selector))
  if (!raw.startsWith('{')) return false
  const point = JSON.parse(raw) as { x: number; y: number }
  const contents = mainWindow?.webContents
  if (!contents) return false

  // sendInputEvent 要求窗口处于焦点，否则事件会被丢弃。
  mainWindow?.focus()
  contents.sendInputEvent({ type: 'mouseMove', x: point.x, y: point.y })
  contents.sendInputEvent({ type: 'mouseDown', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  contents.sendInputEvent({ type: 'mouseUp', x: point.x, y: point.y, button: 'left', clickCount: 1 })
  return true
}

async function waitForVisible(selector: string, visible: boolean): Promise<boolean> {
  const expression = `Boolean(document.querySelector(${JSON.stringify(selector)}))`
  for (let attempt = 0; attempt < 30; attempt += 1) {
    await delay(100)
    if ((await evaluate(expression)) === String(visible)) return true
  }
  return false
}

/** 设置抽屉：关闭、再呼出、再关闭，全部用真实鼠标事件。 */
async function checkSettingsToggle(): Promise<string> {
  // 上一步刚切过插件，等界面重新布局稳定后再取坐标。
  await delay(200)

  if (!await clickElement('.settings-close')) return 'SETTINGS_CLOSE_NO_TARGET'
  if (!await waitForVisible('.settings-overlay', false)) {
    // 真实输入偶尔会撞上渲染重建，重试一次再判定失败。
    if (!await clickElement('.settings-close')) return 'SETTINGS_CLOSE_NO_TARGET'
    if (!await waitForVisible('.settings-overlay', false)) return 'SETTINGS_CLOSE_FAILED'
  }

  if (!await clickElement('.settings-hamburger')) return 'SETTINGS_OPEN_NO_TARGET'
  if (!await waitForVisible('.settings-overlay', true)) return 'SETTINGS_REOPEN_FAILED'

  if (!await clickElement('.settings-close')) return 'SETTINGS_CLOSE_NO_TARGET'
  if (!await waitForVisible('.settings-overlay', false)) return 'SETTINGS_CLOSE_FAILED'
  return 'SETTINGS_TOGGLE_OK'
}

interface SharedActiveRun {
  runId: string
  sessionId?: string
  origin?: 'desktop' | 'remote'
  startedAt?: string
  streamingText?: string
  streamingReasoning?: string
}

/** 插件不存在时返回 undefined，让桌面保留未安装插件时的独立运行模式。 */
async function invokeRemoteAgent(operation: string, payload: unknown = {}): Promise<unknown> {
  if (!kernel) return undefined
  try {
    return await kernel.rpc.invoke('remote-access', operation, payload)
  } catch {
    return undefined
  }
}

async function activeAgentRuns(): Promise<SharedActiveRun[]> {
  const result = await invokeRemoteAgent('agent.active')
  if (!Array.isArray(result)) {
    // remote-access 未安装时退回本进程登记；带上会话 id，界面才能按会话绑定。
    return [...runs.entries()].map(([runId, entry]) => ({
      runId,
      origin: 'desktop' as const,
      ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
    }))
  }
  return result.filter((run): run is SharedActiveRun => (
    typeof run === 'object' && run !== null && typeof (run as SharedActiveRun).runId === 'string'
  ))
}

/**
 * 切换目标文件夹之前确认当前工作区没有在跑的会话。
 * 运行中的会话以它自己的 cwd 为准；刚发起、还没拿到 sessionId 的 run 保守算作当前工作区。
 */
async function assertWorkspaceSwitchable(): Promise<void> {
  if (!kernel) return
  const active = await activeAgentRuns()
  let running = 0
  for (const run of active) {
    if (!run.sessionId) {
      running += 1
      continue
    }
    const events = await kernel.sessions.read(run.sessionId).catch((): SessionEvent[] => [])
    const meta = events.find((item) => item.type === 'session/meta')?.data as { cwd?: unknown } | undefined
    if (typeof meta?.cwd === 'string' && samePath(meta.cwd, workspaceRoot)) running += 1
  }
  if (running > 0) {
    throw new Error(`当前工作区还有 ${running} 个会话正在运行，结束或停止后再切换`)
  }
}

/** 会话标题（首条用户消息）：审批与提问弹窗据此标注来源。 */
async function sessionTitleOf(sessionId: string | undefined): Promise<string | undefined> {
  if (!sessionId || !kernel) return undefined
  const events = await kernel.sessions.read(sessionId).catch((): SessionEvent[] => [])
  const title = sessionTitleFromEvents(events, 30)
  return title || undefined
}

/** 给审批 / 提问请求补会话标题；取不到标题就原样返回，界面回退到会话 id。 */
async function withSessionTitle<T extends { sessionId?: string }>(
  request: T,
): Promise<T & { sessionTitle?: string }> {
  const title = await sessionTitleOf(request.sessionId)
  return title ? { ...request, sessionTitle: title } : { ...request }
}

/** 复用插件的统一运行事件，向桌面渲染进程转发与本地 run 同形的 IPC。 */
async function bindRemoteAgentEvents(): Promise<void> {
  remoteAgentOff?.dispose()
  remoteAgentOff = undefined
  if (!kernel) return
  remoteAgentOff = kernel.events.on('remote-access/agent', (payload) => {
    const event = payload as {
      kind?: string
      runId?: string
      sessionId?: string
      event?: unknown
      delta?: unknown
      type?: unknown
      data?: unknown
    }
    if (typeof event.runId !== 'string') return
    if (event.kind === 'event') {
      const detail = event.event as { type?: unknown; sessionId?: unknown; ts?: unknown } | undefined
      // 手机发起、桌面正在看的会话：本轮结束时同步标记已读，未读气泡保持 0。
      if (detail?.type === 'turn/end') {
        const id = typeof event.sessionId === 'string' && event.sessionId
          ? event.sessionId
          : typeof detail.sessionId === 'string' ? detail.sessionId : ''
        if (id && id === uiState.lastSessionId() && typeof detail.ts === 'string') {
          void uiState.markSessionRead(id, detail.ts)
        }
      }
      mainWindow?.webContents.send('sigma:agent:event', { runId: event.runId, sessionId: event.sessionId, event: event.event })
    } else if (event.kind === 'delta') {
      mainWindow?.webContents.send('sigma:agent:delta', { runId: event.runId, sessionId: event.sessionId, delta: event.delta })
    } else if (event.kind === 'stream') {
      mainWindow?.webContents.send('sigma:agent:stream', { runId: event.runId, sessionId: event.sessionId, type: event.type, data: event.data })
    } else if (event.kind === 'state') {
      mainWindow?.webContents.send('sigma:agent:state', event)
      if (event.sessionId) mainWindow?.webContents.send('sigma:session:updated', { id: event.sessionId })
    }
  })
  await invokeRemoteAgent('agent.subscribe', { subscribe: true })
}

async function startKernel(): Promise<void> {
  const next = await Kernel.create({
    projectRoot,
    profilePath: join(projectRoot, 'profiles', 'base.json'),
    homeDir,
    // 市场安装的插件落在用户目录，与内置插件目录一起参与发现。
    discoverDirs: [join(homeDir, 'plugins')],
    // 市场安装 MCP 组件时，把配置写进用户 profile 的 mcp-client 覆盖项。
    configWriter: async (pluginId, config) => {
      await userProfile.setConfig(pluginId, config)
    },
  })
  await next.load()
  kernel = next
  provideWorkspaceBridge(next)
  provideUnreadBridge(next)
  bindLlmSelectionEvents()
  bindApprovalEvents()
  bindMarketEvents()
  bindQuestionEvents()
  bindScheduleEvents()
  bindTerminalEvents()
  bindNotifyEvents()
  await bindRemoteAgentEvents()
  syncWorkspace()
  console.log(`内核工具: ${next.tools.list().map((tool) => tool.name).join(', ') || '(无)'}`)
}

/**
 * 市场插件装/卸完成后重建内核：安装动作在 RPC 里发生，
 * 延后一拍再重建，避免把正在返回的调用一起 disposing 掉。
 */
function bindMarketEvents(): void {
  for (const off of marketOffs) off.dispose()
  marketOffs = []
  if (!kernel) return
  marketOffs.push(kernel.events.on('market/changed', (payload) => {
    const data = payload as { action?: unknown; id?: unknown } | undefined
    if (data?.action === 'uninstalled' && typeof data.id === 'string') {
      void userProfile.remove(data.id)
    }
    setTimeout(() => {
      void (async () => {
        await reloadKernel()
        // 内核重建完成后再同步 UI 插件，避免新按钮调用不到刚装好的能力。
        await refreshUiPlugins()
      })()
    }, 0)
  }))
}

/** 定时任务开始/完成投递后通知界面刷新对应会话。 */
function bindScheduleEvents(): void {
  for (const off of scheduleOffs) off.dispose()
  scheduleOffs = []
  if (!kernel) return
  const forward = (payload: unknown): void => {
    const data = payload as { sessionId?: unknown } | undefined
    if (typeof data?.sessionId === 'string') {
      mainWindow?.webContents.send('sigma:session:updated', { id: data.sessionId })
    }
  }
  scheduleOffs.push(kernel.events.on('schedule/delivering', forward))
  scheduleOffs.push(kernel.events.on('schedule/delivered', forward))
}

/** 终端会话状态变化后推给界面：聊天区据此增量更新，不再靠轮询。 */
function bindTerminalEvents(): void {
  terminalOff?.dispose()
  terminalOff = undefined
  if (!kernel) return
  terminalOff = kernel.events.on('terminal/changed', (payload) => {
    mainWindow?.webContents.send('sigma:terminal:changed', payload)
  })
}

/** 点击任务完成通知时，把「打开这条会话」转给渲染进程。 */
function bindNotifyEvents(): void {
  notifyOff?.dispose()
  notifyOff = undefined
  if (!kernel) return
  notifyOff = kernel.events.on('notify/open-session', (payload) => {
    const sessionId = (payload as { sessionId?: unknown } | undefined)?.sessionId
    if (typeof sessionId === 'string' && sessionId) {
      mainWindow?.webContents.send('sigma:session:open', sessionId)
    }
  })
}

/** 把工具提问转发给界面；内核重建后重新绑定。 */
function bindQuestionEvents(): void {
  for (const off of questionOffs) off.dispose()
  questionOffs = []
  if (!kernel) return
  questionOffs.push(kernel.questions.onRequest((request) => {
    void withSessionTitle(request).then((payload) => {
      mainWindow?.webContents.send('sigma:question:request', payload)
    })
  }))
  questionOffs.push(kernel.questions.onSettled((result) => {
    mainWindow?.webContents.send('sigma:question:settled', result)
    // 超时之后才收到的回答：把它写进会话并开一个新回合。
    if (result.late) void handleLateAnswer(result)
  }))
}

/**
 * 迟到的回答不能伪造已结束的工具结果，所以按 dsh 的语义
 * 作为新的用户消息进入会话，由下一次模型调用继续处理。
 */
async function handleLateAnswer(result: UserQuestionResult): Promise<void> {
  const current = kernel
  if (!current) return
  try {
    const session = await current.sessions.open(result.sessionId)
    await session.append('question/answer', {
      requestId: result.requestId,
      ...(result.callId ? { callId: result.callId } : {}),
      answers: result.answers,
    })
  } catch (error) {
    console.error('记录迟到回答失败:', error)
  }

  const agent = current.ctx.get<Agent>('agent')
  if (!agent) return
  try {
    await agent.run({ sessionId: result.sessionId, prompt: formatLateAnswer(result) })
  } catch (error) {
    console.error('迟到回答注入失败:', error)
    return
  }
  mainWindow?.webContents.send('sigma:session:updated', { id: result.sessionId })
}

function formatLateAnswer(result: UserQuestionResult): string {
  const lines = result.answers.map((answer) => {
    const question = result.questions.find((item) => item.id === answer.id)
    const labels = [...answer.selected, ...(answer.custom ? [answer.custom] : [])].join('、')
    return `- ${question?.question ?? answer.id}：${labels || '（跳过）'}`
  })
  return `[用户回答了之前挂起的问题]\n${lines.join('\n')}`
}

/** 把内核的审批请求转发给界面；内核重建后重新绑定。 */
function bindApprovalEvents(): void {
  for (const off of approvalOffs) off.dispose()
  approvalOffs = []
  if (!kernel) return
  approvalOffs.push(kernel.approval.onRequest((request) => {
    // 并行时同一个弹窗可能来自不同会话：补上会话标题，界面才能区分来源。
    void withSessionTitle(request).then((payload) => {
      mainWindow?.webContents.send('sigma:approval:request', payload)
    })
  }))
  approvalOffs.push(kernel.events.on('approval/settled', (payload) => {
    mainWindow?.webContents.send('sigma:approval:settled', payload)
  }))
}

async function pickDirectory(title: string): Promise<string | null> {
  const options: OpenDialogOptions = { title, properties: ['openDirectory'] }
  const result = mainWindow
    ? await dialog.showOpenDialog(mainWindow, options)
    : await dialog.showOpenDialog(options)
  const chosen = result.filePaths[0]
  return result.canceled || !chosen ? null : resolve(chosen)
}

/** 把主目录与附加目录同步给内核的 workspace 服务。 */
function syncWorkspace(): void {
  const service = kernel?.ctx.get<WorkspaceRuntime>('workspace')
  service?.setRoot(workspaceRoot)
  service?.setExtras(extraDirs)
}

function workspaceSnapshot(): { root: string; extras: string[] } {
  return { root: workspaceRoot, extras: [...extraDirs] }
}

/** 工作区变化：界面插件据此刷新，远程访问插件据此通知手机。 */
function notifyWorkspaceChanged(): void {
  const payload = workspaceSnapshot()
  mainWindow?.webContents.send('sigma:workspace:changed', payload)
  kernel?.events.emit('workspace/changed', payload)
}

/** 盘符/根列表：手机端选择目录时用来跳到别的磁盘（Windows）或回到根目录。 */
function listDriveRoots(): string[] {
  if (process.platform !== 'win32') return ['/', homedir()]
  const roots: string[] = []
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code)
    if (existsSync(`${letter}:\\`)) roots.push(`${letter}:\\`)
  }
  return roots
}

/** 远程访问插件通过它读写工作区：手机端选择的文件夹就是电脑端的文件夹。 */
function provideWorkspaceBridge(target: Kernel): void {  target.ctx.provide('workspace-bridge', {
    state: () => workspaceSnapshot(),
    async select(path: string) {
      await assertWorkspaceSwitchable()
      const dir = resolve(path)
      await assertDirectory(dir)
      workspaceRoot = dir
      await uiState.setWorkspacePath(dir)
      extraDirs = uiState.workspaceExtras(dir)
      syncWorkspace()
      restartFsWatcher()
      notifyWorkspaceChanged()
      return workspaceSnapshot()
    },
    async addExtra(path: string) {
      const dir = resolve(path)
      await assertDirectory(dir)
      if (isInsideRoot(workspaceRoot, dir) || isInsideRoot(dir, workspaceRoot)) {
        throw new Error('附加目录不能与目标文件夹重叠')
      }
      if (extraDirs.some((item) => samePath(item, dir))) throw new Error('该目录已在附加目录中')
      extraDirs = [...extraDirs, dir]
      await uiState.setWorkspaceExtras(workspaceRoot, extraDirs)
      syncWorkspace()
      restartFsWatcher()
      notifyWorkspaceChanged()
      return workspaceSnapshot()
    },
    async removeExtra(path: string) {
      extraDirs = extraDirs.filter((dir) => !samePath(dir, path))
      await uiState.setWorkspaceExtras(workspaceRoot, extraDirs)
      syncWorkspace()
      restartFsWatcher()
      notifyWorkspaceChanged()
      return workspaceSnapshot()
    },
    async listDir(path: string) {
      const { root, relative } = resolveFsTarget(path)
      const entries = await listDirectory(root, relative)
      // 附加目录的条目回传绝对路径，手机下次展开时才能解析回同一目录。
      if (path && isAbsolute(path)) {
        return entries.map((entry) => ({ ...entry, path: join(root, entry.path) }))
      }
      return entries
    },
    async browse(path: string) {
      const dir = path.trim() ? resolve(path) : workspaceRoot
      await assertDirectory(dir)
      const entries = await readdir(dir, { withFileTypes: true })
      const dirs = entries
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .map((entry) => ({ name: entry.name, path: join(dir, entry.name), type: 'directory' as const }))
        .sort((left, right) => left.name.localeCompare(right.name))
      const parent = dirname(dir)
      return {
        path: dir,
        parent: parent === dir ? null : parent,
        roots: listDriveRoots(),
        dirs,
      }
    },
  })
}

/**
 * 远程访问插件通过它读写「会话读到哪里」：手机端与电脑端共用同一份阅读位置，
 * 未读气泡两边算出来才是同一个数。
 */
function provideUnreadBridge(target: Kernel): void {
  target.ctx.provide('unread-bridge', {
    readAt: (id: string) => uiState.sessionReadAt(id),
    // 没有单独阅读记录的会话以「未读起点」为准：升级前的历史不算未读。
    unreadSince: () => uiState.ensureUnreadSince(),
    markRead: (id: string, at?: string) => uiState.markSessionRead(id, at),
  })
}

interface LlmSelectionPayload {
  provider: string
  model: string
  reasoning?: string
}

interface LlmSelectionServiceLike {
  get(): LlmSelectionPayload | null
  set(selection: LlmSelectionPayload | null): Promise<unknown>
  reasoningEfforts(): Record<string, string>
  setReasoningEffort(provider: string, model: string, effort: string): Promise<void>
}

/** 全局模型选择插件提供的唯一真相；插件未启用时退回 ui-state.json。 */
function llmSelectionService(): LlmSelectionServiceLike | undefined {
  return kernel?.ctx.get<LlmSelectionServiceLike>('llm-selection')
}

function parseLlmSelection(value: unknown): LlmSelectionPayload | null {
  if (value === null || typeof value !== 'object') return null
  const data = value as { provider?: unknown; model?: unknown; reasoning?: unknown }
  if (typeof data.provider !== 'string' || !data.provider) return null
  if (typeof data.model !== 'string' || !data.model) return null
  const reasoning = typeof data.reasoning === 'string' && data.reasoning !== '' ? data.reasoning : undefined
  return {
    provider: data.provider,
    model: data.model,
    ...(reasoning === undefined ? {} : { reasoning }),
  }
}

/** 任一端的模型选择变化后，同步到桌面界面并镜像到 ui-state 备份。 */
function bindLlmSelectionEvents(): void {
  llmSelectionOff?.dispose()
  llmSelectionOff = undefined
  if (!kernel) return
  llmSelectionOff = kernel.events.on('llm-selection/changed', (payload) => {
    const selection = parseLlmSelection(payload)
    void uiState.setLlmSelection(selection)
    mainWindow?.webContents.send('sigma:llm:selection-changed', selection)
  })
}

/** 重建文件监听：主目录 + 附加目录。默认关闭，用户在设置里按需打开。 */
function restartFsWatcher(): void {  if (!uiState.get().watchWorkspace) {
    fsWatcher.stop()
    return
  }
  fsWatcher.start([workspaceRoot, ...extraDirs])
}

/** PPTX → base64 PNG 数组：先 node-pptx-png-v2（纯 JS），失败回落 LibreOffice。 */
async function convertPptxToImages(filePath: string): Promise<{ success: boolean; images?: string[]; error?: string }> {
  // 方案 1: node-pptx-png-v2（直接返回 buffer，不需要临时目录）
  try {
    const { PptxImageRenderer } = await import('node-pptx-png-v2')
    const renderer = new PptxImageRenderer()
    const result = await renderer.renderPresentation(filePath, { format: 'png', width: 1920 })
    if (result.slides && result.slides.length > 0) {
      const images: string[] = []
      for (const slide of result.slides) {
        if (slide.success && slide.imageData) images.push(slide.imageData.toString('base64'))
      }
      if (images.length > 0) return { success: true, images }
    }
  } catch (error) {
    console.warn('[PPTX] node-pptx-png-v2 失败:', errorMessage(error))
  }

  // 方案 2: LibreOffice
  try {
    const { execFileSync } = await import('node:child_process')
    const { tmpdir } = await import('node:os')
    const { randomBytes } = await import('node:crypto')
    const { readdir } = await import('node:fs/promises')
    const tempDir = join(tmpdir(), `sigma-pptx-${randomBytes(8).toString('hex')}`)
    await mkdir(tempDir, { recursive: true })
    const libre = findLibreOffice()
    if (!libre) throw new Error('LibreOffice 未安装')
    execFileSync(libre, ['--headless', '--convert-to', 'png', '--outdir', tempDir, filePath], { timeout: 120_000, windowsHide: true })
    const files = (await readdir(tempDir))
      .filter((f) => f.toLowerCase().endsWith('.png'))
      .sort((a, b) => {
        const na = Number.parseInt(a.match(/\d+/)?.[0] ?? '0', 10)
        const nb = Number.parseInt(b.match(/\d+/)?.[0] ?? '0', 10)
        return na - nb
      })
    const images: string[] = []
    for (const f of files) images.push((await readFile(join(tempDir, f))).toString('base64'))
    const { rm } = await import('node:fs/promises')
    try { await rm(tempDir, { recursive: true, force: true }) } catch { /* ignore */ }
    if (images.length > 0) return { success: true, images }
  } catch (error) {
    console.warn('[PPTX] LibreOffice 失败:', errorMessage(error))
  }

  return { success: false, error: 'PPTX 转换失败：node-pptx-png-v2 与 LibreOffice 均不可用' }
}

/** 在 PATH / 常见安装路径里找 soffice。 */
function findLibreOffice(): string | undefined {
  const binary = process.platform === 'win32' ? 'soffice.exe' : 'soffice'
  try {
    const { execSync } = require('node:child_process') as typeof import('node:child_process')
    const probe = process.platform === 'win32' ? `where ${binary}` : `which ${binary}`
    const first = execSync(probe, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      .toString().split('\n')[0]?.trim()
    if (first) return first
  } catch { /* 不在 PATH */ }
  const candidates = process.platform === 'win32'
    ? ['C:\\Program Files\\LibreOffice\\program\\soffice.exe', 'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe']
    : process.platform === 'darwin'
      ? ['/Applications/LibreOffice.app/Contents/MacOS/soffice', '/opt/homebrew/bin/soffice', '/usr/local/bin/soffice']
      : ['/usr/bin/soffice', '/usr/local/bin/soffice', '/opt/libreoffice/program/soffice', '/snap/bin/soffice']
  const { existsSync } = require('node:fs') as typeof import('node:fs')
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return undefined
}

/** 相对路径以主目录为基准；绝对路径必须落在主目录或某个附加目录内。 */
function resolveFsTarget(target: string): { root: string; relative: string } {
  if (!isAbsolute(target)) return { root: workspaceRoot, relative: target }
  const full = resolve(target)
  for (const root of [workspaceRoot, ...extraDirs]) {
    try {
      resolveWithin(root, full)
      return { root, relative: relative(root, full) }
    } catch {
      // 继续尝试其它根
    }
  }
  throw new Error('路径不在目标文件夹或附加目录内')
}

function isInsideRoot(root: string, target: string): boolean {
  try {
    resolveWithin(root, target)
    return true
  } catch {
    return false
  }
}

/** 单轮里给文本改动统计行数时的文件大小上限；超过它或二进制就不猜。 */
const MAX_RUN_FILE_BYTES = 512 * 1024

/** 相对某个根目录的展示路径，用于文件列表；不在根目录内时退回绝对路径。 */
function displayPathOf(full: string): string {
  for (const root of [workspaceRoot, ...extraDirs]) {
    if (isInsideRoot(root, full)) return relative(root, full).split(/[\\/]/u).join('/')
  }
  return full
}

/**
 * 把本轮工作区监听到的文件变化整理成界面用的 changes。
 * 新建的文本文件能算出新增行数；二进制（docx / 音视频等）只报文件本身，不瞎猜行数。
 */
async function collectRunFileChanges(runId: string): Promise<Array<Record<string, unknown>>> {
  // 监听器有 150ms 的写入稳定判定 + 250ms 合并窗口：稍等再主动 flush，把本轮最后几次写盘收进来。
  await new Promise((resolveTick) => setTimeout(resolveTick, 200))
  fsWatcher.flush()
  const events = runFileEvents.get(runId)
  runFileEvents.delete(runId)
  if (!events) return []

  const changes: Array<Record<string, unknown>> = []
  for (const [path, kind] of events) {
    if (kind === 'unlink') continue
    const info = await stat(path).catch(() => undefined)
    if (!info?.isFile()) continue

    const full = resolve(path)
    const entry: Record<string, unknown> = {
      path: displayPathOf(full),
      full,
      created: kind === 'add',
    }
    if (kind === 'add' && info.size <= MAX_RUN_FILE_BYTES) {
      const buffer = await readFile(full).catch(() => undefined)
      if (buffer && !buffer.includes(0)) {
        entry.added = splitLines(buffer.toString('utf8')).length
        entry.removed = 0
      }
    }
    changes.push(entry)
  }
  return changes
}

async function assertDirectory(path: string): Promise<void> {
  const info = await stat(path)
  if (!info.isDirectory()) throw new Error('选择的路径不是文件夹')
}

/** Windows 路径大小写不敏感；会话与工作目录比较统一用这个。 */
function samePath(left: string, right: string): boolean {
  const a = resolve(left)
  const b = resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

interface SearchTextBlock {
  type?: string
  text?: string
}
interface SearchMessage {
  role?: string
  content?: string | readonly SearchTextBlock[]
  source?: { kind?: string }
}

function normalizeSessionSearchText(text: string): string {
  return text.normalize('NFKC').toLocaleLowerCase()
}

function messageSearchParts(message: SearchMessage): Array<{ blockIndex: number; text: string }> {
  if (message.source?.kind !== undefined) return []
  if (message.role === 'user'
    && typeof message.content === 'string'
    && LEGACY_SHELL_NOTICE.test(message.content)) {
    return []
  }
  if (message.role === 'user') {
    const text = typeof message.content === 'string'
      ? message.content
      : (message.content ?? []).filter((block) => block.type === 'text')
        .map((block) => block.text ?? '').join('')
    return [{ blockIndex: 0, text: userSearchText(text) }]
  }
  if (message.role !== 'assistant') return []
  if (typeof message.content === 'string') return [{ blockIndex: 0, text: message.content }]
  return (message.content ?? []).flatMap((block, blockIndex) => (
    block.type === 'text' && typeof block.text === 'string' ? [{ blockIndex, text: block.text }] : []
  ))
}

/** 命中附近的正文摘要；保留关键词位置，不把整段历史塞进结果列表。 */
function searchSnippet(text: string, matchIndex: number, matchLength: number): string {
  const start = Math.max(0, matchIndex - 48)
  const end = Math.min(text.length, matchIndex + matchLength + 88)
  return `${start > 0 ? '…' : ''}${text.slice(start, end).replace(/\s+/gu, ' ').trim()}${end < text.length ? '…' : ''}`
}

/** 给自身目录打标签：标签文件是后续禁止沙箱触碰自身目录的唯一依据，不写死路径。 */
async function ensureSelfDirectoryTag(): Promise<void> {
  const path = selfWorkspaceTagPath(projectRoot)
  if (existsSync(path)) return
  const tag = { kind: 'sigma-plus-self', root: projectRoot, taggedAt: new Date().toISOString() }
  await writeFile(path, `${JSON.stringify(tag, null, 2)}\n`, 'utf8')
}

/** 当前工作区（主目录或附加目录）是否进入/覆盖了带标签的自身目录。 */
function selfWorkspaceProtected(): boolean {
  return touchesTaggedSelfWorkspace([workspaceRoot, ...extraDirs], projectRoot)
}

/** 启动时恢复上次打开的目标文件夹；目录已不存在就退回应用目录。 */
async function restoreWorkspace(): Promise<void> {
  const saved = uiState.get().workspacePath
  if (saved) {
    try {
      await assertDirectory(saved)
      workspaceRoot = resolve(saved)
    } catch {
      await uiState.setWorkspacePath(null).catch(() => undefined)
    }
  }

  const savedExtras = uiState.workspaceExtras(workspaceRoot)
  const valid: string[] = []
  for (const dir of savedExtras) {
    try {
      await assertDirectory(dir)
      valid.push(dir)
    } catch {
      // 目录已不存在，恢复时忽略
    }
  }
  extraDirs = valid
  if (valid.length !== savedExtras.length) {
    await uiState.setWorkspaceExtras(workspaceRoot, valid).catch(() => undefined)
  }
}

async function createWindow(): Promise<void> {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#1a1b1e',
    title: 'Sigma Plus',
    // 窗口与任务栏图标；无边框窗口不会从 exe 自动继承图标。
    icon: appIcon,
    // 先隐藏：等启动动画播完再淡入，避免界面在动画期间闪出来。
    show: false,
    // 无边框：标题栏与窗口按钮由 UI 插件绘制。
    frame: false,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // 窗口被遮挡时 Chromium 会把定时器降到 1s 一次，流式渲染与自检都会变慢。
      backgroundThrottling: false,
    },
  })

  mainWindow.on('closed', () => {
    if (splashWindow && !splashWindow.isDestroyed()) splashWindow.close()
    splashWindow = null
    mainWindow = null
  })

  // 兜底：应用窗口内任何导航都拦下来，网址一律交给系统默认浏览器，避免界面被网站顶掉。
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//iu.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url.startsWith('sigma://')) return
    event.preventDefault()
    if (/^https?:\/\//iu.test(url)) void shell.openExternal(url)
  })

  if (smoke) {
    mainWindow.webContents.on('console-message', (...args: unknown[]) => {
      console.log('[renderer]', ...args)
    })
    mainWindow.webContents.on('did-fail-load', (_event, code, description) => {
      console.error('[renderer] did-fail-load', code, description)
    })
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      console.error('[renderer] gone', details)
    })
  }

  const sendMaximizeState = (): void => {
    mainWindow?.webContents.send('sigma:window:maximized', mainWindow.isMaximized())
  }
  mainWindow.on('maximize', sendMaximizeState)
  mainWindow.on('unmaximize', sendMaximizeState)

  // ready-to-show 要在 loadURL 之前挂上；隐藏窗口同样会触发首帧绘制。
  const firstPaint = new Promise<void>((resolve) => {
    mainWindow?.once('ready-to-show', () => resolve())
  })
  await mainWindow.loadURL('sigma://app/')
  // 给首帧一点时间；极端情况下也不阻塞启动太久。
  await Promise.race([firstPaint, delay(4000)])
  if (smoke) console.log('[smoke] 窗口已加载，等待渲染进程就绪')
}

/** 部分平台不支持窗口透明度：失败时保持不透明即可。 */
function setOpacity(win: BrowserWindow, value: number): void {
  try {
    win.setOpacity(value)
  } catch {
    // 忽略：退化为不透明显示。
  }
}

/** 按帧插值窗口透明度；窗口提前销毁时直接结束。 */
function fadeWindow(win: BrowserWindow, from: number, to: number, ms: number): Promise<void> {
  return new Promise((resolve) => {
    const steps = Math.max(1, Math.round(ms / 16))
    let step = 0
    const timer = setInterval(() => {
      step += 1
      if (win.isDestroyed()) {
        clearInterval(timer)
        resolve()
        return
      }
      setOpacity(win, from + (to - from) * (step / steps))
      if (step >= steps) {
        clearInterval(timer)
        resolve()
      }
    }, Math.max(1, Math.round(ms / steps)))
    timer.unref()
  })
}

/** 启动动画：无边框、置顶、不占任务栏，加载完成后淡入。 */
async function createSplashWindow(): Promise<void> {
  const splash = new BrowserWindow({
    width: 460,
    height: 540,
    frame: false,
    resizable: false,
    show: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#1A1B1E',
    title: 'Sigma Plus',
    icon: appIcon,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  splashWindow = splash
  splash.center()
  try {
    await splash.loadFile(join(assetsDir, 'splash.html'))
  } catch (error) {
    splashWindow = null
    if (!splash.isDestroyed()) splash.close()
    throw error
  }
  if (splash.isDestroyed()) return
  setOpacity(splash, 0)
  splash.show()
  await fadeWindow(splash, 0, 1, 220)
}

/** 主界面就绪后与启动动画交叉淡出：动画完整播完再切，避免半途跳走。 */
async function revealMainWindow(splashStartedAt: number): Promise<void> {
  const wait = SPLASH_MIN_MS - (Date.now() - splashStartedAt)
  if (wait > 0) await delay(wait)

  const win = mainWindow
  if (!win || win.isDestroyed()) return
  const splash = splashWindow
  splashWindow = null

  setOpacity(win, 0)
  win.show()
  win.focus()
  await Promise.all([
    fadeWindow(win, 0, 1, SPLASH_FADE_MS),
    splash && !splash.isDestroyed() ? fadeWindow(splash, 1, 0, SPLASH_FADE_MS) : Promise.resolve(),
  ])
  setOpacity(win, 1)
  if (splash && !splash.isDestroyed()) splash.close()
}

app.whenReady().then(async () => {
  // 无边框窗口不需要系统菜单栏。
  Menu.setApplicationMenu(null)
  // Windows 任务栏按 AppUserModelID 归组；显式声明避免落到 Electron 默认图标。
  if (process.platform === 'win32') app.setAppUserModelId('Sigma.Plus.Desktop')
  await uiState.load()
  await userProfile.load()
  await migrateUiOverrides()
  await userProfile.load()
  await uiProfile.load()
  await ensureSelfDirectoryTag()
  await restoreWorkspace()

  try {
    await startKernel()
  } catch (error) {
    console.error('内核加载失败:', error)
  }

  try {
    plugins = await loadUiPlugins(
      projectRoot,
      join(projectRoot, 'profiles', 'ui.json'),
      [join(homeDir, 'plugins')],
    )
  } catch (error) {
    console.error('UI 插件加载失败:', error)
  }

  await startMediaServer()
  registerProtocol()
  registerIpc()

  if (smoke) {
    const timer = setTimeout(() => {
      console.error('SMOKE_TIMEOUT')
      app.exit(1)
    }, 120_000)
    timer.unref()
  }

  // 先立启动动画，再在后台把主界面加载好，最后交叉淡入主界面。
  let splashStartedAt = 0
  if (!smoke) {
    try {
      await createSplashWindow()
      splashStartedAt = Date.now()
    } catch (error) {
      console.error('启动动画加载失败:', error)
      splashWindow = null
    }
  }

  await createWindow()
  restartFsWatcher()

  if (smoke || splashStartedAt === 0) {
    mainWindow?.show()
  } else {
    await revealMainWindow(splashStartedAt)
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow()
  })
}).catch((error) => {
  console.error(error)
  app.exit(1)
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  fsWatcher.stop()
  for (const off of approvalOffs) off.dispose()
  approvalOffs = []
  for (const off of marketOffs) off.dispose()
  marketOffs = []
  for (const off of questionOffs) off.dispose()
  questionOffs = []
  terminalOff?.dispose()
  terminalOff = undefined
  llmSelectionOff?.dispose()
  llmSelectionOff = undefined
  if (tray) {
    tray.destroy()
    tray = null
  }
  void kernel?.dispose()
})
