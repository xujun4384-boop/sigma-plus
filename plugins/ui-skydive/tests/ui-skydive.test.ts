import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import type { UiContext } from '@sigma-plus/ui'
import plugin from '../src/index.ts'

const window = new GlobalWindow({ url: 'http://localhost/' })
Object.assign(globalThis, {
  document: window.document,
  HTMLElement: window.HTMLElement,
})

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

test('顶栏 Skydive 按钮打开控制页，进入模式隐藏到托盘，关闭悬浮条后自动恢复', async () => {
  const emitted: Array<{ type: string; payload: unknown }> = []
  let state = 'stopped'
  let entered = 0
  let hid = 0
  let shown = 0
  const context = {
    events: {
      on: () => () => undefined,
      emit: (type: string, payload: unknown) => { emitted.push({ type, payload }) },
    },
    addStyle: () => () => undefined,
    bridge: {
      invokePlugin: async (id: string, operation: string) => {
        assert.equal(id, 'skydive')
        if (operation === 'status') {
          return {
            enabled: true,
            state,
            port: 8790,
            env: { ok: true, installDir: 'C:/MiniSkydive', issues: [] },
            model: { provider: 'deepseek', model: 'deepseek-flash' },
          }
        }
        if (operation === 'enterMode') {
          entered += 1
          state = 'running'
          return { state }
        }
        if (operation === 'leaveMode') {
          state = 'stopped'
          return { state }
        }
        if (operation === 'setModel') return { ok: true }
        if (operation === 'listAudioDevices') {
          return {
            ok: true,
            devices: [
              { index: 1, name: '虚拟声卡', isDefault: true },
              { index: 3, name: '麦克风阵列', isDefault: false },
            ],
          }
        }
        if (operation === 'setAudioDevice') return { ok: true, restartRequired: false }
        return {}
      },
      listModels: async () => [
        { provider: 'deepseek', providerName: 'DeepSeek', id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash' },
      ],
      windowControl: {
        hideToTray: async () => { hid += 1 },
        showFromTray: async () => { shown += 1 },
      },
      openExternal: async () => undefined,
    },
  } as unknown as UiContext

  const mount = document.createElement('div')
  document.body.append(mount)
  const contribution = plugin.contributions?.[0]
  assert.ok(contribution)
  const dispose = contribution.render(mount, context) as () => void
  let cleanup: (() => void) | undefined
  try {
    await flush()
    const button = mount.querySelector<HTMLButtonElement>('.sk-btn')
    assert.ok(button)
    assert.equal(button.dataset.state, 'stopped')

    button.click()
    const preview = emitted.find((item) => item.type === 'preview/view')
    assert.ok(preview, '点击按钮应打开 Skydive 预览标签')
    const view = preview.payload as { id?: string; render?: (container: HTMLElement) => () => void }
    assert.equal(view.id, 'skydive')
    assert.ok(typeof view.render === 'function')
    const container = document.createElement('div')
    document.body.append(container)
    cleanup = view.render!(container)

    await flush()
    const primary = container.querySelector<HTMLButtonElement>('.skp-primary')
    assert.ok(primary)
    assert.match(primary.textContent ?? '', /进入 Skydive 模式/u)
    assert.match(container.textContent ?? '', /DeepSeek V4\.1 Flash/u)

    primary.click()
    await flush()
    await flush()
    assert.equal(entered, 1)
    assert.equal(hid, 1)
    assert.equal(state, 'running')

    // 用户关掉悬浮条：后台状态回到 stopped，顶栏轮询应自动把 Sigma 窗口叫回来。
    state = 'stopped'
    await new Promise((resolve) => setTimeout(resolve, 1700))
    assert.equal(shown, 1)
  } finally {
    cleanup?.()
    dispose()
    mount.remove()
  }
})
