import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { UiStateStore } from '../src/ui-state.ts'

test('UI 状态持久化启停与活动布局', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-ui-state-'))
  const file = join(dir, 'ui-state.json')

  const store = new UiStateStore(file)
  const initial = await store.load()
  assert.deepEqual(initial, {
    disabled: [],
    activeLayoutId: null,
    theme: 'auto',
    llmSelection: null,
    reasoningByModel: {},
    workspacePath: null,
    extrasByWorkspace: {},
    layoutState: {},
    watchWorkspace: false,
    lastSessionId: null,
    sessionReadAt: {},
    unreadSince: null,
  })
  assert.equal(store.isEnabled('ui-chat'), true)

  await store.setPluginEnabled('ui-chat', false)
  await store.setActiveLayout('layout-default')
  assert.equal(store.isEnabled('ui-chat'), false)

  const reloaded = new UiStateStore(file)
  const state = await reloaded.load()
  assert.deepEqual(state.disabled, ['ui-chat'])
  assert.equal(state.activeLayoutId, 'layout-default')

  await reloaded.setPluginEnabled('ui-chat', true)
  assert.equal(reloaded.isEnabled('ui-chat'), true)

  // 模型选择要跨重启保留，重启后直接恢复上一次的选择。
  await reloaded.setLlmSelection({ provider: 'deepseek', model: 'deepseek-reasoner', reasoning: 'high' })
  await reloaded.setWorkspacePath('C:/work/project')
  const restarted = new UiStateStore(file)
  const stateAfterRestart = await restarted.load()
  assert.deepEqual(stateAfterRestart.llmSelection, {
    provider: 'deepseek',
    model: 'deepseek-reasoner',
    reasoning: 'high',
  })
  assert.equal(stateAfterRestart.workspacePath, 'C:/work/project')

  // 上次打开的会话也要跨重启保留：重启后回到原会话，而不是空白新会话。
  await restarted.setLastSessionId('session-abc')
  const resumed = await new UiStateStore(file).load()
  assert.equal(resumed.lastSessionId, 'session-abc')
  await restarted.setLastSessionId(null)
  const cleared = await new UiStateStore(file).load()
  assert.equal(cleared.lastSessionId, null)

  // 思考档位按模型分别记住；空串表示用户显式选了「默认」，与「没记过」区分。
  await restarted.setReasoningEffort('deepseek', 'reasoner', 'low')
  await restarted.setReasoningEffort('deepseek', 'chat', '')
  const withReasoning = new UiStateStore(file)
  await withReasoning.load()
  assert.deepEqual(withReasoning.reasoningEfforts(), {
    'deepseek/reasoner': 'low',
    'deepseek/chat': '',
  })

  // 外观默认自动；用户选过之后跨重启保留。
  assert.equal(stateAfterRestart.theme, 'auto')
  await restarted.setTheme('light')
  const themed = new UiStateStore(file)
  const themedState = await themed.load()
  assert.equal(themedState.theme, 'light')

  // 工作区监听默认关闭；用户打开后跨重启保留。
  assert.equal(stateAfterRestart.watchWorkspace, false)
  await restarted.setWatchWorkspace(true)
  const watching = new UiStateStore(file)
  const watchingState = await watching.load()
  assert.equal(watchingState.watchWorkspace, true)

  // 附加目录按工作目录分别保存。
  await restarted.setWorkspaceExtras('C:/work/project', ['D:/shared'])
  const withExtras = new UiStateStore(file)
  await withExtras.load()
  assert.deepEqual(withExtras.workspaceExtras('C:/work/project'), ['D:/shared'])
  assert.deepEqual(withExtras.workspaceExtras('C:/other'), [])
})

test('布局状态按布局 id 保存，重启后仍能恢复上次拖动的宽度', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-layout-state-'))
  const file = join(dir, 'ui-state.json')

  const store = new UiStateStore(file)
  await store.load()
  assert.deepEqual(store.layoutState('layout-default'), {})

  await store.setLayoutState('layout-default', { chat: 903, files: 260 })
  await store.setLayoutState('layout-compact', { right: 412 })

  const reloaded = new UiStateStore(file)
  await reloaded.load()
  assert.deepEqual(reloaded.layoutState('layout-default'), { chat: 903, files: 260 })
  assert.deepEqual(reloaded.layoutState('layout-compact'), { right: 412 })

  // 损坏的取值不应污染状态：非数字、非有限数都被丢弃。
  await reloaded.setLayoutState('layout-default', { chat: Number.NaN, files: 240 })
  const afterBad = new UiStateStore(file)
  await afterBad.load()
  assert.deepEqual(afterBad.layoutState('layout-default'), { files: 240 })
})

test('会话阅读位置跨重启保留，未读起点只初始化一次', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sigma-read-state-'))
  const file = join(dir, 'ui-state.json')

  const store = new UiStateStore(file)
  await store.load()
  assert.equal(store.sessionReadAt('session-a'), undefined)

  const since = await store.ensureUnreadSince()
  assert.ok(since)
  // 未读起点只定一次：之后新建的自动化会话都能以它为基准累计。
  assert.equal(await store.ensureUnreadSince(), since)

  await store.markSessionRead('session-a', '2026-01-02T00:00:00.000Z')
  assert.equal(store.sessionReadAt('session-a'), '2026-01-02T00:00:00.000Z')

  // 同一轮会从两条事件路径各标记一次：旧时间不能把阅读位置退回去。
  await store.markSessionRead('session-a', '2026-01-01T12:00:00.000Z')
  assert.equal(store.sessionReadAt('session-a'), '2026-01-02T00:00:00.000Z')

  const reloaded = new UiStateStore(file)
  const state = await reloaded.load()
  assert.equal(state.unreadSince, since)
  assert.equal(reloaded.sessionReadAt('session-a'), '2026-01-02T00:00:00.000Z')
})
