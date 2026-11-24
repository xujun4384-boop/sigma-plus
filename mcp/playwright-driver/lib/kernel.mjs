// 浏览器内核发现：Playwright 版本与本地缓存版本经常对不上
// 这时直接指定已存在的 chrome 可执行文件，避免要求用户重新下载
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const EXE_CANDIDATES = ['chrome-win64/chrome.exe', 'chrome-win/chrome.exe', 'chrome-linux64/chrome', 'chrome-linux/chrome']

function cacheDirs() {
  const dirs = []
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) dirs.push(process.env.PLAYWRIGHT_BROWSERS_PATH)
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    dirs.push(path.join(process.env.LOCALAPPDATA, 'ms-playwright'))
  }
  dirs.push(path.join(os.homedir(), '.cache', 'ms-playwright'))
  return dirs.filter((dir) => {
    try {
      return fs.existsSync(dir)
    } catch {
      return false
    }
  })
}

function versionScore(name) {
  const match = String(name).match(/(\d+)/)
  return match ? Number(match[1]) : 0
}

export function findBrowserExecutable() {
  const found = []
  for (const root of cacheDirs()) {
    let entries = []
    try {
      entries = fs.readdirSync(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (!/^chromium-\d+$/.test(entry.name)) continue
      const base = path.join(root, entry.name)
      for (const rel of EXE_CANDIDATES) {
        const exe = path.join(base, rel)
        if (fs.existsSync(exe)) {
          found.push({ executablePath: exe, dir: base, name: entry.name, score: versionScore(entry.name) })
          break
        }
      }
    }
  }
  if (!found.length) return null
  found.sort((a, b) => b.score - a.score)
  return found[0]
}

export function isMissingBrowserError(error) {
  const message = String((error && error.message) || '')
  return /Executable doesn't exist/i.test(message) || /download new browsers/i.test(message)
}
