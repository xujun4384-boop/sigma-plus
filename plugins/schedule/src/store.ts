import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Logger } from '@sigma-plus/core'
import { isScheduleTask, type ScheduleTask } from './domain.ts'

interface StoredFile {
  version: 1
  tasks: ScheduleTask[]
}

/**
 * 定时任务的持久化：单个 JSON 文件，原子替换写入。
 * 读取宽松（坏行跳过），写入严格（整体覆盖）。
 */
export class ScheduleStore {
  readonly #file: string
  readonly #tasks = new Map<string, ScheduleTask>()

  constructor(homeDir: string) {
    this.#file = join(homeDir, 'schedule.json')
  }

  get file(): string {
    return this.#file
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
      logger.warn(`定时任务文件不是合法 JSON，已忽略: ${this.#file}`)
      return
    }
    const rows = (parsed as { tasks?: unknown } | undefined)?.tasks
    if (!Array.isArray(rows)) return
    let stripped = false
    for (const row of rows) {
      if (!isScheduleTask(row)) {
        logger.warn('定时任务记录损坏，已跳过一条')
        continue
      }
      // 旧版任务会快照创建时的模型路由；全局模型绑定后一律清除，执行时统一读取当前全局选择。
      const legacy = row as ScheduleTask & { provider?: unknown; model?: unknown; reasoning?: unknown }
      for (const key of ['provider', 'model', 'reasoning'] as const) {
        if (key in legacy) {
          delete legacy[key]
          stripped = true
        }
      }
      this.#tasks.set(row.id, legacy)
    }
    if (stripped) await this.save()
  }

  list(): ScheduleTask[] {
    return [...this.#tasks.values()]
  }

  get(id: string): ScheduleTask | undefined {
    return this.#tasks.get(id)
  }

  upsert(task: ScheduleTask): void {
    this.#tasks.set(task.id, task)
  }

  remove(id: string): boolean {
    return this.#tasks.delete(id)
  }

  async save(): Promise<void> {
    const payload: StoredFile = { version: 1, tasks: this.list() }
    await mkdir(dirname(this.#file), { recursive: true })
    const temp = `${this.#file}.tmp`
    await writeFile(temp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    await rename(temp, this.#file)
  }
}
