import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentPresetInput, AgentPresetState, Logger } from '@sigma-plus/core'
import { normalizeAgentPresets } from './domain.ts'

interface StoredFile {
  version: 1
  agents: unknown
  defaultAgent?: unknown
}

/**
 * 预置智能体的持久化：全局单文件，原子替换写入。
 * 读取宽松（坏条目跳过并留痕），写入严格（整份覆盖）。
 */
export class AgentPresetStore {
  readonly #file: string
  #state: AgentPresetState = { agents: [] }

  constructor(homeDir: string) {
    this.#file = join(homeDir, 'agents.json')
  }

  get file(): string {
    return this.#file
  }

  /** 每次返回副本：调用方修改草稿不会影响已保存的数据。 */
  get state(): AgentPresetState {
    return structuredClone(this.#state)
  }

  async load(logger: Logger): Promise<void> {
    let text: string
    try {
      text = await readFile(this.#file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      logger.warn(`智能体文件不是合法 JSON，已忽略: ${this.#file}`)
      return
    }
    try {
      const { state, warnings } = normalizeAgentPresets(parsed as AgentPresetInput)
      for (const message of warnings) logger.warn(`${message}（${this.#file}）`)
      this.#state = state
    } catch (error) {
      logger.warn(`智能体文件内容不可用，已忽略: ${this.#file}`, error)
    }
  }

  async replace(state: AgentPresetState): Promise<void> {
    const payload: StoredFile = {
      version: 1,
      agents: state.agents,
      ...(state.defaultAgent ? { defaultAgent: state.defaultAgent } : {}),
    }
    await mkdir(dirname(this.#file), { recursive: true })
    const temp = `${this.#file}.tmp`
    await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    await rename(temp, this.#file)
    this.#state = structuredClone(state)
  }
}
