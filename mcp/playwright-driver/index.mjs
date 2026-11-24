#!/usr/bin/env node
// Playwright 驱动 MCP：启动浏览器 / Electron 应用，按快照 ref 操作页面元素
// 协议：stdin/stdout 走 JSON-RPC，所有日志写 stderr，请求严格串行
import readline from 'node:readline'
import { resolvePlaywright, browserCacheInfo } from './lib/resolve.mjs'
import {
  openPage,
  getPage,
  listPages,
  closePage,
  closeBrowser,
  installCleanup,
  DEFAULT_TIMEOUT
} from './lib/session.mjs'
import {
  isElectronPage,
  getElectronPage,
  listElectronPages,
  launchElectronApp,
  closeElectronPage,
  closeAllElectronApps,
  cleanupElectronSync
} from './lib/electron.mjs'
import { snapshotScript, refSelector } from './lib/snapshot.mjs'

const SERVER_INFO = { name: 'playwright-driver', version: '0.2.0' }
const PROTOCOL_VERSION = '2024-11-05'

function log(...args) {
  process.stderr.write('[playwright-driver] ' + args.map(String).join(' ') + '\n')
}

/* ---------------- 工具定义 ---------------- */

const TOOLS = [
  {
    name: 'playwright_driver_status',
    description: '检查 Playwright 模块与浏览器内核是否就绪，返回可用模块、已安装浏览器版本和当前页面列表。排障第一步。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} }
  },
  {
    name: 'playwright_driver_open',
    description: '打开网站页面，返回 pageId。后续操作都要带这个 pageId。',
    inputSchema: {
      type: 'object',
      required: ['url'],
      additionalProperties: false,
      properties: {
        url: { type: 'string', description: '完整网址，含 http(s)://' },
        headless: { type: 'boolean', description: '是否无头运行，默认 true；需要看界面时传 false' },
        width: { type: 'number', description: '视口宽，默认 1440' },
        height: { type: 'number', description: '视口高，默认 900' }
      }
    }
  },
  {
    name: 'playwright_driver_launch_electron',
    description: '启动 Electron 桌面应用并接管它的全部页面，返回 pageId 列表。'
      + '主窗口、WebContentsView / BrowserView / <webview> 里的内嵌网页都会作为独立页面暴露，可以像普通网页一样操作。',
    inputSchema: {
      type: 'object',
      required: ['executablePath'],
      additionalProperties: false,
      properties: {
        executablePath: { type: 'string', description: 'Electron 可执行文件绝对路径' },
        args: { type: 'array', description: '启动参数，通常传应用目录，如 ["C:/app"]', items: { type: 'string' } },
        cwd: { type: 'string', description: '工作目录' },
        timeoutMs: { type: 'number', description: '等待调试端口与首个窗口的最长毫秒数，默认 30000' }
      }
    }
  },
  {
    name: 'playwright_driver_snapshot',
    description: '读取当前页面结构：返回可交互元素列表（每个带 ref）、标题与正文摘要。用返回的 ref 去点击或填表，不要自己猜 CSS 选择器。',
    inputSchema: {
      type: 'object',
      required: ['pageId'],
      additionalProperties: false,
      properties: {
        pageId: { type: 'string' },
        maxElements: { type: 'number', description: '最多返回多少个可交互元素，默认 150' },
        includeText: { type: 'boolean', description: '是否附带正文，默认 true；只看结构时可传 false 省 token' }
      }
    }
  },
  {
    name: 'playwright_driver_click',
    description: '点击元素。优先用 snapshot 返回的 ref，也支持 selector 或按可见文本 text 匹配。',
    inputSchema: {
      type: 'object',
      required: ['pageId'],
      additionalProperties: false,
      properties: {
        pageId: { type: 'string' },
        ref: { type: 'string', description: 'snapshot 返回的 ref，如 e5' },
        selector: { type: 'string', description: 'CSS 选择器，ref 不适用时使用' },
        text: { type: 'string', description: '按可见文本匹配，如「开始投递」' },
        nth: { type: 'number', description: '同名元素里的第几个，从 0 开始' },
        timeoutMs: { type: 'number' }
      }
    }
  },
  {
    name: 'playwright_driver_fill',
    description: '填写输入框、文本域，或选择下拉项。',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'value'],
      additionalProperties: false,
      properties: {
        pageId: { type: 'string' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        text: { type: 'string', description: '按可见文本定位' },
        value: { type: 'string', description: '要填入的值；select 元素填 option 的 value 或文本' },
        nth: { type: 'number' },
        timeoutMs: { type: 'number' }
      }
    }
  },
  {
    name: 'playwright_driver_text',
    description: '读取指定元素或整个页面的文本；传 attribute 可读取属性值（如 disabled、class、value）。',
    inputSchema: {
      type: 'object',
      required: ['pageId'],
      additionalProperties: false,
      properties: {
        pageId: { type: 'string' },
        ref: { type: 'string' },
        selector: { type: 'string' },
        text: { type: 'string' },
        attribute: { type: 'string', description: '要读取的属性名，如 disabled / class / value' },
        nth: { type: 'number' }
      }
    }
  },
  {
    name: 'playwright_driver_eval',
    description: '在页面上下文执行 JavaScript 表达式并返回结果，用于读取复杂状态或做断言。',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'expression'],
      additionalProperties: false,
      properties: {
        pageId: { type: 'string' },
        expression: { type: 'string', description: '可直接 return 的函数表达式，例如 (() => document.title)()' }
      }
    }
  },
  {
    name: 'playwright_driver_wait',
    description: '等待条件成立：元素可见、文本出现，或固定毫秒数。',
    inputSchema: {
      type: 'object',
      required: ['pageId'],
      additionalProperties: false,
      properties: {
        pageId: { type: 'string' },
        selector: { type: 'string' },
        ref: { type: 'string' },
        text: { type: 'string' },
        ms: { type: 'number', description: '纯等待毫秒数' },
        timeoutMs: { type: 'number', description: '最长等待，默认 15000' }
      }
    }
  },
  {
    name: 'playwright_driver_screenshot',
    description: '截图保存到本地并返回路径。只在需要确认视觉效果时使用，DOM 能看到的信息不要截图。',
    inputSchema: {
      type: 'object',
      required: ['pageId', 'outputPath'],
      additionalProperties: false,
      properties: {
        pageId: { type: 'string' },
        outputPath: { type: 'string', description: '保存的绝对路径，建议 .png' },
        fullPage: { type: 'boolean', description: '是否整页截图，默认 false' }
      }
    }
  },
  {
    name: 'playwright_driver_navigate',
    description: '当前页面跳转新地址，或前进 / 后退 / 刷新。',
    inputSchema: {
      type: 'object',
      required: ['pageId'],
      additionalProperties: false,
      properties: {
        pageId: { type: 'string' },
        url: { type: 'string' },
        action: { type: 'string', enum: ['goto', 'back', 'forward', 'reload'], description: '默认 goto' }
      }
    }
  },
  {
    name: 'playwright_driver_close',
    description: '关闭页面。pageId 传 all 表示关闭全部。',
    inputSchema: {
      type: 'object',
      required: ['pageId'],
      additionalProperties: false,
      properties: { pageId: { type: 'string' } }
    }
  },
  {
    name: 'playwright_driver_list_pages',
    description: '列出当前所有已打开的页面（pageId 与地址）。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} }
  }
]

