/**
 * 邮件 MCP 的共享核心：provider 配置、搜索语法、地址解码、配置建议。
 *
 * 三个 provider 共用同一套 SMTP/IMAP 实现，只在默认服务器、凭据变量、
 * Gmail 扩展搜索、163 的 IMAP ID、企业微信的配置建议上不同。
 */

import libmime from 'libmime'
import { basename } from 'node:path'

export const PROFILES = {
  gmail: {
    id: 'gmail',
    tool: 'gmail',
    label: 'Gmail',
    smtp: { host: 'smtp.gmail.com', port: 465 },
    imap: { host: 'imap.gmail.com', port: 993 },
    env: {
      address: 'GMAIL_ADDRESS',
      auth: 'GMAIL_AUTH_CODE',
      smtpHost: 'GMAIL_SMTP_HOST',
      smtpPort: 'GMAIL_SMTP_PORT',
      imapHost: 'GMAIL_IMAP_HOST',
      imapPort: 'GMAIL_IMAP_PORT',
    },
    gmailRaw: true,
    configAdvice: false,
    hint: 'Gmail 需要 Google 账号的「应用专用密码」（16 位），不是登录密码；'
      + '国内访问 Gmail 的 IMAP/SMTP 需要代理。',
    proxy: {
      url: 'GMAIL_PROXY_URL',
      command: 'GMAIL_PROXY_COMMAND',
      args: 'GMAIL_PROXY_ARGS',
      startTimeout: 'GMAIL_PROXY_START_TIMEOUT_MS',
      stopCommand: 'GMAIL_PROXY_STOP_COMMAND',
    },
    capabilities: [
      'send', 'list', 'read', 'search', 'download', 'delete', 'mark_read', 'mark_unread', 'move', 'folders',
      'proxy_start', 'proxy_stop', 'proxy_status',
    ],
  },
  mail163: {
    id: 'mail163',
    tool: 'mail_163',
    label: '163 邮箱',
    smtp: { host: 'smtp.163.com', port: 465 },
    imap: { host: 'imap.163.com', port: 993 },
    env: {
      address: 'MAIL163_ADDRESS',
      auth: 'MAIL163_AUTH_CODE',
      smtpHost: 'MAIL163_SMTP_HOST',
      smtpPort: 'MAIL163_SMTP_PORT',
      imapHost: 'MAIL163_IMAP_HOST',
      imapPort: 'MAIL163_IMAP_PORT',
    },
    gmailRaw: false,
    configAdvice: false,
    hint: '163 需要网页版开启 SMTP/IMAP 后生成的「客户端授权码」，不是登录密码；'
      + '登录后会自动发送 IMAP ID，避免 Unsafe Login。',
    capabilities: ['send', 'list', 'read', 'search', 'download', 'delete', 'mark_read', 'mark_unread', 'move', 'folders'],
  },
  wecom: {
    id: 'wecom',
    tool: 'wecom_email',
    label: '企业微信邮箱',
    smtp: { host: 'smtp.exmail.qq.com', port: 465 },
    imap: { host: 'imap.exmail.qq.com', port: 993 },
    env: {
      address: 'WECOM_EMAIL_ADDRESS',
      auth: 'WECOM_EMAIL_AUTH_CODE',
      smtpHost: 'WECOM_EMAIL_SMTP_HOST',
      smtpPort: 'WECOM_EMAIL_SMTP_PORT',
      imapHost: 'WECOM_EMAIL_IMAP_HOST',
      imapPort: 'WECOM_EMAIL_IMAP_PORT',
    },
    gmailRaw: false,
    configAdvice: true,
    hint: '企业微信邮箱需要管理员在管理端开放 POP/SMTP 或 IMAP/SMTP 服务范围，'
      + '成员在网页版邮箱开启服务；开启安全登录时使用客户端授权码。信创环境使用 xc 前缀服务器。',
    capabilities: ['send', 'list', 'read', 'search', 'download', 'delete', 'mark_read', 'mark_unread', 'move', 'folders', 'config_advice'],
  },
}

