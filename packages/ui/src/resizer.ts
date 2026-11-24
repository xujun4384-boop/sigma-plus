/**
 * 通用拖拽条：只负责指针生命周期，具体宽度计算交给布局插件。
 * 返回的 cleanup 会移除所有监听并恢复光标/选中状态。
 */
export interface ResizerOptions {
  onMove(event: PointerEvent): void
  onEnd?(): void
}

export function bindResizer(handle: HTMLElement, options: ResizerOptions): () => void {
  let dragging = false

  const down = (event: PointerEvent): void => {
    if (event.button !== 0) return
    dragging = true
    handle.dataset.dragging = 'true'
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    event.preventDefault()
  }

  const move = (event: PointerEvent): void => {
    if (!dragging) return
    options.onMove(event)
  }

  const up = (): void => {
    if (!dragging) return
    dragging = false
    delete handle.dataset.dragging
    document.body.style.cursor = ''
    document.body.style.userSelect = ''
    options.onEnd?.()
  }

  handle.addEventListener('pointerdown', down)
  document.addEventListener('pointermove', move)
  document.addEventListener('pointerup', up)
  document.addEventListener('pointercancel', up)

  return () => {
    handle.removeEventListener('pointerdown', down)
    document.removeEventListener('pointermove', move)
    document.removeEventListener('pointerup', up)
    document.removeEventListener('pointercancel', up)
    up()
  }
}
