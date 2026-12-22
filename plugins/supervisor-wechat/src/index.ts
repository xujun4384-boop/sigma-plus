import { createHash } from 'node:crypto'
import { join } from 'node:path'
import QRCode from 'qrcode'
import type { Context, JsonSchema, KernelPaths, PluginRpcRegistry } from '@sigma-plus/core'
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_APP_ID,
  DEFAULT_BOT_TYPE,
  DEFAULT_CLIENT_VERSION,
  fetchQrCode,
  getUpdates,
  pollQrStatus,
  sendText,
  type WechatInboundMessage,
  type WechatQrCode,
} from './ilink.ts'
import { openLocalFile, writeLoginPage, type LoginPageState } from './login-page.ts'
import {
  WechatAccountStore,
  WechatInboundStateStore,
  WechatOutboxStore,
  type OutboxItem,
  type WechatAccount,
} from './store.ts'

/**
 * 微信通道（ClawBot）。
 *
 * 定位：宿主对外通道。出站推送管家巡检/错误消息；入站解析用户文字消息交给管家对话，
 * 同时刷新会话上下文与补发队列。
 * - 不注册任何工具，普通会话的 LLM 完全看不到它；
 * - 登录页是自包含的本地 HTML，扫码后后台自动完成绑定；
 * - 登录与发送都走腾讯 iLink 的 HTTP 接口，不依赖 OpenClaw 宿主。
 *
 * 微信侧的限制：主动发送依赖用户最近一条入站消息带来的 context_token，
 * 约 24 小时刷新一次。管家每天汇报本身就相当于保活；长期无对话时，
 * 消息先进入补发队列，等用户随便发一句话刷新上下文后自动补发。
 */

export interface WechatConfig {
  appId?: string
  botType?: string
  apiBaseUrl?: string
  messageMaxChars?: number
  autoLoginPage?: boolean
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    appId: { type: 'string', default: DEFAULT_APP_ID, description: '请求头 iLink-App-Id' },
    botType: { type: 'string', default: DEFAULT_BOT_TYPE, description: '扫码登录的 bot_type' },
    apiBaseUrl: { type: 'string', default: DEFAULT_API_BASE_URL, description: '扫码与轮询使用的 iLink 地址' },
    messageMaxChars: { type: 'integer', minimum: 100, default: 3800, description: '单条微信消息的最大字符数' },
    autoLoginPage: { type: 'boolean', default: true, description: '未登录时自动生成并打开本地登录页' },
  },
}

export const inject = ['paths', 'rpc']

/** 协议客户端版本由 iLink 协议决定，跟随官方插件，而不是本插件自身版本。 */
const PLUGIN_VERSION = DEFAULT_CLIENT_VERSION
const LOGIN_TTL_MS = 5 * 60_000
const CONTEXT_TTL_MS = 24 * 60 * 60 * 1000
/** 启动前超过这段时间的入站消息视为历史遗留，不补答，避免升级/重启后集中回复旧消息。 */
const INBOUND_FRESH_MS = 10 * 60_000

/** 管家消息：与 supervisor 的通道契约保持一致，字段全部可选以免强耦合。 */
interface SupervisorMessage {
  kind?: 'alert' | 'daily'
  severity?: 'info' | 'warn' | 'error'
  title?: string
  markdown?: string
  at?: string
  /** 指定接收人；缺省用扫码登录的人。 */
  to?: string
}

/** 交给管家的入站消息（与 supervisor 的 SupervisorInboundMessage 对齐）。 */
interface SupervisorInboundMessage {
  text: string
  fromUserId?: string
  contextToken?: string
  messageId?: string
  receivedAt?: string
}

type SupervisorInboundHandler = (message: SupervisorInboundMessage) => Promise<string | void>

interface SupervisorChannel {
  id: string
  send(message: SupervisorMessage): Promise<void>
  onInbound?(handler: SupervisorInboundHandler): { dispose(): void }
}