export const XC_HOST_MAP = {
  'smtp.exmail.qq.com': 'xcsmtp.exmail.qq.com',
  'imap.exmail.qq.com': 'xcimap.exmail.qq.com',
  'pop.exmail.qq.com': 'xcpop.exmail.qq.com',
}

export function toInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

export function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/** 从环境变量读取当前 provider 的完整配置；host/port 缺省时回退到 profile 默认值。 */
export function providerConfig(profile, env = process.env) {
  const address = String(env[profile.env.address] ?? '').trim()
  const authCode = String(env[profile.env.auth] ?? '').trim()
  const smtpHost = String(env[profile.env.smtpHost] ?? '').trim() || profile.smtp.host
  const imapHost = String(env[profile.env.imapHost] ?? '').trim() || profile.imap.host
  return {
    address,
    authCode,
    smtp: { host: smtpHost, port: toInt(env[profile.env.smtpPort], profile.smtp.port), secure: true },
    imap: { host: imapHost, port: toInt(env[profile.env.imapPort], profile.imap.port), secure: true },
    proxyUrl: profile.proxy ? String(env[profile.proxy.url] ?? '').trim() : '',
    proxyCommand: profile.proxy ? String(env[profile.proxy.command] ?? '').trim() : '',
    proxyArgs: profile.proxy ? String(env[profile.proxy.args] ?? '').trim() : '',
    proxyStartTimeout: profile.proxy ? toInt(env[profile.proxy.startTimeout], 30000) : 0,
    proxyStopCommand: profile.proxy ? String(env[profile.proxy.stopCommand] ?? '').trim() : '',
  }
}

export function statusOf(profile, config) {
  return {
    provider: profile.id,
    tool: profile.tool,
    label: profile.label,
    configured: Boolean(config.address && config.authCode),
    address: config.address || '',
    smtp: config.smtp,
    imap: config.imap,
    capabilities: profile.capabilities,
    hint: profile.hint,
    ...(config.proxyUrl ? {
      proxy: {
        url: config.proxyUrl,
        command_configured: Boolean(config.proxyCommand),
        start_timeout_ms: config.proxyStartTimeout,
      },
    } : {}),
  }
}

/** 解析代理 URL，返回可探测的主机和端口。支持 http/https/socks/socks4/socks4a/socks5。 */
export function parseProxyUrl(value) {
  const url = new URL(String(value ?? '').trim())
  const protocol = url.protocol.toLowerCase()
  if (!['http:', 'https:', 'socks:', 'socks4:', 'socks4a:', 'socks5:'].includes(protocol)) {
    throw new Error(`不支持的代理协议: ${protocol}（支持 http/https/socks/socks5）`)
  }
  const port = Number(url.port)
    || (protocol.startsWith('socks') ? 1080 : (protocol === 'https:' ? 443 : 80))
  return { host: url.hostname, port, protocol }
}

/** 把配置里的参数字符串拆成数组，支持单双引号包裹的路径。 */
export function splitCommandArgs(value) {
  const args = []
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/gu
  let match
  while ((match = pattern.exec(String(value ?? ''))) !== null) {
    args.push(match[1] ?? match[2] ?? match[3] ?? '')
  }
  return args
}

export function decodeHeader(value) {
  if (!value) return ''
  try {
    return libmime.decodeWords(String(value))
  } catch {
    return String(value)
  }
}

export function formatAddress(entry) {
  if (!entry || typeof entry !== 'object') return ''
  const name = entry.name ? decodeHeader(entry.name) : ''
  const address = typeof entry.address === 'string' ? entry.address : ''
  if (name && address) return `${name} <${address}>`
  return address || name
}

export function formatAddressList(list) {
  return Array.isArray(list) ? list.map(formatAddress).filter(Boolean).join(', ') : ''
}

