import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const STORAGE_VERSION = 1
/** 队列上限：超出后丢最旧的，避免长期离线把文件撑大。 */
const MAX_ITEMS = 200

export interface RemoteNotification {
  /** 单调递增的投递序号，设备按它确认水位。 */
  seq: number
  id: string
  title: string
  body: string
  kind: string
  at: string
  taskId?: string
  sessionId?: string
}

export type NotificationInput = Omit<RemoteNotification, 'seq' | 'id'>

interface StoredFile {
  version: number
  seq: number
  items: RemoteNotification[]
  /** 每台设备已确认到的 seq；缺失表示从未拉取过。 */
  acks: Record<string, number>
}

/**
 * 通知队列：电脑端产生，手机端按需拉取并确认水位。
 *
 * 只收「当前选中的电脑」的通知是手机端的行为——每台电脑各存一份队列，
 * 切到哪台就拉哪台，没被选中的那台自然处于积压状态。
 */
export class NotificationStore {
  readonly #file: string
  #state: StoredFile
  /** 串行写入：多个定时任务可能同时到点。 */
  #queue: Promise<void> = Promise.resolve()

  constructor(file: string) {
    this.#file = file
    this.#state = { version: STORAGE_VERSION, seq: 0, items: [], acks: {} }
  }

  get file(): string {
    return this.#file
  }

  async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.#file, 'utf8')
    } catch {
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text) as unknown
    } catch {
      return
    }
    if (!isRecord(parsed)) return
    const seq = typeof parsed.seq === 'number' && Number.isFinite(parsed.seq) ? parsed.seq : 0
    this.#state = {
      version: STORAGE_VERSION,
      seq,
      items: readItems(parsed.items),
      acks: readAcks(parsed.acks),
    }
  }

  async enqueue(input: NotificationInput): Promise<RemoteNotification> {
    const item: RemoteNotification = {
      seq: this.#state.seq + 1,
      id: randomUUID(),
      title: input.title,
      body: input.body,
      kind: input.kind,
      at: input.at,
      ...(input.taskId ? { taskId: input.taskId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    }
    this.#state.seq = item.seq
    this.#state.items.push(item)
    if (this.#state.items.length > MAX_ITEMS) {
      this.#state.items.splice(0, this.#state.items.length - MAX_ITEMS)
    }
    await this.save()
    return item
  }

  /** 某台设备还没确认的通知，按 seq 升序。 */
  pending(deviceId: string, limit = 50): RemoteNotification[] {
    const ack = this.#state.acks[deviceId] ?? 0
    return this.#state.items
      .filter((item) => item.seq > ack)
      .slice(0, Math.max(1, Math.min(limit, MAX_ITEMS)))
  }

  async ack(deviceId: string, seq: number): Promise<number> {
    const current = this.#state.acks[deviceId] ?? 0
    const next = Number.isFinite(seq) ? Math.max(current, Math.trunc(seq)) : current
    if (next === current) return current
    this.#state.acks[deviceId] = next
    await this.save()
    return next
  }

  async save(): Promise<void> {
    const run = async (): Promise<void> => {
      await mkdir(dirname(this.#file), { recursive: true })
      const temp = `${this.#file}.tmp`
      await writeFile(temp, `${JSON.stringify(this.#state, null, 2)}\n`, 'utf8')
      await rename(temp, this.#file)
    }
    const next = this.#queue.then(run, run)
    this.#queue = next.catch(() => undefined)
    return next
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readItems(value: unknown): RemoteNotification[] {
  if (!Array.isArray(value)) return []
  const items: RemoteNotification[] = []
  for (const row of value) {
    if (!isRecord(row)) continue
    const seq = typeof row.seq === 'number' ? Math.trunc(row.seq) : 0
    const id = typeof row.id === 'string' ? row.id : ''
    const title = typeof row.title === 'string' ? row.title : ''
    const at = typeof row.at === 'string' ? row.at : ''
    if (seq <= 0 || !id || !at) continue
    items.push({
      seq,
      id,
      title,
      body: typeof row.body === 'string' ? row.body : '',
      kind: typeof row.kind === 'string' ? row.kind : 'unknown',
      at,
      ...(typeof row.taskId === 'string' && row.taskId ? { taskId: row.taskId } : {}),
      ...(typeof row.sessionId === 'string' && row.sessionId ? { sessionId: row.sessionId } : {}),
    })
  }
  return items.sort((left, right) => left.seq - right.seq)
}

function readAcks(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {}
  const acks: Record<string, number> = {}
  for (const [deviceId, seq] of Object.entries(value)) {
    if (!deviceId || typeof seq !== 'number' || !Number.isFinite(seq)) continue
    acks[deviceId] = Math.trunc(seq)
  }
  return acks
}
