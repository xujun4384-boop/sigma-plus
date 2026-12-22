import crypto from 'node:crypto'

/**
 * 腾讯 iLink 微信 bot 协议的最小客户端。
 *
 * 覆盖管家需要的扫码登录、发送文本与入站文本拉取（含语音转文字字段）。
 * 图片、文件等媒体下载暂不实现。
 *
 * 协议来自腾讯官方 npm 包 @tencent-weixin/openclaw-weixin，
 * 这里按公开字段重新实现，不依赖 OpenClaw 宿主。
 */

export const DEFAULT_API_BASE_URL = 'https://ilinkai.weixin.qq.com'
export const DEFAULT_BOT_TYPE = '3'
export const DEFAULT_APP_ID = 'bot'
/**
 * 协议客户端版本：与腾讯官方插件保持一致。
 * 服务端会按这个版本决定能力（例如是否下发入站消息），
 * 所以它跟随协议而不是本插件自身的版本号。
 */
export const DEFAULT_CLIENT_VERSION = '2.4.10'

const DEFAULT_TIMEOUT_MS = 20_000

export interface WechatApiOptions {
  /** 登录阶段用 iLink 地址，发送阶段用账号下发的 baseUrl。 */
  baseUrl: string
  /** 登录后的 bot token。 */
  token?: string
  appId?: string
  /** 插件版本，用于 iLink-App-ClientVersion 与 base_info。 */
  clientVersion?: string
  timeoutMs?: number
}

export interface WechatQrCode {
  /** 二维码内容，扫码用。 */
  qrcode: string
  /** 二维码图片内容/链接，用于展示。 */
  qrcodeUrl: string
}

export interface WechatQrStatus {
  status: 'wait' | 'scaned' | 'confirmed' | 'expired' | 'scaned_but_redirect' | 'need_verifycode' | 'verify_code_blocked' | 'binded_redirect' | string
  botToken?: string
  baseUrl?: string
  userId?: string
  botId?: string
  redirectHost?: string
}

/** 入站消息投影：保留正文（文字/语音转文字）、消息 id 与刷新上下文需要的字段。 */
export interface WechatInboundMessage {
  /** 服务端消息 id（顶层 message_id 优先，缺失时回退 item 的 msg_id）。 */
  messageId?: string
  seq?: number
  /** 1=用户消息，2=机器人消息。 */
  messageType?: number
  fromUserId?: string
  contextToken?: string
  /** 文本内容；图片/文件等无文字时为 undefined。 */
  text?: string
  /** 服务端消息时间（毫秒时间戳）。 */
  createTimeMs?: number
  receivedAt: string
}

