import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import type { UiCleanup, UiContext, UiDirEntry } from '@sigma-plus/ui'
import plugin from '../src/index.ts'

// 文件树只依赖浏览器 DOM 与宿主桥接；这里用 happy-dom 造一个同形的最小宿主。
const window = new GlobalWindow({ url: 'http://localhost/' })
Object.assign(globalThis, {
  window,
  document: window.document,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLInputElement: window.HTMLInputElement,
  HTMLSelectElement: window.HTMLSelectElement,
  HTMLDetailsElement: window.HTMLDetailsElement,
  KeyboardEvent: window.KeyboardEvent,
})

/** 内存里的假文件系统：路径 → 目录项 / 文件内容。 */
const FILES: Record<string, string> = {
  'README.md': '# Sigma Plus\n项目说明',
  'docs/guide.md': '这里讲的是文件树插件',
  'docs/sigma-notes.md': '与关键字无关的正文',
  'src/app.ts': 'export const fileTree = 1',
  'src/notes.txt': '无关内容',
}

function listDir(path: string): UiDirEntry[] {
  const prefix = path ? `${path.replace(/\\/gu, '/')}/` : ''
  const names = new Map<string, 'file' | 'directory'>()
  for (const full of Object.keys(FILES)) {
    if (!full.startsWith(prefix)) continue
    const rest = full.slice(prefix.length)
    const slash = rest.indexOf('/')
    if (slash < 0) names.set(rest, 'file')
    else names.set(rest.slice(0, slash), 'directory')
  }
  return [...names].map(([name, type]) => ({ name, path: `${prefix}${name}`, type }))
}

function setup() {
  const handlers = new Map<string, Set<(payload: unknown) => void>>()
  const opened: Array<{ path?: string }> = []
  const bus: UiContext['events'] = {
    on(type, handler) {
      const set = handlers.get(type) ?? new Set()
      set.add(handler as (payload: unknown) => void)
      handlers.set(type, set)
      return () => set.delete(handler as (payload: unknown) => void)
    },
    emit(type, payload) {
      if (type === 'file/open') opened.push(payload as { path?: string })
      for (const handler of handlers.get(type) ?? []) handler(payload)
    },
  }
  const context = {
    events: bus,
    bridge: {
      listDir: async (path: string) => listDir(path),
      readFile: async (path: string) => {
        const content = FILES[path]
        if (content === undefined) throw new Error('文件超过预览上限')
        return { path, content, extension: path.split('.').pop() ?? '' }
      },
      workspace: {
        get: async () => ({ path: 'C:/demo' }),
        extras: async () => ({ dirs: [] }),
      },
    },
    addStyle: () => (() => undefined) as UiCleanup,
  } as unknown as UiContext

  const mount = document.createElement('div')
  document.body.append(mount)
  const contribution = plugin.contributions?.[0]
  assert.ok(contribution?.render)
  const dispose = contribution.render(mount, context) as UiCleanup
  const root = mount.querySelector('.ft') as HTMLElement
  return { root, dispose, opened }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => { window.setTimeout(resolve, ms) })

async function search(root: HTMLElement, query: string, mode?: string): Promise<HTMLElement[]> {
  const input = root.querySelector('.ft-search-input') as HTMLInputElement
  const toggle = root.querySelector('.ft-search-toggle') as HTMLButtonElement
  if ((root.querySelector('.ft-search') as HTMLElement).hidden) toggle.click()
  if (mode) {
    const select = root.querySelector('.ft-search-mode') as HTMLSelectElement
    select.value = mode
    select.dispatchEvent(new window.Event('change') as unknown as Event)
  }
  input.value = query
  input.dispatchEvent(new window.Event('input') as unknown as Event)
  await wait(400)
  return [...root.querySelectorAll('.ft-hit')] as HTMLElement[]
}

test('搜索栏默认收起，点「搜索」后展开并隐藏树', () => {
  const { root, dispose } = setup()
  const bar = root.querySelector('.ft-search') as HTMLElement
  const tree = root.querySelector('.ft-tree') as HTMLElement
  assert.equal(bar.hidden, true)
  assert.equal(tree.hidden, false)
  ;(root.querySelector('.ft-search-toggle') as HTMLButtonElement).click()
  assert.equal(bar.hidden, false)
  assert.equal(tree.hidden, true)
  dispose()
})

