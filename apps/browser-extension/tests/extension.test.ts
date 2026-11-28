import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

/**
 * 浏览器扩展是静态资产，没有可执行入口；这里守住三件容易漂移的事：
 * 清单结构、与 MCP 服务端的地址一致、以及 SKILL 指引依赖的动作仍然存在。
 */

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (name: string): string => readFileSync(join(root, name), 'utf8')

test('manifest 是合法的 MV3 扩展，且不依赖侧边面板', () => {
  const manifest = JSON.parse(read('manifest.json')) as {
    manifest_version?: number
    permissions?: string[]
    host_permissions?: string[]
    side_panel?: unknown
    action?: { default_popup?: string }
  }
  assert.equal(manifest.manifest_version, 3)
  assert.ok(manifest.permissions?.includes('debugger'), 'CDP 点击与截图需要 debugger 权限')
  assert.ok(
    manifest.host_permissions?.some((item) => item.startsWith('ws://127.0.0.1')),
    '应允许连接本机 WebSocket',
  )
  assert.equal(manifest.side_panel, undefined, 'Plus 没有侧边面板后端，不应注册 side_panel')
  assert.ok(!manifest.permissions?.includes('sidePanel'))
  assert.equal(manifest.action?.default_popup, 'popup.html')
})

test('background 的默认地址与 network-bridge MCP 的端口一致', () => {
  const background = read('background.js')
  const url = /DEFAULT_WS_URL\s*=\s*'([^']+)'/u.exec(background)?.[1]
  assert.ok(url, 'background.js 应声明默认 WebSocket 地址')

  const mcp = readFileSync(join(root, '..', '..', 'mcp', 'network-bridge', 'index.mjs'), 'utf8')
  const port = /NETWORK_BRIDGE_PORT\s*\|\|\s*(\d+)/u.exec(mcp)?.[1]
  assert.ok(port, 'network-bridge 应声明默认端口')
  assert.ok(url.endsWith(`:${port}/ws/browser`), `扩展地址（${url}）应与 MCP 端口 ${port} 一致`)
})

test('content script 覆盖 SKILL 指引依赖的关键动作', () => {
  const content = read('content.js')
  for (const action of ['snapshot', 'smart_click', 'fill', 'get_page_text', 'click', 'hover']) {
    assert.match(content, new RegExp(`${action}\\s*:`, 'u'), `content script 应实现 ${action}`)
  }
})
