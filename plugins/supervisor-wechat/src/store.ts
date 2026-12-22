import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

/** 微信通道的账号与登录状态。 */

export interface WechatAccount {
  /** 登录后下发的 bot token，签发消息时作为 Bearer 凭据。 */
  botToken: string
  /** 登录返回的 API 基址；后续 sendmessage 用这份而不是登录地址。 */
  baseUrl: string
  /** 扫码人（ilink_user_id）；V1 的默认接收人。 */
  userId?: string
  /** 机器人自身 id，用于日志与排障。 */
  botId?: string
  /**
   * 最近一次入站消息带回来的会话上下文；主动发送要靠它匹配。
   * 微信侧约 24 小时刷新一次，长期没有入站会失效。
   */
  contextToken?: string
  /** 最近一次收到入站消息的时间，用于判断上下文是否可能失效。 */
  lastInboundAt?: string
  savedAt: string
}

/** 发送失败的消息先落盘，等下一次入站刷新上下文后补发。 */
export interface OutboxItem {
  id: string
  to: string
  text: string
  createdAt: string
  reason?: string
}

export class WechatAccountStore {
  readonly #file: string

  constructor(homeDir: string) {
    this.#file = join(homeDir, 'supervisor', 'wechat', 'account.json')
  }

  get file(): string {
    return this.#file
  }

  async load(): Promise<WechatAccount | undefined> {
    try {
      const raw = JSON.parse(await readFile(this.#file, 'utf8')) as Partial<WechatAccount>
      if (typeof raw.botToken !== 'string' || raw.botToken === '') return undefined
      return {
        botToken: raw.botToken,
        baseUrl: typeof raw.baseUrl === 'string' && raw.baseUrl ? raw.baseUrl : '',
        ...(typeof raw.userId === 'string' && raw.userId ? { userId: raw.userId } : {}),
        ...(typeof raw.botId === 'string' && raw.botId ? { botId: raw.botId } : {}),
        ...(typeof raw.contextToken === 'string' && raw.contextToken ? { contextToken: raw.contextToken } : {}),
        ...(typeof raw.lastInboundAt === 'string' && raw.lastInboundAt ? { lastInboundAt: raw.lastInboundAt } : {}),
        savedAt: typeof raw.savedAt === 'string' ? raw.savedAt : new Date().toISOString(),
      }
    } catch {
      return undefined
    }
  }

  async save(account: WechatAccount): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    await writeFile(this.#file, JSON.stringify(account, null, 2), 'utf8')
  }

  async clear(): Promise<void> {
    try {
      await writeFile(this.#file, '{}', 'utf8')
    } catch {
      // 账号文件不存在时无需清理。
    }
  }
}

/** 已处理入站消息 id：空游标轮询可能重复返回旧消息，持久化去重避免重复回复。 */
export class WechatInboundStateStore {
  readonly #file: string
  readonly #limit: number

  constructor(homeDir: string, limit = 500) {
    this.#file = join(homeDir, 'supervisor', 'wechat', 'inbound-state.json')
    this.#limit = Math.max(1, limit)
  }

  get file(): string {
    return this.#file
  }

  async load(): Promise<string[]> {
    try {
      const raw = JSON.parse(await readFile(this.#file, 'utf8')) as { processedIds?: unknown }
      if (!Array.isArray(raw.processedIds)) return []
      return raw.processedIds
        .filter((id): id is string => typeof id === 'string' && id !== '')
        .slice(-this.#limit)
    } catch {
      return []
    }
  }

  async save(processedIds: readonly string[]): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    await writeFile(this.#file, JSON.stringify({ processedIds: processedIds.slice(-this.#limit) }, null, 2), 'utf8')
  }
}

/** 待补发队列：上下文失效时先存下来，等下一次入站刷新后按顺序补发。 */
export class WechatOutboxStore {
  readonly #file: string
  /** 队列上限，超出时丢最旧的，避免长期失效把文件撑大。 */
  readonly #limit: number

  constructor(homeDir: string, limit = 50) {
    this.#file = join(homeDir, 'supervisor', 'wechat', 'outbox.json')
    this.#limit = Math.max(1, limit)
  }

  get file(): string {
    return this.#file
  }

  async load(): Promise<OutboxItem[]> {
    try {
      const raw = JSON.parse(await readFile(this.#file, 'utf8')) as unknown
      if (!Array.isArray(raw)) return []
      return raw.filter((item): item is OutboxItem => (
        item !== null
        && typeof item === 'object'
        && typeof (item as OutboxItem).id === 'string'
        && typeof (item as OutboxItem).to === 'string'
        && typeof (item as OutboxItem).text === 'string'
      ))
    } catch {
      return []
    }
  }

  async save(items: readonly OutboxItem[]): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    await writeFile(this.#file, JSON.stringify(items.slice(-this.#limit), null, 2), 'utf8')
  }
}
