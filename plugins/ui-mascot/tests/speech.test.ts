import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import {
  createMascotSpeech,
  describeToolActivity,
  firstSentence,
  firstStringArgument,
  trimSpeech,
} from '../src/speech.ts'

const window = new GlobalWindow({ url: 'http://localhost/' })
Object.assign(globalThis, {
  window,
  document: window.document,
  HTMLElement: window.HTMLElement,
})

/** happy-dom 不做布局，这里直接给元素伪造一个矩形。 */
function stubRect(el: { getBoundingClientRect: () => DOMRect }, rect: {
  left: number; top: number; width: number; height: number
}): void {
  el.getBoundingClientRect = () => ({
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    x: rect.left,
    y: rect.top,
    toJSON: () => ({}),
  }) as DOMRect
}

test('气泡文案单行化并截断', () => {
  assert.equal(trimSpeech('  正在\n读取   文件  '), '正在 读取 文件')
  assert.equal(trimSpeech('一二三四五', 4), '一二三…')
})

test('工具描述只取第一句', () => {
  assert.equal(firstSentence('读取文件。文本按行返回。'), '读取文件')
  assert.equal(firstSentence('\n\n写入文本文件；父目录自动创建'), '写入文本文件')
  assert.equal(firstSentence(''), '')
})

test('参数取第一个单行短字符串，跳过正文这类多行长文本', () => {
  assert.equal(firstStringArgument({ file_path: 'src/index.ts', content: 'a\nb' }), 'src/index.ts')
  // 多行文本被跳过，继续往后找单行参数。
  assert.equal(firstStringArgument({ content: 'line1\nline2', command: 'npm test' }), 'npm test')
  assert.equal(firstStringArgument({ todos: [{ x: 1 }] }), '')
})

test('工具气泡 = 工具自述 + 关键参数', () => {
  assert.equal(
    describeToolActivity('read', '读取文件', { file_path: 'src/a.ts' }),
    '读取文件 · src/a.ts',
  )
  // 没有描述就退回工具名，保证总有可读的一行。
  assert.equal(describeToolActivity('mcp_echo', undefined, {}), 'mcp_echo')
})

test('气泡默认隐藏，say 后显示，hide 后收起', () => {
  const parent = window.document.createElement('div') as unknown as HTMLElement
  const host = window.document.createElement('div') as unknown as HTMLElement
  parent.append(host)
  stubRect(parent, { left: 0, top: 0, width: 1000, height: 800 })
  stubRect(host, { left: 900, top: 300, width: 64, height: 64 })

  const speech = createMascotSpeech({ host, parent })
  const bubble = host.querySelector('.sm-bubble') as HTMLElement
  assert.equal(bubble.dataset.visible, 'false')

  speech.say('正在思考…')
  assert.equal(bubble.dataset.visible, 'true')
  assert.equal(bubble.textContent, '正在思考…')

  speech.hide()
  assert.equal(bubble.dataset.visible, 'false')
  speech.destroy()
  assert.equal(host.querySelector('.sm-bubble'), null)
})

test('贴近左边缘时气泡向右展开', () => {
  const parent = window.document.createElement('div') as unknown as HTMLElement
  const host = window.document.createElement('div') as unknown as HTMLElement
  parent.append(host)
  stubRect(parent, { left: 0, top: 0, width: 1000, height: 800 })
  stubRect(host, { left: 10, top: 300, width: 64, height: 64 })

  const speech = createMascotSpeech({ host, parent })
  speech.say('正在读取文件…')
  const bubble = host.querySelector('.sm-bubble') as HTMLElement
  assert.equal(bubble.dataset.flipX, 'true')
  speech.destroy()
})

test('flash 到时间自动收起', async () => {
  const parent = window.document.createElement('div') as unknown as HTMLElement
  const host = window.document.createElement('div') as unknown as HTMLElement
  parent.append(host)
  stubRect(parent, { left: 0, top: 0, width: 1000, height: 800 })
  stubRect(host, { left: 900, top: 300, width: 64, height: 64 })

  const speech = createMascotSpeech({ host, parent })
  speech.flash('完成', 20)
  const bubble = host.querySelector('.sm-bubble') as HTMLElement
  assert.equal(bubble.dataset.visible, 'true')
  await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(bubble.dataset.visible, 'false')
  speech.destroy()
})
