// Playwright 模块定位：这个包本身不带依赖，要在多处找可用的 playwright / playwright-core
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const require = createRequire(import.meta.url)

function globalRoots() {
  const roots = []
  const appData = process.env.APPDATA
  if (appData) roots.push(path.join(appData, 'npm', 'node_modules'))
  if (process.env.PREFIX) roots.push(path.join(process.env.PREFIX, 'lib', 'node_modules'))
  roots.push(path.join(path.dirname(process.execPath), 'node_modules'))
  // 常见的手动安装位置
  if (appData) {
    roots.push(path.join(appData, 'npm', 'node_modules', '@playwright', 'mcp', 'node_modules'))
  }
  return roots.filter(Boolean)
}

const SUBS = [
  'playwright',
  'playwright-core',
  path.join('@playwright', 'mcp', 'node_modules', 'playwright'),
  path.join('@playwright', 'mcp', 'node_modules', 'playwright-core')
]

let cached = null
let cachedError = null

export function resolvePlaywright() {
  if (cached) return cached
  if (cachedError) throw cachedError

  const tried = []
  const attempts = []

  // 显式指定的路径优先
  if (process.env.PLAYWRIGHT_MODULE_PATH) {
    attempts.push(() => require(process.env.PLAYWRIGHT_MODULE_PATH))
    tried.push(`$PLAYWRIGHT_MODULE_PATH=${process.env.PLAYWRIGHT_MODULE_PATH}`)
  }

  // 本包相对路径（用户可能在 mcp 目录里自己 npm install 过）
  for (const name of SUBS) {
    attempts.push(() => require(name))
    tried.push(name)
  }

  // 全局 npm 目录
  for (const root of globalRoots()) {
    for (const sub of SUBS) {
      const target = path.join(root, sub)
      if (!fs.existsSync(target)) continue
      attempts.push(() => require(target))
      tried.push(target)
    }
  }

  for (const attempt of attempts) {
    try {
      const mod = attempt()
      if (mod && (mod.chromium || mod._electron)) {
        cached = mod
        return mod
      }
    } catch {
      // 继续找下一个
    }
  }

  cachedError = new Error(
    `没有找到可用的 Playwright 模块。已尝试：\n- ${tried.join('\n- ')}\n\n` +
      '解决办法（任选其一）：\n' +
      '1. 安装到全局：npm install -g playwright && npx playwright install chromium\n' +
      '2. 在本 MCP 目录执行：npm install playwright\n' +
      '3. 设置环境变量 PLAYWRIGHT_MODULE_PATH 指向 playwright 包目录'
  )
  throw cachedError
}

// 浏览器内核缓存目录，列出已安装的版本便于排障
export function browserCacheInfo() {
  const dirs = []
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) dirs.push(process.env.PLAYWRIGHT_BROWSERS_PATH)
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, 'ms-playwright'))
  }
  dirs.push(path.join(os.homedir(), '.cache', 'ms-playwright'))

  for (const dir of dirs) {
    try {
      if (!fs.existsSync(dir)) continue
      const entries = fs
        .readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => entry.name)
      return { dir, entries }
    } catch {
      // 忽略无权限的目录
    }
  }
  return { dir: '', entries: [] }
}