test('按文件名模糊查找：子序列也能命中', async () => {
  const { root, dispose } = setup()
  // g-u-d-e 是 guide 的子序列，顺序一致即可命中。
  const hits = await search(root, 'gude', 'name')
  assert.equal(hits.length, 1)
  assert.ok(hits[0]?.textContent?.includes('guide.md'))
  dispose()
})

test('按文件内容查找：显示匹配行并高亮关键字', async () => {
  const { root, dispose } = setup()
  const hits = await search(root, '文件树', 'content')
  assert.equal(hits.length, 1)
  const line = hits[0]?.querySelector('.ft-hit-text')
  assert.ok(line?.textContent?.includes('文件树'))
  assert.ok(line?.querySelector('mark'))
  dispose()
})

test('名称+内容混合：名称命中的排在前面', async () => {
  const { root, dispose } = setup()
  const hits = await search(root, 'sigma')
  const names = hits.map((hit) => hit.querySelector('.ft-hit-name')?.textContent ?? '')
  // README.md 内容里含 Sigma，sigma-notes.md 是名称命中，应排在前面。
  assert.equal(names[0], 'sigma-notes.md')
  assert.ok(names.includes('README.md'))
  dispose()
})

test('点击结果会通知预览区打开该文件', async () => {
  const { root, dispose, opened } = setup()
  const hits = await search(root, 'README')
  assert.equal(hits.length, 1)
  hits[0]?.click()
  assert.equal(opened.at(-1)?.path, 'README.md')
  dispose()
})

test('没有匹配时给出空状态而不是报错', async () => {
  const { root, dispose } = setup()
  const hits = await search(root, 'zzz-not-exist')
  assert.equal(hits.length, 0)
  assert.ok(root.querySelector('.ft-empty'))
  dispose()
})

test('清空关键字后结果列表被清空', async () => {
  const { root, dispose } = setup()
  await search(root, 'README')
  const input = root.querySelector('.ft-search-input') as HTMLInputElement
  input.value = ''
  input.dispatchEvent(new window.Event('input') as unknown as Event)
  await wait(400)
  assert.equal(root.querySelectorAll('.ft-hit').length, 0)
  dispose()
})

test('收起搜索后恢复文件树并清理结果', async () => {
  const { root, dispose } = setup()
  await search(root, 'README')
  ;(root.querySelector('.ft-search-toggle') as HTMLButtonElement).click()
  assert.equal((root.querySelector('.ft-tree') as HTMLElement).hidden, false)
  assert.equal((root.querySelector('.ft-search') as HTMLElement).hidden, true)
  assert.equal(root.querySelectorAll('.ft-hit').length, 0)
  dispose()
})

test('输入法组合期间不触发搜索，上屏后才搜', async () => {
  const { root, dispose } = setup()
  const input = root.querySelector('.ft-search-input') as HTMLInputElement
  ;(root.querySelector('.ft-search-toggle') as HTMLButtonElement).click()

  input.dispatchEvent(new window.Event('compositionstart') as unknown as Event)
  input.value = '文件'
  input.dispatchEvent(new window.Event('input') as unknown as Event)
  await wait(400)
  // 组合中：不能重排结果区，否则候选窗与插入点会错位。
  assert.equal(root.querySelectorAll('.ft-hit').length, 0)

  input.dispatchEvent(new window.Event('compositionend') as unknown as Event)
  await wait(400)
  assert.ok(root.querySelectorAll('.ft-hit').length > 0)
  dispose()
})

test('进度与计数不放在搜索行里，输入框宽度恒定', async () => {
  const { root, dispose } = setup()
  await search(root, 'sigma')
  const bar = root.querySelector('.ft-search') as HTMLElement
  // 搜索行只应有输入框与范围下拉；计数在结果区顶部。
  assert.equal(bar.querySelectorAll('.ft-results-info').length, 0)
  assert.ok(root.querySelector('.ft-results-info'))
  assert.ok(root.querySelector('.ft-results-info')?.textContent?.includes('个文件'))
  dispose()
})
