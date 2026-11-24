import { toDisposable, type Disposable } from './disposable.ts'

export type EventHandler<T = unknown> = (payload: T) => void

/** 同步事件总线。所有插件间通知都走这里，禁止直接持有别的插件实例。 */
export class EventBus {
  #handlers = new Map<string, Set<EventHandler<never>>>()

  on<T = unknown>(type: string, handler: EventHandler<T>): Disposable {
    let set = this.#handlers.get(type)
    if (!set) {
      set = new Set()
      this.#handlers.set(type, set)
    }
    set.add(handler as EventHandler<never>)
    return toDisposable(() => {
      set?.delete(handler as EventHandler<never>)
      if (set && set.size === 0) this.#handlers.delete(type)
    })
  }

  once<T = unknown>(type: string, handler: EventHandler<T>): Disposable {
    const disposable = this.on<T>(type, (payload) => {
      disposable.dispose()
      handler(payload)
    })
    return disposable
  }

  emit<T = unknown>(type: string, payload: T): void {
    const set = this.#handlers.get(type)
    if (!set) return
    for (const handler of [...set]) {
      try {
        ;(handler as EventHandler<T>)(payload)
      } catch {
        // 监听器失败不应打断其它监听器；由各自的插件负责记录日志。
      }
    }
  }

  listenerCount(type: string): number {
    return this.#handlers.get(type)?.size ?? 0
  }
}
