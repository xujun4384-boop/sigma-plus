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

const PRESETS = {
  agents: [
    { id: 'enterprise-search', name: '企业信息查询Agent' },
    { id: 'search-expert', name: '搜索专家Agent' },
  ],
}

interface Harness {
  mount: HTMLElement
  emit: (type: string, data: unknown) => void
  dispose: () => void
}

function setup(options: { presets?: unknown; failPresets?: boolean } = {}): Harness {
  const handlers = new Map<string, (payload: unknown) => void>()
  const context = {
    events: {
      on: (type: string, handler: (payload: unknown) => void) => {
        handlers.set(type, handler)
        return () => handlers.delete(type)
      },
      emit: () => undefined,
    },
    addStyle: () => () => undefined,
    bridge: {
      invokePlugin: async (pluginId: string, operation: string) => {
        assert.equal(pluginId, 'agent-presets')
        assert.equal(operation, 'state')
        if (options.failPresets) throw new Error('插件未安装')
        return options.presets ?? { agents: [] }
      },
    },
  } as unknown as UiContext
  const contribution = plugin.contributions?.[0]
  assert.ok(contribution)
  const mount = document.createElement('div')
  const dispose = contribution.render(mount, context) as () => void
  return {
    mount,
    emit: (type, data) => handlers.get(type)?.(data),
    dispose,
  }
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function row(mount: HTMLElement, callId: string): HTMLElement {
  const container = document.createElement('div')
  mount.append(container)
  return container
}

test('使用预置智能体的子任务显示身份标签，整批同一智能体时标题写名字', async () => {
  const { mount, emit, dispose } = setup({ presets: PRESETS })
  await flush()

  const container = row(mount, 'call-1')
  emit('chat/tool/row', { callId: 'call-1', name: 'subagent', container })
  emit('chat/agent/stream', {
    type: 'subagent/batch-start',
    data: {
      callId: 'call-1',
      depth: 1,
      tasks: [{ index: 0, label: '核查股东背景', agent: 'enterprise-search' }],
    },
  })
  emit('chat/agent/stream', {
    type: 'subagent/start',
    data: { callId: 'call-1', index: 0, label: '核查股东背景', sessionId: 'child-1', agent: 'enterprise-search' },
  })

  const chip = container.querySelector('.sa-agent-chip')
  assert.ok(chip, '任务卡应显示智能体标签')
  assert.equal(chip.textContent, '企业信息查询Agent')
  assert.equal(chip.getAttribute('title'), 'enterprise-search')

  const title = container.querySelector('.sa-title')
  assert.equal(title?.textContent, '智能体 · 企业信息查询Agent')
  const batch = container.querySelector('.sa-batch')
  assert.equal(batch?.getAttribute('data-preset'), 'true')
  dispose()
})

test('普通子代理保持原有标题，不显示智能体标签', async () => {
  const { mount, emit, dispose } = setup({ presets: PRESETS })
  await flush()

  const container = row(mount, 'call-2')
  emit('chat/tool/row', { callId: 'call-2', name: 'subagent', container })
  emit('chat/agent/stream', {
    type: 'subagent/batch-start',
    data: { callId: 'call-2', depth: 1, tasks: [{ index: 0, label: '统计文件数' }] },
  })

  assert.equal(container.querySelector('.sa-agent-chip'), null)
  assert.equal(container.querySelector('.sa-title')?.textContent, '子代理')
  assert.equal(container.querySelector('.sa-batch')?.getAttribute('data-preset'), null)
  dispose()
})

test('混用多个智能体时标题显示数量，每个任务各自带标签', async () => {
  const { mount, emit, dispose } = setup({ presets: PRESETS })
  await flush()

  const container = row(mount, 'call-3')
  emit('chat/tool/row', { callId: 'call-3', name: 'subagent', container })
  emit('chat/agent/stream', {
    type: 'subagent/batch-start',
    data: {
      callId: 'call-3',
      depth: 1,
      tasks: [
        { index: 0, label: '查企业', agent: 'enterprise-search' },
        { index: 1, label: '查网页', agent: 'search-expert' },
      ],
    },
  })

  const chips = [...container.querySelectorAll('.sa-agent-chip')].map((item) => item.textContent)
  assert.deepEqual(chips, ['企业信息查询Agent', '搜索专家Agent'])
  assert.equal(container.querySelector('.sa-title')?.textContent, '子代理 · 2 种智能体')
  dispose()
})

test('历史回放按结果里的 agent 重建标签', async () => {
  const { mount, emit, dispose } = setup({ presets: PRESETS })
  await flush()

  const container = row(mount, 'call-4')
  emit('chat/tool/row', { callId: 'call-4', name: 'subagent', container })
  emit('chat/tool/result', {
    callId: 'call-4',
    name: 'subagent',
    data: {
      subagentBatch: [{
        index: 0,
        label: '查询酷跃企业管理公司',
        sessionId: '',
        agent: 'enterprise-search',
        ok: true,
        stopReason: 'complete',
      }],
    },
  })
  await flush()

  assert.equal(container.querySelector('.sa-agent-chip')?.textContent, '企业信息查询Agent')
  assert.equal(container.querySelector('.sa-title')?.textContent, '智能体 · 企业信息查询Agent')
  dispose()
})

test('读不到智能体配置时退回 id 显示，不影响过程展示', async () => {
  const { mount, emit, dispose } = setup({ failPresets: true })
  await flush()

  const container = row(mount, 'call-5')
  emit('chat/tool/row', { callId: 'call-5', name: 'subagent', container })
  emit('chat/agent/stream', {
    type: 'subagent/batch-start',
    data: {
      callId: 'call-5',
      depth: 1,
      tasks: [{ index: 0, label: '查企业', agent: 'enterprise-search' }],
    },
  })

  assert.equal(container.querySelector('.sa-agent-chip')?.textContent, 'enterprise-search')
  assert.equal(container.querySelector('.sa-title')?.textContent, '智能体 · enterprise-search')
  dispose()
})
