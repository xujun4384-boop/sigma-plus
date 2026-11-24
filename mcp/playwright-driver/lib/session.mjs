// 会话管理：进程内一个 chromium 实例，多页面用 pageId 索引
import { resolvePlaywright } from './resolve.mjs'
import { findBrowserExecutable, isMissingBrowserError } from './kernel.mjs'

let browser = null
let launching = null
const pages = new Map()
let seq = 0
let kernelInfo = null
let browserHeadless = true
const DEFAULT_TIMEOUT = Number(process.env.PW_DEFAULT_TIMEOUT_MS) || 15000

async function launchOnce(pw, headless, executablePath) {
  const options = { headless, args: ['--no-sandbox', '--disable-dev-shm-usage'] }
  if (executablePath) options.executablePath = executablePath
  return pw.chromium.launch(options)
}

export async function ensureBrowser(options = {}) {
  const headless = options.headless !== false
  if (browser && browser.isConnected()) {
    if (browserHeadless === headless) return browser
    // headless 是浏览器级设置：模式变了只能重建，已打开的页面会随之失效。
    await closeBrowser()
  }
  if (launching) return launching

  launching = (async () => {
    const pw = resolvePlaywright()
    let instance = null
    try {
      instance = await launchOnce(pw, headless)
      kernelInfo = { mode: 'default', executablePath: '' }
    } catch (error) {
      if (!isMissingBrowserError(error)) throw error
      const found = findBrowserExecutable()
      if (!found) throw new Error('Playwright 内核缺失，本地缓存也没有可用 chromium。请执行：npx playwright install chromium')
      instance = await launchOnce(pw, headless, found.executablePath)
      kernelInfo = { mode: 'fallback', executablePath: found.executablePath, name: found.name }
    }
    browser = instance
    browserHeadless = headless
    instance.on('disconnected', () => {
      browser = null
      pages.clear()
    })
    return instance
  })()

  try {
    return await launching
  } finally {
    launching = null
  }
}

export function getKernelInfo() {
  return kernelInfo
}

export async function openPage(cfg = {}) {
  const instance = await ensureBrowser({ headless: cfg.headless !== false })
  const context = await instance.newContext({
    viewport: cfg.viewport || { width: 1440, height: 900 },
    userAgent: cfg.userAgent || undefined,
    ignoreHTTPSErrors: Boolean(cfg.ignoreHTTPSErrors)
  })
  const page = await context.newPage()
  page.setDefaultTimeout(DEFAULT_TIMEOUT)
  seq += 1
  const id = 'p' + seq
  pages.set(id, page)
  if (cfg.url) {
    await page.goto(cfg.url, { waitUntil: 'domcontentloaded', timeout: Math.max(DEFAULT_TIMEOUT, 30000) })
  }
  let title = ''
  try {
    title = await page.title()
  } catch {
    title = ''
  }
  return { pageId: id, url: page.url(), title }
}

export function getPage(pageId) {
  const page = pages.get(pageId)
  if (!page) {
    const known = Array.from(pages.keys()).join(', ')
    throw new Error(known ? 'pageId 不存在，可用：' + known : '还没有打开任何页面，请先调用 playwright_driver_open')
  }
  if (page.isClosed()) {
    pages.delete(pageId)
    throw new Error('页面已关闭，请重新 open')
  }
  return page
}

export function listPages() {
  return Array.from(pages.entries()).map(([id, page]) => ({
    pageId: id,
    url: page.isClosed() ? '' : page.url(),
    closed: page.isClosed()
  }))
}

export async function closePage(pageId) {
  if (pageId === 'all') {
    for (const page of pages.values()) {
      try {
        await page.context().close()
      } catch {
        // ignore
      }
    }
    pages.clear()
    return true
  }
  const page = pages.get(pageId)
  if (!page) return false
  try {
    await page.context().close()
  } catch {
    // ignore
  }
  pages.delete(pageId)
  return true
}

export async function closeBrowser() {
  pages.clear()
  if (browser) {
    try {
      await browser.close()
    } catch {
      // ignore
    }
    browser = null
  }
}

export function installCleanup() {
  const cleanup = () => {
    if (browser) {
      try {
        browser.close()
      } catch {
        // ignore
      }
    }
  }
  process.on('exit', cleanup)
  process.on('SIGINT', () => {
    cleanup()
    process.exit(0)
  })
  process.on('SIGTERM', () => {
    cleanup()
    process.exit(0)
  })
}

export { DEFAULT_TIMEOUT }
