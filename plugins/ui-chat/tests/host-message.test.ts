import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { hostInjectedKind, type ChatMessage } from '../src/index.ts'

/**
 * 宿主注入的消息一律不画，且绝不能落进 appendUser——它第一句就是 endTurn()，
 * 会把正在进行的一轮当场截断（过程分组、调用次数、脚注都被切开）。
 * 这里锁住判定规则：漏判一条，就会重新出现「任务自己结束又接着跑」。
 */

test('带 source.kind 的消息是宿主注入', () => {
  const message: ChatMessage = {
    role: 'user',
    content: '[回合预算] 本轮最多允许 100 次模型调用…',
    source: { kind: 'iteration-budget' },
  }
  assert.equal(hostInjectedKind(message), 'iteration-budget')
})

test('后台命令回执带自己的来源标记', () => {
  const message: ChatMessage = {
    role: 'user',
    content: '<system-reminder>\n[后台命令已结束] npm run build\n(无输出)\n[exit code: 0]\n</system-reminder>',
    source: { kind: 'shell-completion' },
  }
  assert.equal(hostInjectedKind(message), 'shell-completion')
})

test('旧日志里没有标记的命令回执也按宿主注入处理', () => {
  const message: ChatMessage = {
    role: 'user',
    content: '[命令已结束] cd "C:\\work"; Start-Process -FilePath "node"\n(无输出)\n[exit code: 0]',
  }
  assert.equal(hostInjectedKind(message), 'shell-completion')
})

test('用户真正的输入不算宿主注入', () => {
  assert.equal(hostInjectedKind({ role: 'user', content: '帮我把这个文件改一下' }), undefined)
  // 只是正文里提到这几个字也不算：必须整条消息以它开头。
  assert.equal(hostInjectedKind({ role: 'user', content: '为什么会出现 [命令已结束] 这种提示？' }), undefined)
  assert.equal(hostInjectedKind({ role: 'assistant', content: '[命令已结束]' }), undefined)
})

