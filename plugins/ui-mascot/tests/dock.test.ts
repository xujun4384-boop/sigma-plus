import assert from 'node:assert/strict'
import test from 'node:test'
import { GlobalWindow } from 'happy-dom'
import { createDraggableDock, DRAG_CSS } from '../src/dock.ts'

const window = new GlobalWindow({ url: 'http://localhost/' })
Object.assign(globalThis, {
  window,
  document: window.document,
  HTMLElement: window.HTMLElement,
  SVGElement: window.SVGElement,
  PointerEvent: window.PointerEvent ?? window.MouseEvent,
  WheelEvent: window.WheelEvent ?? window.MouseEvent,
})

/** 造一个假的吉祥物：只需要 svg 与 host 两个字段。 */
function fakeMascot() {
  const host = window.document.createElement('div')
  const svg = window.document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  host.append(svg)
  // happy-dom 的元素类型和 DOM lib 的类型不是同一套，这里按接口对齐。
  return { svg: svg as unknown as SVGElement, host: host as unknown as HTMLElement }
}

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

test('dock 样式必须显式打开 pointer-events：浮层是 none，继承下来就点不到', () => {
  // 浮层 .ui-overlay-layer 设了 pointer-events:none，而 pointer-events 是继承属性。
  // dock 不显式写 auto 就会继承 none，吉祥物既点不到也拖不动。
  const block = DRAG_CSS.slice(DRAG_CSS.indexOf('.sm-dock {'))
  const rule = block.slice(0, block.indexOf('}'))
  assert.match(rule, /pointer-events:\s*auto/)
})

test('定位用参考元素的右上角，不是右下角', () => {
  const parent = window.document.createElement('div') as unknown as HTMLElement
  stubRect(parent, { left: 0, top: 0, width: 1000, height: 800 })
  const reference = window.document.createElement('textarea') as unknown as HTMLElement
  stubRect(reference, { left: 50, top: 700, width: 600, height: 44 })

  const mascot = fakeMascot()
  const dock = createDraggableDock({ parent, mascot, reference })

  const anchor = dock.anchor
  // 参考元素右边缘 650 → 65%，顶边 700 → 87.5%
  assert.equal(anchor.xPct, 65)
  assert.equal(anchor.yPct, 88)
  assert.equal(anchor.alignRight, true)
  assert.equal(anchor.alignBottom, false)
  dock.destroy()
})

test('恢复用户位置后，参考元素不再把它覆盖掉', () => {
  const parent = window.document.createElement('div') as unknown as HTMLElement
  stubRect(parent, { left: 0, top: 0, width: 1000, height: 800 })
  const reference = window.document.createElement('textarea') as unknown as HTMLElement
  stubRect(reference, { left: 50, top: 700, width: 600, height: 44 })

  const mascot = fakeMascot()
  const dock = createDraggableDock({ parent, mascot, reference })

  // 用户拖到了别处：10%, 20%
  dock.restore({ xPct: 10, yPct: 20, alignRight: false, alignBottom: false, scale: 1 })
  assert.equal(dock.anchor.xPct, 10)
  assert.equal(dock.anchor.yPct, 20)

  // 参考元素后来才就绪：不能把用户位置冲掉
  dock.setReference(reference)
  assert.equal(dock.anchor.xPct, 10)
  assert.equal(dock.anchor.yPct, 20)
  dock.destroy()
})

test('双击复位回到参考元素位置，而不是写死的默认锚点', () => {
  const parent = window.document.createElement('div') as unknown as HTMLElement
  stubRect(parent, { left: 0, top: 0, width: 1000, height: 800 })
  const reference = window.document.createElement('textarea') as unknown as HTMLElement
  stubRect(reference, { left: 50, top: 700, width: 600, height: 44 })

  const mascot = fakeMascot()
  const dock = createDraggableDock({ parent, mascot, reference })

  dock.restore({ xPct: 10, yPct: 20, alignRight: false, alignBottom: false, scale: 1 })
  dock.dock.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true, detail: 2 }) as unknown as Event)

  // 复位后应回到参考元素算出的位置（右上角），而不是右下角
  assert.equal(dock.anchor.yPct, 88)
  assert.equal(dock.anchor.alignBottom, false)
  dock.destroy()
})
