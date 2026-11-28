import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AgentPresetInput, AgentPresetState, Logger } from '@sigma-plus/core'
import { normalizeAgentPresets } from './domain.ts'

interface StoredFile {
  version: 1
  agents: unknown
  defaultAgent?: unknown
}

type ReadResult = 'loaded' | 'missing' | 'broken'

/**
 * 预置智能体的持久化：用户数据落全局单文件，原子替换写入。
 *
 * 仓库里另有一份出厂默认（`agents.default.json`，随代码走）：
 * 用户文件不存在或已损坏时回落到它，这样换一台机器、第一次启动就有可用的智能体；
 * 一旦用户在设置页保存，就写进用户文件，之后不再受仓库默认值影响。
 */
export class AgentPresetStore {
  readonly #file: string
  readonly #defaultFile: string | undefined
  #state: AgentPresetState = { agents: [] }

  constructor(homeDir: string, defaultFile?: string) {
    this.#file = join(homeDir, 'agents.json')
    this.#defaultFile = defaultFile
  }

  get file(): string {
    return this.#file
  }

  /** 每次返回副本：调用方修改草稿不会影响已保存的数据。 */
  get state(): AgentPresetState {
    return structuredClone(this.#state)
  }

  async load(logger: Logger): Promise<void> {
    const own = await this.#read(this.#file, logger, '智能体文件')
    if (own === 'loaded') return
    if (!this.#defaultFile) {
      if (own === 'broken') logger.warn('用户智能体文件不可用，且没有内置默认定义')
      return
    }
    const fallback = await this.#read(this.#defaultFile, logger, '内置智能体定义')
    if (fallback === 'loaded') {
      logger.info(`已载入内置默认智能体: ${this.#state.agents.length} 个（${this.#defaultFile}）`)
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

  async #read(file: string, logger: Logger, label: string): Promise<ReadResult> {
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing'
      logger.warn(`读取${label}失败，已跳过: ${file}`, error)
      return 'broken'
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      logger.warn(`${label}不是合法 JSON，已忽略: ${file}`)
      return 'broken'
    }
    try {
      const { state, warnings } = normalizeAgentPresets(parsed as AgentPresetInput)
      for (const message of warnings) logger.warn(`${message}（${file}）`)
      this.#state = state
      return 'loaded'
    } catch (error) {
      logger.warn(`${label}内容不可用，已忽略: ${file}`, error)
      return 'broken'
    }
  }
}
