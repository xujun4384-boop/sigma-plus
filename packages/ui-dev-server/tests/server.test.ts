import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { createUiDevServer } from '../src/index.ts'

test('UI 宿主返回带插槽的页面，并能打包 UI 插件与运行时', async () => {
  const server = await createUiDevServer({
    root: process.cwd(),
    profilePath: join(process.cwd(), 'profiles', 'ui.json'),
    port: 0,
  })

  try {
    const html = await (await fetch(server.url)).text()
    assert.match(html, /id="ui-root"/u)
    assert.match(html, /ui-layout-default/u)
    assert.match(html, /ui-settings/u)
    assert.match(html, /ui-chat/u)

    const plugin = await (await fetch(`${server.url}/plugins/ui-chat.js`)).text()
    assert.ok(plugin.length > 100, '插件应被打包成浏览器可执行代码')
    assert.match(plugin, /chat\.main/u)

    const runtime = await (await fetch(`${server.url}/runtime.js`)).text()
    assert.ok(runtime.length > 1000, '运行时 bundle 不应为空')
    assert.match(runtime, /SlotRegistry/u)
  } finally {
    await server.close()
  }
})