interface ChannelRegistry {
  register(channel: SupervisorChannel): { dispose(): void }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function pad(value: number): string {
  return String(Math.trunc(Math.abs(value))).padStart(2, '0')
}

/** 面向用户的展示时间：按本机所在时区格式化（中国即北京时间）。 */
function formatDisplayTime(value: string): string {
  const ts = Date.parse(value)
  if (!Number.isFinite(ts)) return value
  const date = new Date(ts)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/** 判断失败是否属于“会话上下文失效”，这类错误值得进补发队列而不是直接丢弃。 */
function isContextFailure(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return /ret=-2\b|ret=-14\b|prepare failed|stale|session/i.test(message)
}

export async function apply(ctx: Context, config: WechatConfig): Promise<void> {
  const paths = ctx.require<KernelPaths>('paths')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const store = new WechatAccountStore(paths.homeDir)
  const outboxStore = new WechatOutboxStore(paths.homeDir)
  const inboundStateStore = new WechatInboundStateStore(paths.homeDir)
  const logger = ctx.logger
  const startedAt = Date.now()

  const appId = config.appId ?? DEFAULT_APP_ID
  const botType = config.botType ?? DEFAULT_BOT_TYPE
  const apiBaseUrl = config.apiBaseUrl ?? DEFAULT_API_BASE_URL
  const maxChars = Math.max(100, config.messageMaxChars ?? 3800)
  const autoLoginPage = config.autoLoginPage !== false

  const loginPageFile = join(paths.homeDir, 'supervisor', 'wechat', 'login.html')

  let account: WechatAccount | undefined = await store.load()
  let outbox: OutboxItem[] = await outboxStore.load()
  let processedInboundIds: string[] = await inboundStateStore.load()
  const processedInbound = new Set(processedInboundIds)
  let inboundHandler: SupervisorInboundHandler | undefined
  let inboundAbort: AbortController | undefined
  let inboundRunning = false
  let loginState: 'idle' | LoginPageState = 'idle'
  let loginRunning = false
  let loginAbort: AbortController | undefined

  if (account) logger.info(`微信通道已加载账号（${account.userId ?? '未知接收人'}）`)
  if (outbox.length > 0) logger.info(`微信通道有 ${outbox.length} 条待补发消息`)

  const sendOptions = (): { baseUrl: string; appId: string; clientVersion: string } => ({
    baseUrl: account?.baseUrl || apiBaseUrl,
    appId,
    clientVersion: PLUGIN_VERSION,
  })

  /** 拼装一条适合微信阅读的文本；超长时保留头部并提示截断。 */
  function composeText(message: SupervisorMessage): string {
    const lines: string[] = []
    if (message.title) lines.push(message.title)
    if (message.at) lines.push(`时间：${formatDisplayTime(message.at)}`)
    lines.push('')
    lines.push(message.markdown ?? '')
    const text = lines.join('\n').trim()
    if (text.length <= maxChars) return text
    return `${text.slice(0, maxChars)}\n\n…（内容过长已截断）`
  }

  async function persistAccount(next: WechatAccount): Promise<void> {
    account = next
    await store.save(next)
  }

  async function enqueue(item: OutboxItem): Promise<void> {
    outbox.push(item)
    if (outbox.length > 50) outbox = outbox.slice(-50)
    await outboxStore.save(outbox)
    logger.warn(`微信消息已进入补发队列（${outbox.length} 条待发）`)
  }

  /** 尝试补发队列；遇到上下文失效就停下，等下一次入站再继续。 */
  async function flushOutbox(): Promise<void> {
    if (!account || outbox.length === 0) return
    const remaining: OutboxItem[] = []
    for (let index = 0; index < outbox.length; index += 1) {
      const item = outbox[index]
      if (!item) continue
      try {
        await sendText({ ...sendOptions(), token: account.botToken, to: item.to, text: item.text })
      } catch (error) {
        remaining.push(item)
        if (isContextFailure(error)) {
          remaining.push(...outbox.slice(index + 1))
          break
        }
      }
    }
    const sent = outbox.length - remaining.length
    outbox = remaining
    await outboxStore.save(outbox)
    if (sent > 0) logger.info(`微信通道补发成功 ${sent} 条，剩余 ${outbox.length} 条`)
  }

  /** 带上下文发送；失败时进补发队列并抛出，让调用方知道本通道不可用。 */
  async function deliver(to: string, text: string, contextToken?: string): Promise<void> {
    if (!account) throw new Error('微信通道未登录：请先扫码登录')
    const token = contextToken || account.contextToken
    try {
      await sendText({
        ...sendOptions(),
        token: account.botToken,
        to,
        text,
        ...(token ? { contextToken: token } : {}),
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await enqueue({ id: `out-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, to, text, createdAt: new Date().toISOString(), reason })
      throw error
    }
  }

  /** 入站消息去重键：优先服务端 message_id，其次 seq，最后内容指纹。 */
  function inboundKey(message: WechatInboundMessage): string {
    if (message.messageId) return `id:${message.messageId}`
    if (typeof message.seq === 'number') return `seq:${message.seq}`
    const raw = `${message.fromUserId ?? ''}|${message.createTimeMs ?? ''}|${message.text ?? ''}`
    return `hash:${createHash('sha1').update(raw).digest('hex')}`
  }

  async function markInboundProcessed(key: string): Promise<void> {
    if (processedInbound.has(key)) return
    processedInbound.add(key)
    processedInboundIds.push(key)
    if (processedInboundIds.length > 500) {
      for (const removed of processedInboundIds.splice(0, processedInboundIds.length - 500)) {
        processedInbound.delete(removed)
      }
    }
    await inboundStateStore.save(processedInboundIds).catch((error) => {
      logger.warn(`微信通道保存入站去重状态失败：${error instanceof Error ? error.message : String(error)}`)
    })
  }

  /** 处理一条入站消息：只接受扫码绑定用户的文字消息，去重后交给管家并回复。 */
  async function processInboundMessage(message: WechatInboundMessage): Promise<void> {
    if (!account) return
    if (message.messageType === 2) return
    if (account.botId && message.fromUserId === account.botId) return
    if (account.userId && message.fromUserId && message.fromUserId !== account.userId) {
      logger.warn('微信通道忽略非绑定用户的入站消息')
      return
    }
    const key = inboundKey(message)
    if (processedInbound.has(key)) return
    // 启动前遗留的旧消息：不回复也不转交管家，避免升级/重启后集中补答历史消息。
    if (typeof message.createTimeMs === 'number' && message.createTimeMs < startedAt - INBOUND_FRESH_MS) {
      await markInboundProcessed(key)
      logger.info('微信通道跳过启动前的旧入站消息')
      return
    }
    const text = (message.text ?? '').trim()
    if (!text) {
      await markInboundProcessed(key)
      logger.info('微信通道收到非文本入站消息，已忽略')
      const to = message.fromUserId || account.userId
      if (to) {
        await deliver(to, '目前只支持文字消息，请用文字描述你的问题。', message.contextToken).catch(() => undefined)
      }
      return
    }
    const handler = inboundHandler
    if (!handler) {
      await markInboundProcessed(key)
      logger.warn('管家入站处理器尚未就绪，本次消息未处理')
      return
    }
    logger.info(`微信通道收到用户文字消息（${text.length} 字${message.messageId ? `，id=${message.messageId}` : ''}），转交管家处理`)
    const to = message.fromUserId || account.userId
    let reply: string | void
    try {
      reply = await handler({
        text,
        ...(message.messageId ? { messageId: message.messageId } : {}),
        ...(message.fromUserId ? { fromUserId: message.fromUserId } : {}),
        ...(message.contextToken ? { contextToken: message.contextToken } : {}),
        receivedAt: message.receivedAt,
      })
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      logger.warn(`管家处理入站消息失败：${reason}`)
      reply = `管家处理消息失败：${reason}`
    }
    if (!to) {
      logger.warn('微信通道缺少回复接收人，管家回复未发出')
      await markInboundProcessed(key)
      return
    }
    if (typeof reply === 'string' && reply.trim()) {
      try {
        await deliver(to, composeText({ markdown: reply }), message.contextToken)
        logger.info(`微信通道已回复用户（${reply.length} 字）`)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        logger.warn(`微信通道回复发送失败（已进入补发队列）：${reason}`)
      }
    } else {
      logger.warn('管家返回空回复，未发送微信消息')
    }
    // 回复处理完再标记已处理：中途重启时若服务端重新投递，还能再次回复而不是静默丢失。
    await markInboundProcessed(key)
  }

  /**
   * 入站轮询循环：刷新 context_token、补发队列，并把用户文字消息转交管家对话。
   * 空游标重连可能重复返回旧消息，由 processedInbound 持久化去重兜底。
   */
  async function inboundLoop(signal: AbortSignal): Promise<void> {
    let failures = 0
    while (!signal.aborted) {
      if (!account) {
        await sleep(5_000)
        continue
      }
      try {
        const result = await getUpdates({
          ...sendOptions(),
          token: account.botToken,
          // 不使用游标：空游标每次都能拿到最近的未读消息；
          // 服务端返回的 get_updates_buf 会让后续长轮询挂起且不投递。
          timeoutMs: 20_000,
          abortSignal: signal,
        })
        if (result.ret !== undefined && result.ret !== 0) {
          // -14 表示 token/会话过期：拉长退避，等账号重新登录。
          failures += 1
          await sleep(result.ret === -14 ? 60_000 : 5_000)
          continue
        }
        failures = 0
        if (!account) continue
        let latest: { contextToken?: string; receivedAt: string } | undefined
        for (const message of result.messages) {
          if (message.contextToken) latest = message
        }
        if (latest?.contextToken) {
          const changed = latest.contextToken !== account.contextToken
          await persistAccount({ ...account, contextToken: latest.contextToken, lastInboundAt: latest.receivedAt })
          if (changed) logger.info('微信通道上下文已刷新')
        } else if (result.messages.length > 0) {
          await persistAccount({ ...account, lastInboundAt: result.messages[result.messages.length - 1]?.receivedAt ?? new Date().toISOString() })
        }
        if (result.messages.length > 0) {
          logger.info(`微信通道收到 ${result.messages.length} 条入站消息`)
          await flushOutbox()
          for (const message of result.messages) {
            if (signal.aborted) break
            await processInboundMessage(message)
          }
        }
      } catch (error) {
        if (signal.aborted) return
        failures += 1
        logger.warn(`微信通道入站轮询失败（${failures}）: ${error instanceof Error ? error.message : String(error)}`)
        await sleep(failures >= 3 ? 30_000 : 2_000)
      }
    }
  }

  function startInboundLoop(): void {
    if (inboundRunning) return
    inboundRunning = true
    inboundAbort = new AbortController()
    void inboundLoop(inboundAbort.signal).finally(() => {
      inboundRunning = false
    })
    logger.info('微信通道入站轮询已启动（刷新上下文、补发队列并转交管家对话）')
  }

  function stopInboundLoop(): void {
    loginAbort?.abort()
    loginAbort = undefined
    inboundAbort?.abort()
    inboundAbort = undefined
    inboundRunning = false
  }

  /**
   * 登录流程：生成二维码登录页并后台轮询。
   * 页面是自包含 HTML，每 3 秒自动刷新；状态变化时插件重写文件。
   */
  async function beginLogin(): Promise<{ qrcodeUrl: string; loginPage: string; expiresInMs: number }> {
    if (loginRunning) {
      logger.info('微信通道登录已在进行中，复用当前登录页')
      return { qrcodeUrl: '', loginPage: loginPageFile, expiresInMs: LOGIN_TTL_MS }
    }
    loginRunning = true
    loginState = 'waiting'
    loginAbort = new AbortController()
    try {
      const qr: WechatQrCode = await fetchQrCode({ baseUrl: apiBaseUrl, appId, clientVersion: PLUGIN_VERSION, botType })
      const image = await QRCode.toDataURL(qr.qrcodeUrl, { margin: 1, width: 320 })
      await writeLoginPage({ file: loginPageFile, state: 'waiting', qrcodeImage: image })
      logger.info(`微信通道等待扫码，登录页：${loginPageFile}`)
      if (autoLoginPage) openLocalFile(loginPageFile)
      void pollLogin(qr, image, loginAbort.signal)
      return { qrcodeUrl: qr.qrcodeUrl, loginPage: loginPageFile, expiresInMs: LOGIN_TTL_MS }
    } catch (error) {
      loginRunning = false
      loginState = 'error'
      await writeLoginPage({
        file: loginPageFile,
        state: 'error',
        message: error instanceof Error ? error.message : String(error),
      }).catch(() => undefined)
      throw error
    }
  }

  async function pollLogin(qr: WechatQrCode, image: string, signal: AbortSignal): Promise<void> {
    const deadline = Date.now() + LOGIN_TTL_MS
    let scanned = false
    try {
      while (!signal.aborted && Date.now() < deadline) {
        try {
          const status = await pollQrStatus({ baseUrl: apiBaseUrl, appId, clientVersion: PLUGIN_VERSION, qrcode: qr.qrcode })
          if (status.status === 'confirmed' && status.botToken) {
            await persistAccount({
              botToken: status.botToken,
              baseUrl: status.baseUrl ?? apiBaseUrl,
              ...(status.userId ? { userId: status.userId } : {}),
              ...(status.botId ? { botId: status.botId } : {}),
              savedAt: new Date().toISOString(),
            })
            loginState = 'success'
            await writeLoginPage({ file: loginPageFile, state: 'success' })
            startInboundLoop()
            logger.info(`微信通道登录成功（${account?.userId ?? '未知接收人'}）`)
            return
          }
          if (status.status === 'expired' || status.status === 'binded_redirect') {
            loginState = 'expired'
            await writeLoginPage({ file: loginPageFile, state: 'expired' })
            logger.warn('微信通道登录二维码已过期')
            return
          }
          if (status.status === 'scaned' && !scanned) {
            scanned = true
            loginState = 'scanned'
            await writeLoginPage({ file: loginPageFile, state: 'scanned', qrcodeImage: image })
            logger.info('微信通道已扫码，等待手机确认')
          }
        } catch (error) {
          logger.warn(`微信通道登录轮询失败：${error instanceof Error ? error.message : String(error)}`)
        }
        await sleep(2_500)
      }
      if (!signal.aborted) {
        loginState = 'expired'
        await writeLoginPage({ file: loginPageFile, state: 'expired' })
        logger.warn('微信通道登录超时，二维码已失效')
      }
    } finally {
      loginRunning = false
    }
  }

  ctx.effect(() => () => stopInboundLoop())
  if (account) startInboundLoop()

  const channel: SupervisorChannel = {
    id: 'wechat',
    async send(message: SupervisorMessage): Promise<void> {
      const to = message.to?.trim() || account?.userId
      if (!to) throw new Error('微信通道缺少接收人：登录结果里没有扫码用户 id')
      await deliver(to, composeText(message))
    },
    onInbound(handler: SupervisorInboundHandler): { dispose(): void } {
      inboundHandler = handler
      return {
        dispose() {
          if (inboundHandler === handler) inboundHandler = undefined
        },
      }
    },
  }

  // 通道注册表由 supervisor 插件提供，可能晚于本插件加载。
  let registration: { dispose(): void } | undefined
  const syncRegistry = (): void => {
    const registry = ctx.get<ChannelRegistry>('supervisor-channels')
    if (!registry) {
      registration?.dispose()
      registration = undefined
      return
    }
    if (!registration) {
      registration = registry.register(channel)
      logger.info('微信通道已注册到管家通道表')
    }
  }
  syncRegistry()
  const serviceListener = ctx.onServiceChange(syncRegistry)
  ctx.effect(() => () => {
    serviceListener.dispose()
    registration?.dispose()
  })

  ctx.effect(() => rpc.register(ctx, 'login_start', {
    description: '生成二维码登录页并开始后台轮询，返回页面路径',
    async execute(): Promise<{ qrcodeUrl: string; loginPage: string; expiresInMs: number }> {
      return beginLogin()
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'login_status', {
    description: '查看登录流程状态与登录页路径',
    execute(): { state: string; loginPage: string; pending: boolean; connected: boolean } {
      return {
        state: loginState,
        loginPage: loginPageFile,
        pending: loginRunning,
        connected: account !== undefined,
      }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'status', {
    description: '查看微信通道连接状态与补发队列',
    execute(): {
      connected: boolean
      userId?: string
      savedAt?: string
      contextValid: boolean
      lastInboundAt?: string
      pendingOutbox: number
      accountFile: string
      outboxFile: string
      loginPage: string
    } {
      const lastInbound = account?.lastInboundAt ? Date.parse(account.lastInboundAt) : Number.NaN
      return {
        connected: account !== undefined,
        ...(account?.userId ? { userId: account.userId } : {}),
        ...(account?.savedAt ? { savedAt: account.savedAt } : {}),
        contextValid: Number.isFinite(lastInbound) && Date.now() - lastInbound < CONTEXT_TTL_MS,
        ...(account?.lastInboundAt ? { lastInboundAt: account.lastInboundAt } : {}),
        pendingOutbox: outbox.length,
        accountFile: store.file,
        outboxFile: outboxStore.file,
        loginPage: loginPageFile,
      }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'sendTest', {
    description: '发送一条测试消息，确认通道可用',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { text: { type: 'string' } },
    },
    async execute(payload: { text?: string } | undefined): Promise<{ sent: boolean; to: string }> {
      if (!account) throw new Error('微信通道未登录：请先扫码登录')
      const to = account.userId
      if (!to) throw new Error('微信通道缺少接收人：登录结果里没有扫码用户 id')
      await deliver(to, payload?.text?.trim() || 'Sigma Plus 管家通道测试消息')
      return { sent: true, to }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'flush', {
    description: '立即尝试补发积压消息',
    async execute(): Promise<{ pending: number }> {
      await flushOutbox()
      return { pending: outbox.length }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'logout', {
    description: '清除本地微信账号，断开通道',
    async execute(): Promise<{ connected: false }> {
      stopInboundLoop()
      account = undefined
      await store.clear()
      return { connected: false }
    },
  }))

  if (!account) {
    logger.info('微信通道未登录，生成登录页')
    void beginLogin().catch((error) => {
      logger.warn(`微信通道生成登录页失败：${error instanceof Error ? error.message : String(error)}`)
    })
  }

  logger.info('微信通道插件就绪（出站推送 + 入站文字对话）')
}