/* ---------------- 页面查找与元素定位 ---------------- */

function getPageAny(pageId) {
  if (isElectronPage(pageId)) return getElectronPage(pageId)
  return getPage(pageId)
}

function locate(page, args) {
  if (args.ref) return page.locator(refSelector(args.ref))
  if (args.selector) return page.locator(args.selector)
  if (args.text) return page.getByText(String(args.text), { exact: false })
  throw new Error('需要提供 ref、selector 或 text 之一')
}

function withNth(locator, nth) {
  return Number.isInteger(nth) && nth >= 0 ? locator.nth(nth) : locator.first()
}

/* ---------------- 工具实现 ---------------- */

async function status() {
  let moduleReady = false
  let error = ''
  try {
    resolvePlaywright()
    moduleReady = true
  } catch (err) {
    error = err.message
  }
  const browserCache = browserCacheInfo()
  const browserReady = moduleReady
    && browserCache.entries.some((name) => /^chromium(?:-|_headless_shell-)/.test(name))
  if (moduleReady && !browserReady) {
    error = '找不到浏览器内核。请执行：npx playwright install chromium；'
      + '或设置 PLAYWRIGHT_BROWSERS_PATH 指向已有内核目录'
  }
  return {
    ok: moduleReady && browserReady,
    moduleReady,
    browserReady,
    error,
    defaultTimeoutMs: DEFAULT_TIMEOUT,
    browserCache,
    pages: [
      ...listPages(),
      ...listElectronPages()
    ]
  }
}

