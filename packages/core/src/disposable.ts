/**
 * 生命周期原语。内核里所有"注册"都必须返回可撤销句柄，
 * 这样插件卸载、热重载、测试清理都不会留下残留状态。
 */

export interface Disposable {
  dispose(): void | Promise<void>
}

export class DisposableStore implements Disposable {
  #items: Disposable[] = []
  #disposed = false

  get size(): number {
    return this.#items.length
  }

  add<T extends Disposable>(item: T): T {
    if (this.#disposed) {
      void item.dispose()
      return item
    }
    this.#items.push(item)
    return item
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return
    this.#disposed = true
    const items = this.#items.splice(0).reverse()
    const errors: unknown[] = []
    for (const item of items) {
      try {
        await item.dispose()
      } catch (error) {
        errors.push(error)
      }
    }
    if (errors.length > 0) {
      throw new AggregateError(errors, `dispose failed for ${errors.length} item(s)`)
    }
  }
}

export function toDisposable(fn: () => void | Promise<void>): Disposable {
  let done = false
  return {
    async dispose() {
      if (done) return
      done = true
      await fn()
    },
  }
}

export function isDisposable(value: unknown): value is Disposable {
  return typeof value === 'object' && value !== null && typeof (value as Disposable).dispose === 'function'
}
