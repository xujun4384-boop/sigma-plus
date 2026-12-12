import { randomUUID } from 'node:crypto'
import type { Disposable } from './disposable.ts'
import { EventBus } from './event-bus.ts'

export type ApprovalAnswer = 'allowed-once' | 'rejected' | 'timeout' | 'unavailable'

export interface ApprovalRequestInput {
  /** 一句话说明要做什么，展示给用户。 */
  title: string
  /** 补充信息：命令、目录、参数等。 */
  detail?: string
  /** 为什么需要批准。 */
  reason?: string
  /** 发起审批的会话；并行时会话归属靠它区分，界面据此标注来源。 */
  sessionId?: string
  timeoutMs?: number
  signal?: AbortSignal
}

export interface ApprovalRequest extends ApprovalRequestInput {
  id: string
}

interface Pending {
  request: ApprovalRequest
  settle: (answer: ApprovalAnswer) => void
}

const DEFAULT_TIMEOUT_MS = 60_000

/**
 * 审批通道。没有界面应答、超时或被取消时一律 fail-closed。
 * 谁需要批准就 await 这里的 request()；界面通过 settle() 作答。
 */
export class ApprovalBroker {
  readonly #pending = new Map<string, Pending>()
  readonly #events = new EventBus()

  /** 新请求与撤销都以事件通知宿主；具体界面由 UI 插件决定。 */
  get events(): EventBus {
    return this.#events
  }

  request(input: ApprovalRequestInput): Promise<ApprovalAnswer> {
    const request: ApprovalRequest = { ...input, id: randomUUID() }
    return new Promise<ApprovalAnswer>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const settle = (answer: ApprovalAnswer): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        this.#pending.delete(request.id)
        input.signal?.removeEventListener('abort', onAbort)
        this.#events.emit('approval/settled', { id: request.id, answer })
        resolve(answer)
      }

      const onAbort = (): void => settle('rejected')
      this.#pending.set(request.id, { request, settle })
      this.#events.emit('approval/request', request)

      if (input.signal?.aborted) {
        settle('rejected')
        return
      }
      input.signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => settle('timeout'), Math.max(1, input.timeoutMs ?? DEFAULT_TIMEOUT_MS))
    })
  }

  /** 界面作答；未知 id 直接忽略（可能已超时）。 */
  settle(id: string, answer: Exclude<ApprovalAnswer, 'timeout' | 'unavailable'>): void {
    this.#pending.get(id)?.settle(answer)
  }

  pending(): ApprovalRequest[] {
    return [...this.#pending.values()].map((item) => ({ ...item.request }))
  }

  /** 内核卸载时把所有等待中的请求按拒绝处理，避免调用方永久挂起。 */
  dispose(): void {
    for (const item of [...this.#pending.values()]) item.settle('rejected')
    this.#pending.clear()
  }

  onRequest(listener: (request: ApprovalRequest) => void): Disposable {
    return this.#events.on<ApprovalRequest>('approval/request', listener)
  }
}
