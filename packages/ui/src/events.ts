import type { UiCleanup, UiEventBus } from './slots.ts'

/** 插件间事件总线：文件树点文件、预览区响应，靠它解耦。 */
export class UiEventBusImpl implements UiEventBus {
  readonly #handlers = new Map<string, Set<(payload: never) => void>>()

  on<T = unknown>(type: string, handler: (payload: T) => void): UiCleanup {
    let set = this.#handlers.get(type)
    if (!set) {
      set = new Set()
      this.#handlers.set(type, set)
    }
    set.add(handler as (payload: never) => void)
    return () => {
      const current = this.#handlers.get(type)
      if (!current) return
      current.delete(handler as (payload: never) => void)
      if (current.size === 0) this.#handlers.delete(type)
    }
  }

  emit<T = unknown>(type: string, payload: T): void {
    const set = this.#handlers.get(type)
    if (!set) return
    for (const handler of [...set]) {
      try {
        ;(handler as (value: T) => void)(payload)
      } catch {
        // 单个订阅者失败不影响其它订阅者。
      }
    }
  }
}
