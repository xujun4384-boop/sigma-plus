// Electron 接管：通过 CDP 连接应用，把所有 page 目标都暴露成可操作页面。
//
// 用 `_electron.windows()` 时只能拿到 BrowserWindow；WebContentsView / BrowserView /
// `<webview>` 的内部页面不会出现在 windows() 里。但它们本身是标准 CDP page 目标，
// 因此这里改为「自己启动应用 → connectOverCDP → 枚举全部页面」，这些内嵌页面
// 就能像普通网页一样 snapshot / click / fill / screenshot / close。
import { spawn, spawnSync } from 'node:child_process'
import path from 'node:path'
import { resolvePlaywright } from './resolve.mjs'
import { DEFAULT_TIMEOUT } from './session.mjs'

/** appId -> { browser, child, pages: Map<pageId, Page> } */
const apps = new Map()
/** pageId -> appId，用于快速判断一个 id 属于 Electron 页面还是普通浏览器页面 */
const pageOwners = new Map()
let appSeq = 0
let pageSeq = 0

function stderrTail(lines) {
  const text = lines.join('').trim()
  return text ? `\nstderr:\n${text.slice(-1500)}` : ''
}

/** 启动应用并等待它在 stderr 里打印 DevTools 地址。 */
function waitForDebugEndpoint(child, timeoutMs) {
  const collected = []
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer)
      child.stderr?.off('data', onData)
      child.stdout?.off('data', onData)
      child.off('exit', onExit)
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error(`等待 Electron 调试端口超时（${timeoutMs}ms）${stderrTail(collected)}`))
    }, timeoutMs)

    const onData = (chunk) => {
      const text = chunk.toString('utf8')
      collected.push(text)
      if (collected.length > 60) collected.shift()
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(text)
      if (!match) return
      cleanup()
      resolve(match[1])
    }
    const onExit = (code, signal) => {
      cleanup()
      reject(new Error(`Electron 在调试端口就绪前退出（code=${code}, signal=${signal}）${stderrTail(collected)}`))
    }

    child.stderr?.on('data', onData)
    child.stdout?.on('data', onData)
    child.once('exit', onExit)
  })
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/** 收集当前所有存活页面；Playwright 按 target 缓存 Page，实例身份稳定。 */
function livePages(app) {
  const pages = []
  let contexts = []
  try {
    contexts = app.browser.contexts()
  } catch {
    return pages
  }
  for (const context of contexts) {
    for (const page of context.pages()) {
      if (!page.isClosed()) pages.push(page)
    }
  }
  return pages
}

/** 增量登记页面：新页面拿新 id，已消失的从索引里移除。 */
function syncPages(app) {
  const live = livePages(app)
  const liveSet = new Set(live)

  for (const [id, page] of [...app.pages]) {
    if (liveSet.has(page) && !page.isClosed()) continue
    app.pages.delete(id)
    pageOwners.delete(id)
  }

  const known = new Set(app.pages.values())
  for (const page of live) {
    if (known.has(page)) continue
    pageSeq += 1
    const id = 'el' + pageSeq
    app.pages.set(id, page)
    pageOwners.set(id, app.id)
    try {
      page.setDefaultTimeout(DEFAULT_TIMEOUT)
    } catch {
      // 页面可能已经在关闭流程里
    }
    page.once('close', () => {
      app.pages.delete(id)
      pageOwners.delete(id)
    })
  }
}

async function waitForFirstPage(app, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (livePages(app).length > 0) return
    if (Date.now() > deadline) {
      throw new Error(`连接成功但 ${timeoutMs}ms 内没有出现任何页面`)
    }
    await sleep(150)
  }
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' })
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // 已经退出
    }
  }
}

export function isElectronPage(pageId) {
  return pageOwners.has(pageId)
}

export function getElectronPage(pageId) {
  const appId = pageOwners.get(pageId)
  const app = appId === undefined ? undefined : apps.get(appId)
  const page = app?.pages.get(pageId)
  if (!page || page.isClosed()) {
    throw new Error('Electron 页面已关闭或不存在，请用 playwright_driver_list_pages 查看可用 pageId')
  }
  return page
}

export function listElectronPages() {
  const output = []
  for (const [appId, app] of apps) {
    syncPages(app)
    for (const [pageId, page] of app.pages) {
      output.push({
        pageId,
        kind: 'electron',
        appId,
        url: page.isClosed() ? '' : page.url(),
        closed: page.isClosed()
      })
    }
  }
  return output
}

export async function launchElectronApp({ executablePath, args = [], cwd, timeoutMs = 30000 }) {
  if (!executablePath) throw new Error('缺少 executablePath')
  const pw = resolvePlaywright()
  if (!pw.chromium) throw new Error('当前 Playwright 版本不支持 chromium.connectOverCDP，请升级 playwright')

  // 自己指定调试端口为 0（随机），并从 stderr 读取实际地址；
  // 避免与用户传参冲突，先把同类开关剔掉。
  const launchArgs = (Array.isArray(args) ? args : [])
    .filter((arg) => !String(arg).startsWith('--remote-debugging-port'))

  const child = spawn(executablePath, [...launchArgs, '--remote-debugging-port=0'], {
    cwd: cwd || path.dirname(executablePath),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    detached: process.platform !== 'win32'
  })

  let browser
  try {
    const endpoint = await waitForDebugEndpoint(child, timeoutMs)
    browser = await pw.chromium.connectOverCDP(endpoint)
  } catch (error) {
    killTree(child)
    throw error
  }

  appSeq += 1
  const app = { id: 'app' + appSeq, browser, child, pages: new Map() }
  apps.set(app.id, app)
  // 用户自己关掉应用时同步清账，避免留下已断开的条目
  browser.on('disconnected', () => {
    for (const pageId of [...app.pages.keys()]) pageOwners.delete(pageId)
    app.pages.clear()
    apps.delete(app.id)
    killTree(child)
  })

  try {
    await waitForFirstPage(app, timeoutMs)
  } catch (error) {
    await closeApp(app)
    throw error
  }
  syncPages(app)

  const pages = []
  for (const [pageId, page] of app.pages) {
    pages.push({
      pageId,
      url: page.url(),
      title: await page.title().catch(() => '')
    })
  }

  return {
    appId: app.id,
    pageId: pages[0]?.pageId ?? '',
    pages,
    note: '已接管应用的全部页面（主窗口、WebContentsView、BrowserView、webview）。'
      + 'pageId 不保证主窗口排第一，按 url/title 选择；close 传 all 可关闭整个应用。'
  }
}

async function closeApp(app) {
  apps.delete(app.id)
  for (const pageId of [...app.pages.keys()]) {
    app.pages.delete(pageId)
    pageOwners.delete(pageId)
  }
  try {
    await app.browser.close()
  } catch {
    // 应用可能已经退出
  }
  killTree(app.child)
}

export async function closeElectronPage(pageId) {
  const appId = pageOwners.get(pageId)
  const app = appId === undefined ? undefined : apps.get(appId)
  if (!app) return false
  const page = app.pages.get(pageId)
  app.pages.delete(pageId)
  pageOwners.delete(pageId)
  if (!page || page.isClosed()) return true
  try {
    await page.close()
  } catch {
    // 某些内嵌页面不允许单独关闭，退化为只解除接管
  }
  return true
}

export async function closeAllElectronApps() {
  for (const app of [...apps.values()]) {
    await closeApp(app)
  }
}

/** 进程退出时同步兜底，避免留下 Electron 孤儿进程。 */
export function cleanupElectronSync() {
  for (const app of apps.values()) killTree(app.child)
  apps.clear()
  pageOwners.clear()
}