async function handleTool(name, args = {}) {
  switch (name) {
    case 'playwright_driver_status':
      return status()

    case 'playwright_driver_open':
      return openPage({
        url: args.url,
        headless: args.headless !== false,
        viewport:
          args.width || args.height
            ? { width: args.width || 1440, height: args.height || 900 }
            : undefined
      })

    case 'playwright_driver_launch_electron':
      return launchElectronApp(args)

    case 'playwright_driver_snapshot': {
      const page = getPageAny(args.pageId)
      return page.evaluate(
        snapshotScript({
          maxElements: args.maxElements || 150,
          includeText: args.includeText !== false
        })
      )
    }

    case 'playwright_driver_click': {
      const page = getPageAny(args.pageId)
      await withNth(locate(page, args), args.nth).click({ timeout: args.timeoutMs || DEFAULT_TIMEOUT })
      return { ok: true, url: page.url() }
    }

    case 'playwright_driver_fill': {
      const page = getPageAny(args.pageId)
      const target = withNth(locate(page, args), args.nth)
      const tag = await target.evaluate((el) => el.tagName.toLowerCase()).catch(() => '')
      if (tag === 'select') {
        try {
          await target.selectOption(String(args.value))
        } catch {
          await target.selectOption({ label: String(args.value) })
        }
      } else {
        await target.fill(String(args.value), { timeout: args.timeoutMs || DEFAULT_TIMEOUT })
      }
      return { ok: true, tag, value: args.value }
    }

    case 'playwright_driver_text': {
      const page = getPageAny(args.pageId)
      if (!args.ref && !args.selector && !args.text) {
        const text = await page.evaluate(() => (document.body ? document.body.innerText : ''))
        return { ok: true, text: String(text || '').slice(0, 8000) }
      }
      const target = withNth(locate(page, args), args.nth)
      if (args.attribute) {
        // disabled / checked / value 这类是 DOM 状态，getAttribute 读不到实时值
        // （value 的 attribute 只是初始值），优先取 property。
        const value = await target.evaluate((el, attr) => {
          const property = el[attr]
          if (typeof property === 'boolean') return property
          if ((attr === 'value' || attr === 'checked' || attr === 'selected')
            && property !== undefined && property !== null) {
            return property
          }
          return el.getAttribute(attr)
        }, args.attribute)
        return { ok: true, attribute: args.attribute, value }
      }
      const value = await target.innerText()
      return { ok: true, text: String(value || '').slice(0, 4000) }
    }

    case 'playwright_driver_eval': {
      const page = getPageAny(args.pageId)
      const raw = String(args.expression || '')
      // 以 return 开头说明用户写的是函数体，必须包成函数才能交给 page.evaluate
      const expression = /^\s*return\b/.test(raw)
        ? '(() => { ' + raw + ' })()'
        : /^\s*\(/.test(raw)
          ? raw
          : '(() => (' + raw + '))()'
      return { ok: true, result: await page.evaluate(expression) }
    }

    case 'playwright_driver_wait': {
      const page = getPageAny(args.pageId)
      const timeout = args.timeoutMs || DEFAULT_TIMEOUT
      if (args.ms) {
        await page.waitForTimeout(Number(args.ms))
        return { ok: true, waitedMs: args.ms }
      }
      if (args.ref || args.selector) {
        await withNth(locate(page, args), args.nth).waitFor({ state: 'visible', timeout })
        return { ok: true }
      }
      if (args.text) {
        await page.getByText(String(args.text), { exact: false }).first().waitFor({ state: 'visible', timeout })
        return { ok: true }
      }
      throw new Error('需要提供 selector、ref、text 或 ms 之一')
    }

    case 'playwright_driver_screenshot': {
      const page = getPageAny(args.pageId)
      await page.screenshot({ path: args.outputPath, fullPage: Boolean(args.fullPage) })
      return { ok: true, path: args.outputPath }
    }

    case 'playwright_driver_navigate': {
      const page = getPageAny(args.pageId)
      const action = args.action || 'goto'
      if (action === 'goto') {
        if (!args.url) throw new Error('goto 需要提供 url')
        await page.goto(args.url, {
          waitUntil: 'domcontentloaded',
          timeout: Math.max(DEFAULT_TIMEOUT, 30000)
        })
      } else if (action === 'back') await page.goBack()
      else if (action === 'forward') await page.goForward()
      else if (action === 'reload') await page.reload()
      return { ok: true, url: page.url() }
    }

    case 'playwright_driver_close': {
      if (args.pageId === 'all') {
        await closeAllElectronApps()
        return { ok: await closePage('all') }
      }
      if (isElectronPage(args.pageId)) {
        return { ok: await closeElectronPage(args.pageId) }
      }
      return { ok: await closePage(args.pageId) }
    }

    case 'playwright_driver_list_pages':
      return {
        pages: [
          ...listPages(),
          ...listElectronPages()
        ]
      }

    default:
      throw new Error(`未知工具：${name}`)
  }
}

/* ---------------- JSON-RPC ---------------- */

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\n')
}

