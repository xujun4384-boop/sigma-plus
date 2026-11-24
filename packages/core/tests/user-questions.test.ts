import assert from 'node:assert/strict'
import test from 'node:test'
import { EventBus } from '../src/event-bus.ts'
import {
  UserQuestionBroker,
  UserQuestionError,
  pendingQuestionsFromEvents,
  type UserQuestionRequest,
  type UserQuestionResult,
} from '../src/user-questions.ts'

const question = {
  id: 'color',
  question: '选哪个颜色？',
  options: [{ label: '蓝色' }, { label: '绿色' }],
}

test('提问挂起后按请求 id 结算，并通知订阅者', async () => {
  const broker = new UserQuestionBroker(new EventBus())
  const requests: UserQuestionRequest[] = []
  const settled: UserQuestionResult[] = []
  broker.onRequest((request) => requests.push(request))
  broker.onSettled((result) => settled.push(result))

  const pending = broker.ask('session-1', [question])
  assert.equal(requests.length, 1)
  assert.equal(broker.pending().length, 1)
  const requestId = requests[0]?.id ?? ''
  assert.ok(requestId)

  assert.equal(broker.answer(requestId, { answers: [{ id: 'color', selected: ['绿色'] }] }), true)
  const result = await pending
  assert.equal(result.outcome, 'answered')
  assert.deepEqual(result.answers, [{ id: 'color', selected: ['绿色'] }])
  assert.equal(settled[0]?.outcome, 'answered')
  assert.equal(broker.pending().length, 0)
  assert.equal(broker.answer(requestId, { answers: [{ id: 'color', selected: [] }] }), false)
})

test('回答必须一题一条，未知或缺失都会被拒绝', async () => {
  const broker = new UserQuestionBroker(new EventBus())
  const request: { id: string } = { id: '' }
  broker.onRequest((payload) => {
    request.id = payload.id
  })
  void broker.ask('s', [question, { id: 'note', question: '补充说明' }])

  assert.throws(
    () => broker.answer(request.id, { answers: [{ id: 'color', selected: ['蓝色'] }] }),
    (error: unknown) => error instanceof UserQuestionError && error.code === 'BAD_ANSWER',
  )
  assert.throws(
    () => broker.answer(request.id, {
      answers: [
        { id: 'color', selected: ['蓝色'] },
        { id: 'other', selected: [] },
      ],
    }),
    /未知问题/u,
  )
  assert.equal(broker.pending().length, 1)
})

test('取消信号与内核卸载都会按取消结算', async () => {
  const broker = new UserQuestionBroker(new EventBus())
  assert.equal((await broker.ask('s', [question], { signal: AbortSignal.abort() })).outcome, 'cancelled')

  const controller = new AbortController()
  const pending = broker.ask('s', [question], { signal: controller.signal })
  controller.abort()
  assert.equal((await pending).outcome, 'cancelled')

  const second = broker.ask('s', [question])
  broker.dispose()
  assert.equal((await second).outcome, 'cancelled')
})

test('空问题与重复 id 在发起前就被拒绝', () => {
  const broker = new UserQuestionBroker(new EventBus())
  assert.throws(() => broker.ask('s', []), /至少需要一个/u)
  assert.throws(
    () => broker.ask('s', [question, question]),
    /id 重复/u,
  )
})

test('取消一个请求会通知界面收起表单', async () => {
  const broker = new UserQuestionBroker(new EventBus())
  let settledId = ''
  broker.onSettled((result) => {
    settledId = result.requestId
  })
  const request = { id: '' }
  broker.onRequest((payload) => {
    request.id = payload.id
  })
  const pending = broker.ask('s', [question])
  assert.equal(broker.cancel(request.id), true)
  assert.equal((await pending).outcome, 'cancelled')
  assert.equal(settledId, request.id)
  assert.equal(broker.cancel(request.id), false)
})

test('限时提问超时返回 pending，之后回答标记 late', async () => {
  const broker = new UserQuestionBroker(new EventBus())
  const requests: UserQuestionRequest[] = []
  broker.onRequest((request) => requests.push(request))
  const pendingEvents: UserQuestionRequest[] = []
  broker.onPending((request) => pendingEvents.push(request))
  const settled: UserQuestionResult[] = []
  broker.onSettled((result) => settled.push(result))

  const result = await broker.ask('s1', [question], { timeoutMs: 10, callId: 'call-1' })
  assert.equal(result.outcome, 'pending')
  assert.equal(result.callId, 'call-1')
  assert.equal(pendingEvents.length, 1)
  assert.equal(broker.pending().length, 1)

  const requestId = requests[0]?.id ?? ''
  assert.equal(broker.answer(requestId, { answers: [{ id: 'color', selected: ['蓝色'] }] }), true)
  assert.equal(settled[0]?.late, true)
  assert.equal(settled[0]?.sessionId, 's1')
  assert.equal(broker.pending().length, 0)
})

test('从会话日志恢复未回答的问题，回答后可以清除', () => {
  const events = [
    { type: 'question/pending', data: { requestId: 'r1', sessionId: 's1', callId: 'c1', questions: [question] } },
    { type: 'question/pending', data: { requestId: 'r2', sessionId: 's1', questions: [{ id: 'b', question: 'B' }] } },
    { type: 'question/answer', data: { requestId: 'r1' } },
  ]
  const open = pendingQuestionsFromEvents(events)
  assert.deepEqual(open.map((item) => item.id), ['r2'])
  assert.equal(open[0]?.sessionId, 's1')

  const broker = new UserQuestionBroker(new EventBus())
  const requests: UserQuestionRequest[] = []
  broker.onRequest((request) => requests.push(request))
  assert.equal(broker.restore(open[0] as UserQuestionRequest), true)
  assert.equal(requests.length, 1)
  assert.equal(broker.restore(open[0] as UserQuestionRequest), false)
  assert.equal(broker.pending().length, 1)
})

test('意图校验：标签必须在选项里，审批只能单题且不能限时', () => {
  const broker = new UserQuestionBroker(new EventBus())
  assert.throws(
    () => broker.ask('s', [{
      id: 'approve',
      question: '允许执行？',
      detail: 'rm -rf build',
      options: [{ label: '允许' }, { label: '拒绝' }],
      intent: { kind: 'approval', approve: '允许', reject: '同意' },
    }]),
    (error: unknown) => error instanceof UserQuestionError && error.code === 'BAD_INTENT',
  )
  assert.throws(
    () => broker.ask('s', [{
      id: 'plan',
      question: '批准计划？',
      options: [{ label: '批准' }, { label: '拒绝' }],
      intent: { kind: 'plan-review', approve: '批准' },
    }]),
    /detail/u,
  )
  assert.throws(
    () => broker.ask('s', [{
      id: 'approve',
      question: '允许执行？',
      detail: 'detail',
      multiSelect: true,
      options: [{ label: '允许' }, { label: '拒绝' }],
      intent: { kind: 'approval', approve: '允许', reject: '拒绝' },
    }]),
    /多选/u,
  )
  const accepted = broker.ask('s', [{
    id: 'plan',
    question: '批准计划？',
    detail: '# 计划',
    options: [{ label: '批准' }, { label: '拒绝' }],
    intent: { kind: 'plan-review', approve: '批准' },
  }])
  assert.ok(accepted instanceof Promise)
  broker.dispose()
})
