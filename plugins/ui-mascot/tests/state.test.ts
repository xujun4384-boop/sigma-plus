import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { createMascotStateMachine, MASCOT_STATE } from '../src/state.ts'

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