const FLAG_MAP = {
  ALL: {},
  UNSEEN: { seen: false },
  SEEN: { seen: true },
  ANSWERED: { answered: true },
  UNANSWERED: { answered: false },
  FLAGGED: { flagged: true },
  UNFLAGGED: { flagged: false },
  DELETED: { deleted: true },
  UNDELETED: { deleted: false },
  DRAFT: { draft: true },
  UNDRAFT: { draft: false },
}

const TEXT_KEYS = {
  SUBJECT: 'subject',
  FROM: 'from',
  TO: 'to',
  CC: 'cc',
  BCC: 'bcc',
  BODY: 'body',
  TEXT: 'text',
}

const DATE_KEYS = {
  SINCE: 'since',
  BEFORE: 'before',
  SENTON: 'sentOn',
  SENTSINCE: 'sentSince',
  SENTBEFORE: 'sentBefore',
}

const SIZE_KEYS = {
  LARGER: 'larger',
  SMALLER: 'smaller',
}

const FILTER_KEYS = new Set([
  'seq', 'answered', 'deleted', 'draft', 'flagged', 'seen', 'recent', 'new', 'old',
  'from', 'to', 'cc', 'bcc', 'subject', 'body', 'text',
  'since', 'before', 'sentOn', 'sentSince', 'sentBefore',
  'larger', 'smaller', 'header', 'gmraw', 'gmailraw', 'not', 'or',
])

function tokenize(raw) {
  const tokens = []
  const pattern = /"([^"]*)"|(\S+)/gu
  let match
  while ((match = pattern.exec(raw)) !== null) {
    tokens.push(match[1] !== undefined ? match[1] : match[2])
  }
  return tokens
}

/**
 * 把常见的 IMAP 搜索串转成 imapflow 的 SearchObject。
 * 支持：SEEN/UNSEEN/FLAGGED/...、SUBJECT/FROM/TO/CC/BODY/TEXT "值"、
 * SINCE/BEFORE/SENTON/SENTSINCE/SENTBEFORE 日期、LARGER/SMALLER 大小、
 * HEADER 字段 "值"、X-GM-RAW "..."（仅 Gmail）。
 * 不支持 OR/NOT/括号嵌套；需要时拆成多次搜索。
 */
export function buildSearchQuery(query, queryFilter, profile) {
  if (queryFilter !== undefined && queryFilter !== null) {
    if (typeof queryFilter !== 'object' || Array.isArray(queryFilter)) {
      throw new Error('query_filter 必须是对象')
    }
    if (typeof query === 'string' && query.trim() !== '') {
      throw new Error('query 和 query_filter 只能传一个')
    }
    return validateFilter(queryFilter, profile)
  }

  const raw = typeof query === 'string' ? query.trim() : ''
  if (!raw) throw new Error('search 需要 query 或 query_filter')

  const tokens = tokenize(raw)
  if (tokens.length === 0) throw new Error('query 不能为空')
  const result = {}

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    const upper = token.toUpperCase()

    if (upper === 'X-GM-RAW' || upper === 'GMAILRAW') {
      if (!profile.gmailRaw) throw new Error(`${profile.label} 不支持 X-GM-RAW 搜索`)
      const value = tokens[index + 1]
      if (value === undefined) throw new Error('X-GM-RAW 后面缺少搜索串')
      result.gmraw = value
      index += 1
      continue
    }
    if (FLAG_MAP[upper]) {
      Object.assign(result, FLAG_MAP[upper])
      continue
    }
    if (TEXT_KEYS[upper]) {
      const value = tokens[index + 1]
      if (value === undefined) throw new Error(`${token} 后面缺少搜索值`)
      result[TEXT_KEYS[upper]] = value
      index += 1
      continue
    }
    if (DATE_KEYS[upper]) {
      const value = tokens[index + 1]
      if (value === undefined) throw new Error(`${token} 后面缺少日期`)
      result[DATE_KEYS[upper]] = value
      index += 1
      continue
    }
    if (SIZE_KEYS[upper]) {
      const value = Number.parseInt(tokens[index + 1] ?? '', 10)
      if (!Number.isFinite(value)) throw new Error(`${token} 后面缺少数字`)
      result[SIZE_KEYS[upper]] = value
      index += 1
      continue
    }
    if (upper === 'HEADER') {
      const field = tokens[index + 1]
      const value = tokens[index + 2]
      if (!field || value === undefined) throw new Error('HEADER 需要「字段 值」两个参数')
      result.header = { ...(result.header ?? {}), [field]: value }
      index += 2
      continue
    }
    if (upper === 'NOT' || upper === 'OR' || token === '(' || token === ')') {
      throw new Error('搜索串暂不支持 NOT/OR/括号，请拆成多次 search')
    }
    throw new Error(`不认识的搜索条件: ${token}。支持 SEEN/UNSEEN/FLAGGED/SUBJECT/FROM/TO/CC/BODY/TEXT/SINCE/BEFORE/LARGER/SMALLER/HEADER/X-GM-RAW`)
  }
  return validateFilter(result, profile)
}

