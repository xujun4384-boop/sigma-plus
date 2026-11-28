import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import type { UiContext } from '@sigma-plus/ui'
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

const TOOLS = [
  { name: 'read', description: '读文件' },
  { name: 'write', description: '写文件' },
]
const MODELS = [{
  provider: 'deepseek',
  providerName: 'DeepSeek',
  id: 'deepseek-chat',
  name: 'DeepSeek Chat',
  reasoningEfforts: ['off', 'high'],
}]

interface AgentShape {
  id: string
  name?: string
  description?: string
  tools?: string[]
  provider?: string
  model?: string
}

const STATE: { agents: AgentShape[]; defaultAgent?: string } = {
  agents: [{
    id: 'reviewer',
    name: '代码审查',
    description: '只审查改动',
    tools: ['read'],
    provider: 'deepseek',
    model: 'deepseek-chat',
  }],
  defaultAgent: 'reviewer',
}

interface Call {
  operation: string
  payload?: unknown
}

function setup(options: {
  state?: unknown
  calls?: Call[]
  failState?: string
} = {}) {
  const calls = options.calls ?? []
  const context = {
    events: { on: () => () => undefined, emit: () => undefined },
    addStyle: () => () => undefined,
    bridge: {
      listTools: async () => TOOLS,
      listModels: async () => MODELS,
      invokePlugin: async (pluginId: string, operation: string, payload?: unknown) => {
        assert.equal(pluginId, 'agent-presets')
        calls.push({ operation, payload })
        if (operation === 'state') {
          if (options.failState) throw new Error(options.failState)
          return options.state ?? { agents: [] }
        }
        return payload ?? { agents: [] }
      },
    },
  } as unknown as UiContext
  const page = plugin.settingsPages?.[0]
  assert.ok(page)
  const mount = document.createElement('div')
  const dispose = page.render(mount, context) as () => void
  return { mount, dispose, calls }
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function setInput(element: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  element.value = value
  element.dispatchEvent(new window.Event('input') as unknown as Event)
}

test('设置页列出预置智能体与默认项', async () => {
  const { mount, dispose } = setup({ state: STATE })
  await flush()

  const text = mount.textContent ?? ''
  assert.match(text, /代码审查/u)
  assert.match(text, /reviewer/u)
  assert.match(text, /只审查改动/u)
  assert.match(text, /默认/u)

  const select = mount.querySelector('select') as HTMLSelectElement
  assert.equal(select.value, 'reviewer')
  dispose()
})

test('新建智能体时把身份、工具白名单与模型整份提交', async () => {
  const calls: Call[] = []
  const { mount, dispose } = setup({ calls })
  await flush()

  const create = [...mount.querySelectorAll('button')].find((item) => item.textContent === '新建智能体')
  assert.ok(create)
  create.click()

  const id = mount.querySelector('input[placeholder="如 reviewer"]') as HTMLInputElement
  assert.ok(id, '应有 id 输入框')
  setInput(id, 'reviewer')
  const name = mount.querySelector('input[placeholder="如 代码审查"]') as HTMLInputElement
  setInput(name, '代码审查')
  const system = mount.querySelector('textarea') as HTMLTextAreaElement
  setInput(system, '你只审查，不改文件。')

  const chip = [...mount.querySelectorAll('button')].find((item) => item.textContent === 'read')
  assert.ok(chip, '应能选择已注册工具')
  chip.click()

  const save = [...mount.querySelectorAll('button')].find((item) => item.textContent === '保存')
  assert.ok(save)
  save.click()
  await flush()

  const call = calls.find((item) => item.operation === 'save')
  assert.ok(call)
  const payload = call.payload as { agents: Array<Record<string, unknown>> }
  assert.equal(payload.agents.length, 1)
  assert.equal(payload.agents[0]?.id, 'reviewer')
  assert.equal(payload.agents[0]?.name, '代码审查')
  assert.equal(payload.agents[0]?.system, '你只审查，不改文件。')
  assert.deepEqual(payload.agents[0]?.tools, ['read'])
  assert.equal((payload as { defaultAgent?: string }).defaultAgent, undefined)
  dispose()
})

test('删除需要二次确认，并同时清掉指向它的默认项', async () => {
  const calls: Call[] = []
  const { mount, dispose } = setup({
    calls,
    state: {
      agents: STATE.agents.concat([{ id: 'planner', name: '计划' }]),
      defaultAgent: 'reviewer',
    },
  })
  await flush()

  const remove = [...mount.querySelectorAll('button')].find((item) => item.textContent === '删除')
  assert.ok(remove)
  remove.click()

  const confirm = [...mount.querySelectorAll('button')].find((item) => item.textContent === '确认删除')
  assert.ok(confirm, '首次点击后应进入二次确认')
  confirm.click()
  await flush()

  const call = calls.find((item) => item.operation === 'save')
  assert.ok(call)
  const payload = call.payload as { agents: Array<{ id: string }>; defaultAgent?: string }
  assert.deepEqual(payload.agents.map((agent) => agent.id), ['planner'])
  assert.equal(payload.defaultAgent, undefined)
  dispose()
})

test('读取失败时显示可读错误', async () => {
  const { mount, dispose } = setup({ failState: '智能体服务未就绪' })
  await flush()
  assert.match(mount.textContent ?? '', /智能体服务未就绪/u)
  dispose()
})