/** 解析 getUpdates 的 msgs：兼容 item_list 文本项与语音转文字，字段缺失时安全跳过。 */
export function parseInboundMessages(rawMsgs: unknown, now = new Date().toISOString()): WechatInboundMessage[] {
  if (!Array.isArray(rawMsgs)) return []
  const messages: WechatInboundMessage[] = []
  for (const raw of rawMsgs) {
    if (!raw || typeof raw !== 'object') continue
    const msg = raw as {
      message_id?: unknown
      seq?: unknown
      message_type?: unknown
      from_user_id?: unknown
      context_token?: unknown
      create_time_ms?: unknown
      item_list?: unknown
    }
    let text: string | undefined
    let itemMessageId: string | undefined
    if (Array.isArray(msg.item_list)) {
      for (const rawItem of msg.item_list) {
        if (!rawItem || typeof rawItem !== 'object') continue
        const item = rawItem as {
          type?: unknown
          msg_id?: unknown
          text_item?: { text?: unknown }
          voice_item?: { text?: unknown }
        }
        if (!itemMessageId && typeof item.msg_id === 'string' && item.msg_id.trim()) {
          itemMessageId = item.msg_id.trim()
        }
        if (text === undefined && item.type === 1 && typeof item.text_item?.text === 'string') {
          text = item.text_item.text
        }
        if (text === undefined && item.type === 3 && typeof item.voice_item?.text === 'string') {
          text = item.voice_item.text
        }
      }
    }
    const messageId = typeof msg.message_id === 'string' && msg.message_id.trim()
      ? msg.message_id.trim()
      : itemMessageId
    messages.push({
      ...(messageId ? { messageId } : {}),
      ...(typeof msg.seq === 'number' ? { seq: msg.seq } : {}),
      ...(typeof msg.message_type === 'number' ? { messageType: msg.message_type } : {}),
      ...(typeof msg.from_user_id === 'string' && msg.from_user_id ? { fromUserId: msg.from_user_id } : {}),
      ...(typeof msg.context_token === 'string' && msg.context_token ? { contextToken: msg.context_token } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(typeof msg.create_time_ms === 'number' ? { createTimeMs: msg.create_time_ms } : {}),
      receivedAt: now,
    })
  }
  return messages
}

/** 把 "1.2.3" 编码成 0x00MMNNPP，与服务端约定一致。 */
function encodeClientVersion(version: string): number {
  const parts = version.split('.').map((item) => Number.parseInt(item, 10))
  const major = parts[0] ?? 0
  const minor = parts[1] ?? 0
  const patch = parts[2] ?? 0
  return ((major & 0xff) << 16) | ((minor & 0xff) << 8) | (patch & 0xff)
}

/** X-WECHAT-UIN：随机 uint32 的十进制字符串再做 base64。 */
function randomWechatUin(): string {
  const value = crypto.randomBytes(4).readUInt32BE(0)
  return Buffer.from(String(value), 'utf8').toString('base64')
}

function buildHeaders(options: WechatApiOptions, withToken: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'iLink-App-Id': options.appId ?? DEFAULT_APP_ID,
    'iLink-App-ClientVersion': String(encodeClientVersion(options.clientVersion ?? DEFAULT_CLIENT_VERSION)),
  }
  if (withToken) {
    headers.AuthorizationType = 'ilink_bot_token'
    headers['X-WECHAT-UIN'] = randomWechatUin()
    if (options.token) headers.Authorization = `Bearer ${options.token}`
  }
  return headers
}

async function requestJson<T>(
  url: string,
  init: { method: 'GET' | 'POST'; headers: Record<string, string>; body?: string },
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1, timeoutMs))
  try {
    const response = await fetch(url, { ...init, signal: controller.signal })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`微信接口 ${init.method} ${url} 返回 ${response.status}: ${text.slice(0, 200)}`)
    }
    return JSON.parse(text) as T
  } finally {
    clearTimeout(timer)
  }
}

