import { toDisposable, type Disposable } from './disposable.ts'

/** 执行外部副作用前的判定：放行、拒绝，或要求用户批准一次。 */
export type GuardDecision =
  | { kind: 'allow' }
  | { kind: 'deny'; reason: string }
  | { kind: 'ask'; reason: string }

export interface GuardInput {
  /** 谁发起的：模型工具，还是用户在界面里手输。 */
  origin: 'agent' | 'user'
  /** 判定对象，例如 shell 命令、终端会话、外部请求。 */
  action: string
  /** 附加事实：命令、目录、工具名等，由调用方给出。 */
  facts: Readonly<Record<string, unknown>>
}

export interface Guard {
  readonly name: string
  /** 越小越先执行；默认 100。 */
  readonly order?: number
  /** 返回空表示不表态，交给后面的检查。 */
  check(input: GuardInput): GuardDecision | void | Promise<GuardDecision | void>
}

/**
 * 护栏注册表。调用方在执行前 `check()`：
 * 任一检查 `deny` 立即拒绝；`ask` 保留到没有更严格结论时生效；都不表态则放行。
 */
export class GuardRegistry {
  readonly #guards: Guard[] = []

  register(guard: Guard): Disposable {
    if (!guard.name) throw new Error('护栏必须有 name')
    if (typeof guard.check !== 'function') throw new Error(`护栏 ${guard.name} 必须实现 check()`)
    this.#guards.push(guard)
    this.#guards.sort((left, right) => (left.order ?? 100) - (right.order ?? 100))
    return toDisposable(() => {
      const index = this.#guards.indexOf(guard)
      if (index >= 0) this.#guards.splice(index, 1)
    })
  }

  list(): Guard[] {
    return [...this.#guards]
  }

  async check(input: GuardInput): Promise<GuardDecision> {
    let ask: GuardDecision | undefined
    for (const guard of [...this.#guards]) {
      const decision = await guard.check(input)
      if (!decision) continue
      if (decision.kind === 'deny') return decision
      if (decision.kind === 'ask' && !ask) ask = decision
    }
    return ask ?? { kind: 'allow' }
  }
}
