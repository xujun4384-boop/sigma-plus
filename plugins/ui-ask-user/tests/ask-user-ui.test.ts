import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import type { UiContext, UiQuestionRequest } from '@sigma-plus/ui'
import plugin from '../src/index.ts'

const window = new GlobalWindow({ url: 'http://localhost/' })
Object.assign(globalThis, {
  document: window.document,
  HTMLElement: window.HTMLElement,
})

interface Harness {
  mount: HTMLElement
  emit: (type: string, data: unknown) => void
  request: (request: UiQuestionRequest) => void
  pending: UiQuestionRequest[]
  dispose: () => void
}

function setup(): Harness {
  const handlers = new Map<string, (payload: unknown) => void>()
  const requestHandlers: Array<(request: UiQuestionRequest) => void> = []
  const pending: UiQuestionRequest[] = []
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
      getLastSessionId: async () => null,
      questions: {
        pending: async () => pending,
        answer: async () => undefined,
        onRequest: (handler: (request: UiQuestionRequest) => void) => {
          requestHandlers.push(handler)
          return () => undefined
        },
        onSettled: () => () => undefined,
      },
    },
  } as unknown as UiContext
  const contribution = plugin.contributions?.[0]
  assert.ok(contribution)
  const mount = document.createElement('div')
  document.body.append(mount)
  const dispose = contribution.render(mount, context) as () => void
  return {
    mount,
    emit: (type, data) => handlers.get(type)?.(data),
    request: (request) => {
      for (const handler of requestHandlers) handler(request)
    },
    pending,
    dispose,
  }
}

const flush = async (): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, 0))
}

function operatorRequest(): UiQuestionRequest {
  return {
    id: 'req-1',
    sessionId: 'app-demo',
    createdAt: new Date().toISOString(),
    questions: [
      {
        id: 'visibility',
        question: '可见范围选择哪一项？',
        options: [{ label: '公开' }, { label: '好友可见' }],
      },
      { id: 'path', question: '请提供文件完整路径' },
    ],
  }
}

function optionLabels(root: ParentNode): string[] {
  return [...root.querySelectorAll<HTMLElement>('[data-question-option]')]
    .map((node) => node.dataset.questionOption ?? '')
}

test('面板登记挂载点后，已挂起的 Operator 提问渲染到面板内并带可选项', async () => {
  const harness = setup()
  await flush()
  const host = document.createElement('div')
  harness.mount.append(host)
  harness.pending.push(operatorRequest())

  // 先登记挂载点：面板打开时补画已经挂起的提问。
  harness.emit('question/host', { sessionId: 'app-demo', element: host })
  await flush()

  const inline = host.querySelector('.askuser-inline')
  assert.ok(inline, '提问表单应挂载到登记的宿主面板里')
  assert.deepEqual(optionLabels(inline), ['公开', '好友可见'])
  // 多题一次提问：表单分页展示，首题带选项。
  assert.match(host.textContent ?? '', /1 \/ 2/u)
  assert.match(host.textContent ?? '', /可见范围选择哪一项/u)

  harness.dispose()
})

test('实时到达的 Operator 提问不落到聊天区，只进入登记的宿主面板', async () => {
  const harness = setup()
  await flush()
  const host = document.createElement('div')
  harness.mount.append(host)
  harness.emit('question/host', { sessionId: 'app-demo', element: host })

  harness.request(operatorRequest())
  await flush()

  assert.ok(host.querySelector('.askuser-inline'))
  assert.equal(document.querySelectorAll('.askuser-inline').length, 1)

  harness.dispose()
})

test('撤销挂载点后表单收起，重新登记挂载点后从 pending 恢复', async () => {
  const harness = setup()
  await flush()
  const host = document.createElement('div')
  harness.mount.append(host)
  const request = operatorRequest()
  harness.pending.push(request)
  harness.emit('question/host', { sessionId: 'app-demo', element: host })
  await flush()
  assert.ok(host.querySelector('.askuser-inline'))

  harness.emit('question/host', null)
  await flush()
  assert.equal(document.querySelectorAll('.askuser-inline, .askuser-overlay').length, 0)

  harness.emit('question/host', { sessionId: 'app-demo', element: host })
  await flush()
  assert.ok(host.querySelector('.askuser-inline'))

  harness.dispose()
})
