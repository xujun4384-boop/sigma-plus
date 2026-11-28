import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import type { UiCleanup, UiContext } from '@sigma-plus/ui'
import plugin from '../src/index.ts'

const window = new GlobalWindow({ url: 'http://localhost/' })
Object.assign(globalThis, {
  document: window.document,
  HTMLElement: window.HTMLElement,
  HTMLButtonElement: window.HTMLButtonElement,
  HTMLInputElement: window.HTMLInputElement,
  KeyboardEvent: window.KeyboardEvent,
})

const STATUS = {
  root: 'C:\\Users\\me\\.sigma-plus\\personal-knowledge',
  documentCount: 1,
  chunkCount: 3,
  documents: [{ id: 'doc-1', title: '我的偏好.md', chunkCount: 3, format: 'markdown', warnings: [] }],
  embedding: { configured: true, baseUrl: 'http://127.0.0.1:11434/v1', model: 'bge-m3', credentialConfigured: false },
  index: { dimension: 1024, vectors: 3 },
  parserAvailable: true,
}

function setup(options: { calls: Array<{ operation: string; payload?: unknown }>; files?: string[]; status?: unknown }) {
  const context = {
    events: { on: () => () => undefined, emit: () => undefined },
    addStyle: () => (() => undefined) as UiCleanup,
    bridge: {
      selectFiles: async () => options.files ?? [],
      invokePlugin: async (pluginId: string, operation: string, payload?: unknown) => {
        assert.equal(pluginId, 'personal-knowledge')
        options.calls.push({ operation, payload })
        if (operation === 'status') return options.status ?? STATUS
        if (operation === 'search') return { hits: [{ documentTitle: '我的偏好.md', text: '先讨论再修改', location: { heading: '工作习惯' } }] }
        if (operation === 'import') return { documents: [] }
        return {}
      },
    },
  } as unknown as UiContext
  const contribution = plugin.contributions?.[0]
  assert.ok(contribution)
  assert.equal(contribution.slot, 'files', '知识库应挂在右侧栏，不占用设置页')
  assert.equal(contribution.title, '知识库')
  const mount = document.createElement('div')
  const dispose = contribution.render(mount, context) as UiCleanup
  return { mount, dispose }
}

const flush = async (): Promise<void> => { await new Promise(resolve => setTimeout(resolve, 0)) }

test('右侧栏面板展示全局资料列表与索引状态', async () => {
  const { mount, dispose } = setup({ calls: [] })
  await flush()
  const text = mount.textContent ?? ''
  assert.match(text, /我的偏好\.md/u)
  assert.match(text, /3 个知识片段/u)
  assert.match(text, /1024 维向量/u)
  assert.match(text, /personal-knowledge/u)
  assert.match(text, /Office 解析：可用/u)
  dispose()
})

test('导入按钮走文件选择并调用导入，不直接读全局目录', async () => {
  const calls: Array<{ operation: string; payload?: unknown }> = []
  const { mount, dispose } = setup({ calls, files: ['C:\\docs\\风格.pptx'] })
  await flush()
  const importButton = [...mount.querySelectorAll('button')].find(item => item.textContent === '选择并导入文件')
  assert.ok(importButton)
  importButton.click()
  await flush()
  const call = calls.find(item => item.operation === 'import')
  assert.deepEqual(call?.payload, { paths: ['C:\\docs\\风格.pptx'] })
  dispose()
})

test('保存向量配置时不回显密钥，并提示重启', async () => {
  const calls: Array<{ operation: string; payload?: unknown }> = []
  const { mount, dispose } = setup({ calls })
  await flush()
  const inputs = mount.querySelectorAll('input')
  ;(inputs[3] as HTMLInputElement).value = 'secret-key'
  const save = [...mount.querySelectorAll('button')].find(item => item.textContent === '保存向量配置')
  assert.ok(save)
  save.click()
  await flush()
  const call = calls.find(item => item.operation === 'configure')
  assert.equal((call?.payload as { apiKey?: string }).apiKey, 'secret-key')
  assert.equal((mount.querySelectorAll('input')[3] as HTMLInputElement).value, '', '保存后应清空密钥输入')
  assert.match(mount.textContent ?? '', /热重启/u)
  dispose()
})

test('检索失败时显示可读错误而不是静默失败', async () => {
  const context = {
    events: { on: () => () => undefined, emit: () => undefined },
    addStyle: () => (() => undefined) as UiCleanup,
    bridge: {
      selectFiles: async () => [],
      invokePlugin: async (_pluginId: string, operation: string) => {
        if (operation === 'status') return STATUS
        throw new Error('知识库尚无可用向量索引')
      },
    },
  } as unknown as UiContext
  const contribution = plugin.contributions?.[0]
  assert.ok(contribution)
  const mount = document.createElement('div')
  const dispose = contribution.render(mount, context) as UiCleanup
  await flush()
  const search = [...mount.querySelectorAll('button')].find(item => item.textContent === '检索')
  assert.ok(search)
  search.click()
  await flush()
  assert.match(mount.textContent ?? '', /尚无可用向量索引/u)
  dispose()
})
