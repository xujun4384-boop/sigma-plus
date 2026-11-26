import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import type { UiCleanup, UiContext } from '@sigma-plus/ui'
import plugin from '../src/index.ts'

// 该 UI 插件只依赖浏览器 DOM；用与宿主相同的 document/事件模型做轻量回归。
const window = new GlobalWindow({ url: 'http://localhost/' })
Object.assign(globalThis, {
  document: window.document,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLDivElement: window.HTMLDivElement,
  KeyboardEvent: window.KeyboardEvent,
})

/** 构造最小的 UI 宿主：事件、按钮容器与文件选择器与真实契约同形。 */
function setup(selectFiles?: () => Promise<string[]>) {
  const events = new Map<string, Set<(payload: unknown) => void>>()
  const bus: UiContext['events'] = {
    on(type, handler) {
      const handlers = events.get(type) ?? new Set()
      handlers.add(handler as (payload: unknown) => void)
      events.set(type, handlers)
      return () => handlers.delete(handler as (payload: unknown) => void)
    },
    emit(type, payload) {
      for (const handler of events.get(type) ?? []) handler(payload)
    },
  }
  const added: Array<File | string> = []
  const context = {
    events: bus,
    bridge: { selectFiles },
    addStyle: () => (() => undefined) as UiCleanup,
  } as unknown as UiContext
  const contribution = plugin.contributions?.[0]
  assert.ok(contribution?.render)
  const dispose = contribution.render(document.createElement('div'), context) as UiCleanup
  const container = document.createElement('div')
  bus.emit('chat/composer/ready', {
    container,
    addFiles: (files: Array<File | string>) => added.push(...files),
  })
  return { container, bus, added, dispose }
}

test('加号菜单通过输入区契约添加文件，插件不自行发送', async () => {
  const { container, added, dispose } = setup(async () => ['C:\\docs\\报告.pdf'])
  const button = container.querySelector('.at-button') as HTMLButtonElement
  const menu = container.querySelector('.at-menu') as HTMLDivElement
  assert.ok(button)
  assert.equal(menu.hidden, true)

  button.click()
  assert.equal(menu.hidden, false)
  const options = menu.querySelectorAll('.at-option')
  assert.equal(options.length, 2)
  ;(options[0] as HTMLButtonElement).click()
  await Promise.resolve()
  assert.deepEqual(added, ['C:\\docs\\报告.pdf'])
  assert.equal(menu.hidden, true)

  button.click()
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  assert.equal(menu.hidden, true)
  dispose()
})

test('宿主没有文件选择器时不报未定义错误', () => {
  const { container, added, dispose } = setup()
  ;(container.querySelector('.at-button') as HTMLButtonElement).click()
  ;(container.querySelector('.at-option') as HTMLButtonElement).click()
  assert.deepEqual(added, [])
  assert.match((container.querySelector('.at-button') as HTMLButtonElement).title, /不支持/u)
  dispose()
})
