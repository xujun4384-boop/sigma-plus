import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import type { UiContext, UiPluginDescriptor } from '@sigma-plus/ui'
import plugin from '../src/index.ts'

const window = new GlobalWindow({ url: 'http://localhost/' })
Object.assign(globalThis, {
  document: window.document,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLSelectElement: window.HTMLSelectElement,
  HTMLTextAreaElement: window.HTMLTextAreaElement,
  Event: window.Event,
})

const PLUGINS: UiPluginDescriptor[] = [
  { id: 'ui-chat', name: '聊天', version: '0.1.0', kind: 'ui', runtime: 'browser', source: 'ui', enabled: true, description: '聊天界面' },
  { id: 'ui-file-tree', name: '文件树', version: '0.1.0', kind: 'ui', runtime: 'browser', source: 'ui', enabled: true, description: '文件树面板' },
  { id: 'tool-fs', name: '文件系统', version: '0.1.0', kind: 'tool', runtime: 'node', source: 'kernel', enabled: true, description: '读写文件' },
  { id: 'tool-shell', name: '终端命令', version: '0.1.0', kind: 'tool', runtime: 'node', source: 'kernel', enabled: true, description: '执行 shell' },
  { id: 'deepseek', name: 'DeepSeek', version: '0.1.0', kind: 'provider', runtime: 'node', source: 'kernel', enabled: true, description: 'DeepSeek 模型' },
] as unknown as UiPluginDescriptor[]

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function setup(): { root: HTMLElement; dispose: () => void } {
  const context = {
    addStyle: () => () => undefined,
    events: { on: () => () => undefined, emit: () => undefined },
    settingsPages: [],
    log: () => undefined,
    plugins: {
      list: async () => PLUGINS,
      setEnabled: async () => ({ restarted: false }),
      setConfig: async () => ({ restarted: false }),
    },
    ui: {
      getThemeMode: () => 'dark',
      setThemeMode: () => undefined,
      listLayouts: () => [],
      getActiveLayoutId: () => null,
      setActiveLayout: async () => undefined,
      getLayoutState: async () => ({}),
      setLayoutState: async () => undefined,
      getWatchWorkspace: async () => false,
      setWatchWorkspace: async () => undefined,
      onChange: () => () => undefined,
    },
    theme: 'dark',
    setTheme: () => undefined,
  } as unknown as UiContext

  const contribution = plugin.contributions![0]!
  const mount = document.createElement('div')
  const dispose = contribution.render!(mount, context) as unknown as () => void
  return { root: mount, dispose }
}

async function openPlugins(root: HTMLElement): Promise<void> {
  const hamburger = root.querySelector('.settings-hamburger') as HTMLElement
  assert.ok(hamburger, '应有设置入口按钮')
  hamburger.click()
  await flush()
  const tab = document.querySelector('[data-settings-page="plugins"]') as HTMLElement
  assert.ok(tab, '应有「插件」页签')
  tab.click()
  await flush()
  await flush()
}

// 模块级状态（抽屉 DOM、当前页）在测试间共享，放在一个用例里串行验证。
test('插件页：搜索过滤、分组折叠与空状态', async () => {
  const { root, dispose } = setup()
  await openPlugins(root)

  // 1) 搜索框与分组
  const search = document.querySelector('.settings-search') as HTMLInputElement
  assert.ok(search, '应有搜索框')
  const heads = [...document.querySelectorAll('.settings-section-head')]
  assert.ok(heads.length >= 3, '应至少有界面/工具/服务三个分组')
  for (const section of document.querySelectorAll('.settings-section')) {
    assert.equal((section as HTMLElement).dataset.collapsed, 'false', '默认应全部展开')
  }
  assert.equal(document.querySelectorAll('.settings-plugin-row').length, PLUGINS.length)

  // 2) 折叠第一个分组
  const firstHead = document.querySelector('.settings-section-head') as HTMLElement
  firstHead.click()
  await flush()
  const firstSection = document.querySelector('.settings-section') as HTMLElement
  assert.equal(firstSection.dataset.collapsed, 'true', '点击分组标题应折叠')
  firstHead.click()
  await flush()
  assert.equal(firstSection.dataset.collapsed, 'false', '再次点击应展开')

  // 3) 搜索「文件」：命中文件树 + 文件系统，隐藏无命中的「服务」分组
  search.value = '文件'
  search.dispatchEvent(new window.Event('input') as unknown as Event)
  await flush()
  const visibleRows = [...document.querySelectorAll('.settings-plugin-row')]
  assert.equal(visibleRows.length, 2, '「文件」应命中文件树与文件系统')
  const text = visibleRows.map((row) => row.textContent ?? '').join(' | ')
  assert.match(text, /文件树/u)
  assert.match(text, /文件系统/u)
  const headTexts = [...document.querySelectorAll('.settings-section-head')].map((h) => h.textContent ?? '')
  assert.ok(!headTexts.some((h) => h.includes('服务')), '无命中的分组应隐藏')

  // 4) 折叠状态下搜索会强制展开命中项
  search.value = '文件'
  search.dispatchEvent(new window.Event('input') as unknown as Event)
  await flush()
  const sectionsNow = [...document.querySelectorAll('.settings-section')] as HTMLElement[]
  assert.ok(sectionsNow.every((s) => s.dataset.collapsed === 'false'), '搜索时分组应强制展开')

  // 5) 无结果空状态
  search.value = '不存在的插件xyz'
  search.dispatchEvent(new window.Event('input') as unknown as Event)
  await flush()
  assert.equal(document.querySelectorAll('.settings-plugin-row').length, 0)
  const empty = document.querySelector('.settings-section-empty')
  assert.ok(empty)
  assert.match(empty!.textContent ?? '', /没有匹配/u)

  // 6) 清空搜索回到完整列表
  search.value = ''
  search.dispatchEvent(new window.Event('input') as unknown as Event)
  await flush()
  assert.equal(document.querySelectorAll('.settings-plugin-row').length, PLUGINS.length)

  dispose()
})
