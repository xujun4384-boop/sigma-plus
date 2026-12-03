import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { bindMascotToBridge, createMascotStateMachine, MASCOT_STATE } from '../src/state.ts'

test('空闲时是待机', () => {
  const machine = createMascotStateMachine()
  assert.equal(machine.state, MASCOT_STATE.idle)
})

test('一轮开始进入思考，工具调用进入干活，工具结束回到思考', () => {
  const machine = createMascotStateMachine()
  machine.onTurnStart()
  assert.equal(machine.state, MASCOT_STATE.thinking)
  machine.onToolStart()
  assert.equal(machine.state, MASCOT_STATE.typing)
  // 工具跑完了，但这一轮还没结束：回到思考，等模型的下一句话。
  machine.onToolResult()
  assert.equal(machine.state, MASCOT_STATE.thinking)
})

test('reasoning 与 text 的 delta 映射到不同表情', () => {
  const machine = createMascotStateMachine()
  machine.onTurnStart()
  machine.onDelta('reasoning')
  assert.equal(machine.state, MASCOT_STATE.thinking)
  machine.onDelta('text')
  assert.equal(machine.state, MASCOT_STATE.typing)
})

test('一轮结束短暂庆祝后回到空闲', async () => {
  const machine = createMascotStateMachine({ successHoldMs: 30 })
  machine.onTurnStart()
  machine.onTurnEnd()
  assert.equal(machine.state, MASCOT_STATE.success)
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(machine.state, MASCOT_STATE.idle)
})

test('报错进入告警，保持结束后恢复', async () => {
  const machine = createMascotStateMachine({ alertHoldMs: 30 })
  machine.onTurnStart()
  machine.onError()
  assert.equal(machine.state, MASCOT_STATE.alert)
  await new Promise((resolve) => setTimeout(resolve, 60))
  // 告警标记过期后要清掉，不能一直停在 alert。
  assert.equal(machine.state, MASCOT_STATE.thinking)
})

test('等待审批时显示等待', () => {
  const machine = createMascotStateMachine()
  machine.onWaiting(true)
  assert.equal(machine.state, MASCOT_STATE.waiting)
})

test('状态变化只回调一次且带上新旧状态', () => {
  const seen: Array<[string, string]> = []
  const machine = createMascotStateMachine({ onChange: (next, prev) => seen.push([prev, next]) })
  machine.onTurnStart()
  machine.onTurnStart()
  assert.deepEqual(seen, [[MASCOT_STATE.idle, MASCOT_STATE.thinking]])
})

test('销毁后计时器不再触发回调', async () => {
  let count = 0
  const machine = createMascotStateMachine({ successHoldMs: 20, onChange: () => { count += 1 } })
  machine.onTurnEnd()
  machine.destroy()
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(count, 1)
})

test('工具事件把名称与参数转给气泡，取消订阅后不再转发', () => {
  type EventListener = (payload: { event?: { type?: string; data?: unknown } }) => void
  let emit: EventListener | undefined
  const bridge = {
    onAgentEvent: (listener: EventListener) => {
      emit = listener
      return () => { emit = undefined }
    },
  }
  const seen: Array<[string, string]> = []
  const machine = createMascotStateMachine()
  const off = bindMascotToBridge(bridge, machine, {
    toolStart(name, args) {
      seen.push([name, String(args.file_path ?? '')])
    },
  })

  emit?.({ event: { type: 'tool/start', data: { name: 'read', arguments: { file_path: 'a.ts' } } } })
  assert.deepEqual(seen, [['read', 'a.ts']])
  assert.equal(machine.state, MASCOT_STATE.typing)

  off()
  assert.equal(emit, undefined)
  assert.equal(machine.state, MASCOT_STATE.typing)
})

test('审批请求让吉祥物进入等待并说明在等什么，处理完再继续', () => {
  type ApprovalListener = (payload: { id?: string; title?: string; detail?: string }) => void
  type SettledListener = (payload: { id?: string; answer?: string }) => void
  let request: ApprovalListener | undefined
  let settled: SettledListener | undefined
  const bridge = {
    approvals: {
      onRequest: (listener: ApprovalListener) => {
        request = listener
        return () => {}
      },
      onSettled: (listener: SettledListener) => {
        settled = listener
        return () => {}
      },
    },
  }

  const seen: string[] = []
  const machine = createMascotStateMachine()
  const off = bindMascotToBridge(bridge, machine, {
    waiting: (title) => { seen.push(title) },
    resumed: () => { seen.push('继续') },
  })

  request?.({ title: '执行 npm test' })
  assert.equal(machine.state, MASCOT_STATE.waiting)
  assert.deepEqual(seen, ['执行 npm test'])

  settled?.({ id: '1', answer: 'allow' })
  assert.deepEqual(seen, ['执行 npm test', '继续'])

  off()
})

test('工具进度和错误信息原样转给气泡', () => {
  type EventListener = (payload: { event?: { type?: string; data?: unknown } }) => void
  let emit: EventListener | undefined
  const bridge = {
    onAgentEvent: (listener: EventListener) => {
      emit = listener
      return () => {}
    },
  }
  const progress: string[] = []
  const errors: string[] = []
  const machine = createMascotStateMachine({ alertHoldMs: 20 })
  const off = bindMascotToBridge(bridge, machine, {
    toolProgress: (_name, message) => { progress.push(message) },
    error: (message) => { errors.push(message) },
  })

  emit?.({ event: { type: 'tool/progress', data: { name: 'mcp_echo', message: '准备回显' } } })
  emit?.({ event: { type: 'error', data: { code: 'UNKNOWN', message: '连接超时' } } })

  assert.deepEqual(progress, ['准备回显'])
  assert.deepEqual(errors, ['连接超时'])
  assert.equal(machine.state, MASCOT_STATE.alert)
  off()
})
