import assert from 'node:assert/strict'
import test from 'node:test'
import { SUPERVISOR_SYSTEM_PROMPT, buildJudgePrompt } from '../src/judge.ts'

const base = {
  now: '2026-12-22T14:20:08+08:00',
  topWorkspaces: [{ workspace: 'D:\\demo', turns: 1, historyTurns: 0, sessions: 1 }],
  facts: [{
    sessionId: 'session-a',
    workspace: 'D:\\demo',
    lastActivityAt: '2026-12-22T06:16:15.857Z',
    turnCount: 1,
    inProgress: false,
    activeInLookback: true,
    lastSeq: 8,
  }],
  memory: [],
}

test('每日巡检提示词不包含定向复核任务头', () => {
  const prompt = buildJudgePrompt(base)
  assert.ok(!prompt.includes('本次任务：定向自主唤醒复核'))
  assert.match(prompt, /"topWorkspaces"/u)
})

test('定向复核提示词把复核原因与目标放在任务头，并要求只汇报复核结果', () => {
  const prompt = buildJudgePrompt({
    ...base,
    wakeReason: '复核会话 session-a 是否给出名单结论',
    wakeTarget: { workspace: 'D:\\demo', sessionId: 'session-a' },
  })
  assert.match(prompt, /本次任务：定向自主唤醒复核/u)
  assert.match(prompt, /复核原因：复核会话 session-a 是否给出名单结论/u)
  assert.match(prompt, /复核目标：会话 session-a，工作区 D:\\demo/u)
  assert.match(prompt, /不要做 Top5 全量巡检、不要逐个工作区总结、不要顺手检查厂商用量/u)
})

test('系统提示词把每日巡检与定向复核的职责分开', () => {
  assert.match(SUPERVISOR_SYSTEM_PROMPT, /### 定向自主唤醒复核（输入带 wakeReason）/u)
  assert.match(SUPERVISOR_SYSTEM_PROMPT, /summary 的第一段必须直接回答“复核结果”/u)
  assert.match(SUPERVISOR_SYSTEM_PROMPT, /复核顺利、目标已达成、会话正常收尾都不是 finding/u)
})