function validateFilter(filter, profile) {
  const output = {}
  for (const [key, value] of Object.entries(filter)) {
    if (!FILTER_KEYS.has(key)) throw new Error(`不支持的搜索字段: ${key}`)
    if ((key === 'gmraw' || key === 'gmailraw') && !profile.gmailRaw) {
      throw new Error(`${profile.label} 不支持 Gmail 原始搜索`)
    }
    if (key === 'header') {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('header 必须是对象，例如 {"X-Priority":"1"}')
      }
      output.header = value
      continue
    }
    output[key] = value
  }
  return output
}

export function sanitizeFilename(value) {
  const base = basename(String(value ?? '').replace(/\\/gu, '/'))
  const safe = base.replace(/[<>:"/\\|?*\u0000-\u001F]/gu, '_').trim()
  return safe || 'attachment'
}

export function configAdvice(domain, envType) {
  if (!domain) throw new Error('缺少域名参数 domain（或先配置邮箱地址）')
  const xc = envType === 'xc'
  const smtpHost = xc ? XC_HOST_MAP['smtp.exmail.qq.com'] : 'smtp.exmail.qq.com'
  const imapHost = xc ? XC_HOST_MAP['imap.exmail.qq.com'] : 'imap.exmail.qq.com'
  const popHost = xc ? XC_HOST_MAP['pop.exmail.qq.com'] : 'pop.exmail.qq.com'
  const lines = [
    `企业微信邮箱客户端配置推荐（${xc ? '信创环境' : '通用环境'}）`,
    `域名: ${domain}`,
    '',
    '【开启服务】',
    '  管理员: 企业微信管理端 → 协作 → 邮件 → 安全管理 → 客户端访问权限 → 开启 POP/SMTP 或 IMAP/SMTP 服务范围',
    '  成员: 网页版企业邮箱 → 设置 → 收发信设置 → 开启服务',
    '',
    '【IMAP/SMTP（推荐）】',
    `  接收服务器: ${imapHost} | 端口: 993 | 加密: SSL`,
    `  发送服务器: ${smtpHost} | 端口: 465 | 加密: SSL`,
    '',
    '【POP3/SMTP】',
    `  接收服务器: ${popHost} | 端口: 995 | 加密: SSL`,
    `  发送服务器: ${smtpHost} | 端口: 465 | 加密: SSL`,
  ]
  if (!xc) {
    lines.push('', '【Exchange】', '  服务器: ex.exmail.qq.com | 端口: 443 | 加密: SSL', '  注意: 信创邮箱不支持 Exchange 协议')
  }
  lines.push(
    '',
    '【认证】',
    `  用户名: 完整企业邮箱地址（如 name@${domain}）`,
    '  密码: 企业邮箱密码；若开启安全登录，需使用「客户端授权码」',
    '  授权码生成: 网页版企业邮箱 → 设置 → 邮箱绑定 → 生成客户端专用密码',
  )
  return lines.join('\n')
}