async function handleRequest(request) {
  const { id, method, params } = request

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO
        }
      })
      return
    }

    if (method === 'notifications/initialized') return

    if (method === 'tools/list') {
      send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
      return
    }

    if (method === 'ping') {
      send({ jsonrpc: '2.0', id, result: {} })
      return
    }

    if (method === 'tools/call') {
      const name = params && params.name
      const args = (params && params.arguments) || {}
      try {
        const result = await handleTool(name, args)
        send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: false }
        })
      } catch (error) {
        log('工具执行失败', name, error.message)
        send({
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: `执行失败：${error.message}` }], isError: true }
        })
      }
      return
    }

    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `未知方法：${method}` } })
  } catch (error) {
    log('请求处理异常', error.message)
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: error.message } })
  }
}

/* ---------------- 启动 ---------------- */

installCleanup()
// 退出时同步兜底：Electron 是我们的子进程，必须确保不留下孤儿
process.on('exit', cleanupElectronSync)

// 请求必须串行：并发处理会让 open / snapshot / close 抢跑，
// 例如 open 还没返回 pageId 就来了 snapshot，会误报「还没有打开任何页面」
let queue = Promise.resolve()

function enqueue(request) {
  queue = queue.then(() => handleRequest(request)).catch((error) => log('未捕获异常', error.message))
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (!trimmed) return
  let request
  try {
    request = JSON.parse(trimmed)
  } catch {
    log('无法解析的 JSON 行，已忽略')
    return
  }
  enqueue(request)
})

// stdin 关闭后要等队列排空再退出，否则最后一个请求的结果会丢
rl.on('close', async () => {
  log('stdin 关闭，等待队列排空')
  await queue
  await closeAllElectronApps()
  await closeBrowser()
  process.exit(0)
})

log('已启动，等待请求')
