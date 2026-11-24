import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

type ProfileEntry = Record<string, unknown> & { id: string }

/**
 * 用户 profile 覆盖层：只记录用户改过的插件条目，
 * 与 base profile 按 id 合并，内核已有的合并逻辑直接复用。
 */
export class UserProfileStore {
  readonly #file: string
  readonly #entries = new Map<string, ProfileEntry>()

  constructor(file: string) {
    this.#file = file
  }

  async load(): Promise<void> {
    this.#entries.clear()
    try {
      const text = await readFile(this.#file, 'utf8')
      const parsed = JSON.parse(text) as { plugins?: unknown }
      if (!Array.isArray(parsed.plugins)) return
      for (const item of parsed.plugins) {
        if (typeof item !== 'object' || item === null) continue
        const entry = item as ProfileEntry
        if (typeof entry.id !== 'string' || !entry.id) continue
        this.#entries.set(entry.id, entry)
      }
    } catch {
      // 没有用户 profile 是常态。
    }
  }

  get(id: string): ProfileEntry | undefined {
    return this.#entries.get(id)
  }

  async setEnabled(id: string, enabled: boolean): Promise<void> {
    const entry = this.#entries.get(id) ?? { id }
    entry.enabled = enabled
    this.#entries.set(id, entry)
    await this.#save()
  }

  async setConfig(id: string, config: Record<string, unknown>): Promise<void> {
    const entry = this.#entries.get(id) ?? { id }
    entry.config = config
    this.#entries.set(id, entry)
    await this.#save()
  }

  /** 插件被卸载后清掉它的用户覆盖，避免 profile 里残留孤儿条目。 */
  async remove(id: string): Promise<void> {
    if (!this.#entries.delete(id)) return
    await this.#save()
  }

  async #save(): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    const payload = { plugins: [...this.#entries.values()] }
    await writeFile(this.#file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }
}
