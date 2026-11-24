import { toDisposable, type Disposable } from './disposable.ts'

/**
 * system prompt 分段。
 *
 * 内核与 loop 都不认识具体段落内容：插件把自己的稳定说明注册进来，
 * loop 在建会话时按 order 拼进 system 消息，并随会话一起落盘。
 * 「本次会话才成立」的内容（例如依赖 cwd 的清单）不该放这里，应当走步前注入。
 */

export interface PromptSection {
  /** 稳定标识：重复注册同名段落直接报错，便于排查是谁写重了。 */
  id: string
  content: string
  /** 段落标题；给出时渲染成 `## 标题`。 */
  title?: string
  /** 越小越靠前；省略视为 0。 */
  order?: number
}

export class PromptSections {
  readonly #sections: PromptSection[] = []

  section(input: PromptSection): Disposable {
    if (!input.id) throw new Error('system 分段必须有 id')
    if (input.content.trim() === '') throw new Error(`system 分段 ${input.id} 内容为空`)
    if (this.#sections.some((item) => item.id === input.id)) {
      throw new Error(`system 分段重复注册: ${input.id}`)
    }
    this.#sections.push(input)
    this.#sections.sort((left, right) => (left.order ?? 0) - (right.order ?? 0))
    return toDisposable(() => {
      const index = this.#sections.indexOf(input)
      if (index >= 0) this.#sections.splice(index, 1)
    })
  }

  list(): PromptSection[] {
    return [...this.#sections]
  }

  /** 拼接成一段文本；没有任何分段时返回空字符串。 */
  render(): string {
    return this.#sections
      .map((item) => (item.title ? `## ${item.title}\n${item.content.trim()}` : item.content.trim()))
      .join('\n\n')
  }
}