function joinUrl(baseUrl: string, endpoint: string): string {
  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`
  return new URL(endpoint, base).toString()
}

/** 申请登录二维码。 */
export async function fetchQrCode(
  options: WechatApiOptions & { botType?: string; localTokens?: readonly string[] },
): Promise<WechatQrCode> {
  const botType = options.botType ?? DEFAULT_BOT_TYPE
  const url = joinUrl(options.baseUrl, `ilink/bot/get_bot_qrcode?bot_type=${encodeURIComponent(botType)}`)
  const body = JSON.stringify({ local_token_list: [...(options.localTokens ?? [])] })
  const raw = await requestJson<{ qrcode?: string; qrcode_img_content?: string }>(
    url,
    { method: 'POST', headers: buildHeaders(options, false), body },
    options.timeoutMs,
  )
  const qrcode = raw.qrcode ?? ''
  const qrcodeUrl = raw.qrcode_img_content ?? qrcode
  if (!qrcode || !qrcodeUrl) throw new Error('微信登录接口未返回二维码')
  return { qrcode, qrcodeUrl }
}

/** 轮询扫码状态；服务端可能长轮询，因此超时视为 wait 而不是失败。 */
export async function pollQrStatus(
  options: WechatApiOptions & { qrcode: string; verifyCode?: string },
): Promise<WechatQrStatus> {
  let endpoint = `ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(options.qrcode)}`
  if (options.verifyCode) endpoint += `&verify_code=${encodeURIComponent(options.verifyCode)}`
  const url = joinUrl(options.baseUrl, endpoint)
  try {
    const raw = await requestJson<{
      status?: string
      bot_token?: string
      baseurl?: string
      ilink_user_id?: string
      ilink_bot_id?: string
      redirect_host?: string
    }>(url, { method: 'GET', headers: buildHeaders(options, false) }, options.timeoutMs ?? 40_000)
    return {
      status: raw.status ?? 'wait',
      ...(raw.bot_token ? { botToken: raw.bot_token } : {}),
      ...(raw.baseurl ? { baseUrl: raw.baseurl } : {}),
      ...(raw.ilink_user_id ? { userId: raw.ilink_user_id } : {}),
      ...(raw.ilink_bot_id ? { botId: raw.ilink_bot_id } : {}),
      ...(raw.redirect_host ? { redirectHost: raw.redirect_host } : {}),
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') return { status: 'wait' }
    throw error
  }
}

/** 发送一条文本消息，返回服务端消息 id。 */
export async function sendText(
  options: WechatApiOptions & { to: string; text: string; contextToken?: string },
): Promise<{ messageId?: string }> {
  if (!options.token) throw new Error('微信通道未登录，无法发送消息')
  const url = joinUrl(options.baseUrl, 'ilink/bot/sendmessage')
  const body = JSON.stringify({
    msg: {
      from_user_id: '',
      to_user_id: options.to,
      client_id: `sigma-supervisor-${crypto.randomUUID()}`,
      message_type: 2,
      message_state: 2,
      item_list: options.text ? [{ type: 1, text_item: { text: options.text } }] : [],
      ...(options.contextToken ? { context_token: options.contextToken } : {}),
    },
    base_info: {
      channel_version: options.clientVersion ?? DEFAULT_CLIENT_VERSION,
      bot_agent: `Sigma-Supervisor/${options.clientVersion ?? DEFAULT_CLIENT_VERSION}`,
    },
  })
  const raw = await requestJson<{ message_id?: string; ret?: number; errmsg?: string }>(
    url,
    { method: 'POST', headers: buildHeaders(options, true), body },
    options.timeoutMs,
  )
  if (typeof raw.ret === 'number' && raw.ret !== 0) {
    throw new Error(`微信发送失败 ret=${raw.ret} errmsg=${raw.errmsg ?? '(none)'}`)
  }
  return { ...(raw.message_id ? { messageId: raw.message_id } : {}) }
}

/**
 * 拉取一次入站消息。
 *
 * 保留发送者、context_token、到达时间、消息 id 与文本内容；
 * 去重与是否交给管家处理由通道插件决定。
 */
export async function getUpdates(
  options: WechatApiOptions & { cursor?: string; abortSignal?: AbortSignal },
): Promise<{ messages: WechatInboundMessage[]; cursor?: string; ret?: number; errmsg?: string }> {
  if (!options.token) throw new Error('微信通道未登录，无法拉取消息')
  const url = joinUrl(options.baseUrl, 'ilink/bot/getupdates')
  const body = JSON.stringify({
    get_updates_buf: options.cursor ?? '',
    base_info: {
      channel_version: options.clientVersion ?? DEFAULT_CLIENT_VERSION,
      bot_agent: `Sigma-Supervisor/${options.clientVersion ?? DEFAULT_CLIENT_VERSION}`,
    },
  })
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), Math.max(1, options.timeoutMs ?? 40_000))
  // 不使用 AbortSignal.any：部分运行时的组合信号不会把超时传播给 fetch。
  options.abortSignal?.addEventListener('abort', () => controller.abort(), { once: true })
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(options, true),
      body,
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`微信拉取消息返回 ${response.status}: ${text.slice(0, 200)}`)
    }
    const raw = JSON.parse(text) as {
      ret?: number
      errmsg?: string
      msgs?: unknown
      get_updates_buf?: string
    }
    const messages = parseInboundMessages(raw.msgs)
    return {
      messages,
      ...(raw.get_updates_buf ? { cursor: raw.get_updates_buf } : {}),
      ...(raw.ret === undefined ? {} : { ret: raw.ret }),
      ...(raw.errmsg ? { errmsg: raw.errmsg } : {}),
    }
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      // 长轮询超时是正常控制流：没有新消息。
      return { messages: [] }
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}
