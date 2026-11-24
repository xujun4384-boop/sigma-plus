/**
 * 邮箱 MCP server（stdio）。
 *
 * 三个 provider 共用这一份实现，通过 MAIL_PROVIDER 选择：
 *   gmail   → 工具 gmail
 *   mail163 → 工具 mail_163
 *   wecom   → 工具 wecom_email
 *
 * 每个 provider 在市场里是独立 MCP 条目，有自己的凭据、默认服务器和配置面板；
 * 这里只负责 SMTP/IMAP 的公共逻辑与 provider 差异。
 */

import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, stat, writeFile } from 'node:fs/promises'
import net from 'node:net'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { ImapFlow } from 'imapflow'
import { simpleParser } from 'mailparser'
import nodemailer from 'nodemailer'
import {
  PROFILES,
  buildSearchQuery,
  clampInt,
  configAdvice,
  decodeHeader,
  formatAddressList,
  parseProxyUrl,
  providerConfig,
  sanitizeFilename,
  splitCommandArgs,
  statusOf,
} from './core.mjs'

const SERVER_INFO = { name: 'sigma-email', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const MAX_MESSAGE_BYTES = 30 * 1024 * 1024
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024
const MAX_TEXT_CHARS = 120000
const MAX_BODY_CHARS = 20000
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 50

const providerId = String(process.env.MAIL_PROVIDER || 'gmail').trim().toLowerCase()
const profile = PROFILES[providerId]
if (!profile) {
  process.stderr.write(`未知 MAIL_PROVIDER: ${providerId}（支持 gmail / mail163 / wecom）\n`)
  process.exit(1)
}

const config = providerConfig(profile)
const statusToolName = `${profile.tool}_status`
let proxyProcess = null
let proxyStartedByUs = false

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function isPortOpen(host, port, timeout = 900) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const done = (value) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(timeout)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function proxyStatus() {
  if (!config.proxyUrl) {
    return { configured: false, proxy_url: '', listening: false, command_configured: false, started_by_us: false }
  }
  let listening = false
  let error = ''
  try {
    const endpoint = parseProxyUrl(config.proxyUrl)
    listening = await isPortOpen(endpoint.host, endpoint.port)
  } catch (issue) {
    error = issue instanceof Error ? issue.message : String(issue)
  }
  return {
    configured: true,
    proxy_url: config.proxyUrl,
    listening,
    command_configured: Boolean(config.proxyCommand),
    started_by_us: proxyStartedByUs,
    ...(proxyProcess?.pid ? { pid: proxyProcess.pid } : {}),
    ...(error ? { error } : {}),
  }
}

async function killProxyProcess() {
  const child = proxyProcess
  proxyProcess = null
  proxyStartedByUs = false
  if (!child?.pid) return
  if (process.platform === 'win32') {
    await new Promise((resolve) => {
      execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve())
    })
    return
  }
  try {
    process.kill(child.pid, 'SIGTERM')
  } catch {
    // 进程可能已退出。
  }
}

async function proxyStart() {
  if (!config.proxyUrl) {
    return {
      available: false,
      reason: '未配置 GMAIL_PROXY_URL',
      message: '本机没有配置 Gmail 代理地址。国内访问 Gmail 需要代理；'
        + '请先在 MCP 设置 → Gmail → 配置 中填写代理地址，或手动打开代理后重试。',
    }
  }
  let endpoint
  try {
    endpoint = parseProxyUrl(config.proxyUrl)
  } catch (error) {
    return {
      available: false,
      proxy_url: config.proxyUrl,
      reason: error instanceof Error ? error.message : String(error),
      message: '代理地址不合法，请在 Gmail 配置里改成 http://127.0.0.1:端口 或 socks5://127.0.0.1:端口。',
    }
  }

  if (await isPortOpen(endpoint.host, endpoint.port)) {
    return {
      available: true,
      proxy_url: config.proxyUrl,
      already_running: true,
      started: false,
      message: '代理已在运行，本工具没有启动或关闭它。',
    }
  }
  if (!config.proxyCommand) {
    return {
      available: false,
      proxy_url: config.proxyUrl,
      reason: '代理端口未监听，且未配置 GMAIL_PROXY_COMMAND',
      message: '本机代理没有运行，也没有配置自动启动命令。请手动打开代理后重试；'
        + '如果这台电脑没有代理，Gmail 无法访问，直接把情况告诉用户即可。',
    }
  }
  if (!existsSync(config.proxyCommand)) {
    return {
      available: false,
      proxy_url: config.proxyUrl,
      reason: `代理启动命令不存在: ${config.proxyCommand}`,
      message: '请检查 GMAIL_PROXY_COMMAND 是否指向正确的代理客户端可执行文件。',
    }
  }

  let spawnError = null
  const child = spawn(config.proxyCommand, splitCommandArgs(config.proxyArgs), {
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  })
  child.once('error', (error) => {
    spawnError = error
  })
  child.unref()
  proxyProcess = child
  proxyStartedByUs = true

  const startedAt = Date.now()
  const deadline = startedAt + Math.max(1000, config.proxyStartTimeout)
  while (Date.now() < deadline) {
    await sleep(500)
    if (spawnError) break
    if (await isPortOpen(endpoint.host, endpoint.port)) {
      return {
        available: true,
        proxy_url: config.proxyUrl,
        started: true,
        already_running: false,
        pid: child.pid,
        waited_ms: Date.now() - startedAt,
        message: '代理已启动并端口就绪。',
      }
    }
    if (child.exitCode !== null) break
  }

  const reason = spawnError
    ? spawnError.message
    : '代理进程已启动，但端口在超时前没有就绪'
  await killProxyProcess()
  return {
    available: false,
    proxy_url: config.proxyUrl,
    reason,
    message: '代理没有成功就绪，已关闭本次启动的进程。'
      + '可能是代理客户端需要手动连接，或启动命令/端口配置不对；请检查后重试，或告诉用户本机代理不可用。',
  }
}

async function proxyStop() {
  if (!proxyStartedByUs || !proxyProcess) {
    return {
      stopped: false,
      reason: '代理不是由本工具启动的，保持原状',
      message: '如果代理本来就在运行，不要关闭它。',
    }
  }
  if (config.proxyStopCommand) {
    await new Promise((resolve) => {
      execFile(config.proxyStopCommand, [], { windowsHide: true }, () => resolve())
    })
  }
  await killProxyProcess()
  return { stopped: true, message: '已关闭本次任务启动的代理。' }
}

function ensureConfig() {
  if (!config.address || !config.authCode) {
    throw new Error(
      `未配置 ${profile.label} 凭据：请在 MCP 设置 → ${profile.label} → 配置 中填写 `
      + `${profile.env.address} 和 ${profile.env.auth}。${profile.hint}`,
    )
  }
}

function truncate(text, length) {
  const value = String(text ?? '')
  return value.length > length ? `${value.slice(0, length)}…` : value
}

function makeImapClient() {
  const client = new ImapFlow({
    host: config.imap.host,
    port: config.imap.port,
    secure: config.imap.secure,
    auth: { user: config.address, pass: config.authCode },
    clientInfo: { name: 'Sigma', version: '1.0.0' },
    logger: false,
    socketTimeout: 60000,
    greetingTimeout: 20000,
    ...(config.proxyUrl ? { proxy: config.proxyUrl } : {}),
  })
  // 连接被重置（如代理抖动）时 ImapFlow 会 emit 'error'；没有监听器会变成
  // 未捕获异常，让整个 MCP 进程退出，后续调用全部报“连接已关闭”。
  // 单次失败通过 connect/fetch 的 Promise 返回即可，这里只兜底避免进程崩溃。
  client.on('error', () => {})
  return client
}

async function withImap(folder, handler) {
  ensureConfig()
  const client = makeImapClient()
  try {
    await client.connect()
    if (folder) await client.mailboxOpen(folder)
    return await handler(client)
  } finally {
    try {
      await client.logout()
    } catch {
      // 连接可能已断开。
    }
  }
}

function messageSummary(message) {
  return {
    mail_id: String(message.uid),
    subject: decodeHeader(message.envelope?.subject ?? ''),
    from: formatAddressList(message.envelope?.from),
    to: formatAddressList(message.envelope?.to),
    date: message.internalDate ? new Date(message.internalDate).toISOString() : '',
    seen: message.flags?.has?.('\\Seen') ?? false,
    flagged: message.flags?.has?.('\\Flagged') ?? false,
    size: typeof message.size === 'number' ? message.size : 0,
  }
}

async function listMessages(folder, limit, offset) {
  return withImap(folder, async (client) => {
    const total = client.mailbox?.exists ?? 0
    const pageSize = clampInt(limit, 1, MAX_LIMIT, DEFAULT_LIMIT)
    const skip = clampInt(offset, 0, 100000, 0)
    const end = total - skip
    if (end < 1) return { folder, total, messages: [] }
    const start = Math.max(1, end - pageSize + 1)
    const messages = await client.fetchAll(`${start}:${end}`, {
      uid: true,
      envelope: true,
      flags: true,
      internalDate: true,
      size: true,
    })
    messages.reverse()
    return { folder, total, messages: messages.map(messageSummary) }
  })
}

async function readMessage(folder, mailId) {
  return withImap(folder, async (client) => {
    const uid = String(mailId)
    const meta = await client.fetchOne(uid, {
      uid: true,
      envelope: true,
      flags: true,
      internalDate: true,
      size: true,
    }, { uid: true })
    if (!meta) throw new Error(`邮件不存在: ${uid}`)
    if ((meta.size ?? 0) > MAX_MESSAGE_BYTES) {
      throw new Error(`邮件超过 ${Math.round(MAX_MESSAGE_BYTES / 1024 / 1024)}MB，拒绝读取`)
    }
    const full = await client.fetchOne(uid, { uid: true, source: true }, { uid: true })
    if (!full?.source) throw new Error(`无法读取邮件正文: ${uid}`)
    const parsed = await simpleParser(full.source)
    return {
      mail_id: uid,
      subject: parsed.subject ?? decodeHeader(meta.envelope?.subject ?? ''),
      from: formatAddressList(parsed.from?.value),
      to: formatAddressList(parsed.to?.value),
      cc: formatAddressList(parsed.cc?.value),
      date: parsed.date ? parsed.date.toISOString() : (meta.internalDate ? new Date(meta.internalDate).toISOString() : ''),
      flags: [...(meta.flags ?? [])],
      text: truncate(parsed.text ?? '', MAX_BODY_CHARS),
      html: truncate(parsed.html || '', MAX_BODY_CHARS),
      attachments: (parsed.attachments ?? []).map((item) => ({
        filename: item.filename ?? '',
        content_type: item.contentType ?? '',
        size: item.size ?? 0,
      })),
    }
  })
}

async function searchMessages(folder, query, queryFilter, limit, offset) {
  const searchObject = buildSearchQuery(query, queryFilter, profile)
  return withImap(folder, async (client) => {
    const uids = await client.search(searchObject, { uid: true })
    if (!uids || uids.length === 0) return { folder, total: 0, messages: [] }
    const sorted = [...uids].sort((left, right) => right - left)
    const skip = clampInt(offset, 0, 100000, 0)
    const pageSize = clampInt(limit, 1, MAX_LIMIT, DEFAULT_LIMIT)
    const page = sorted.slice(skip, skip + pageSize)
    if (page.length === 0) return { folder, total: sorted.length, messages: [] }
    const fetched = await client.fetchAll(page.join(','), {
      uid: true,
      envelope: true,
      flags: true,
      internalDate: true,
      size: true,
    }, { uid: true })
    const byUid = new Map(fetched.map((message) => [Number(message.uid), message]))
    return {
      folder,
      total: sorted.length,
      messages: page.map((uid) => byUid.get(uid)).filter(Boolean).map(messageSummary),
    }
  })
}

async function uniquePath(directory, filename) {
  const safe = sanitizeFilename(filename)
  let candidate = join(directory, safe)
  if (!existsSync(candidate)) return candidate
  const extensionIndex = safe.lastIndexOf('.')
  const stem = extensionIndex > 0 ? safe.slice(0, extensionIndex) : safe
  const extension = extensionIndex > 0 ? safe.slice(extensionIndex) : ''
  for (let index = 1; index < 1000; index += 1) {
    candidate = join(directory, `${stem}-${index}${extension}`)
    if (!existsSync(candidate)) return candidate
  }
  throw new Error(`无法为附件生成可用文件名: ${safe}`)
}

async function downloadAttachments(folder, mailId, attachmentName, saveDir) {
  return withImap(folder, async (client) => {
    const uid = String(mailId)
    const meta = await client.fetchOne(uid, { uid: true, size: true }, { uid: true })
    if (!meta) throw new Error(`邮件不存在: ${uid}`)
    if ((meta.size ?? 0) > MAX_MESSAGE_BYTES) {
      throw new Error(`邮件超过 ${Math.round(MAX_MESSAGE_BYTES / 1024 / 1024)}MB，拒绝下载`)
    }
    const full = await client.fetchOne(uid, { uid: true, source: true }, { uid: true })
    if (!full?.source) throw new Error(`无法读取邮件: ${uid}`)
    const parsed = await simpleParser(full.source)
    const all = parsed.attachments ?? []
    if (all.length === 0) throw new Error('这封邮件没有附件')

    const wanted = typeof attachmentName === 'string' ? attachmentName.trim() : ''
    let selected = all
    if (wanted) {
      const exact = all.filter((item) => (item.filename ?? '') === wanted)
      const fuzzy = exact.length > 0
        ? exact
        : all.filter((item) => (item.filename ?? '').toLowerCase().includes(wanted.toLowerCase()))
      if (fuzzy.length === 0) {
        throw new Error(`没有找到附件「${wanted}」。可用附件：${all.map((item) => item.filename).join('、')}`)
      }
      selected = fuzzy
    }

    const directory = saveDir
      ? (isAbsolute(saveDir) ? saveDir : resolve(process.cwd(), saveDir))
      : resolve(process.cwd(), 'mail_attachments')
    await mkdir(directory, { recursive: true })

    const saved = []
    const skipped = []
    for (const item of selected) {
      const filename = item.filename || `attachment-${saved.length + 1}`
      if ((item.size ?? 0) > MAX_ATTACHMENT_BYTES) {
        skipped.push({ filename, reason: '超过 25MB' })
        continue
      }
      const target = await uniquePath(directory, filename)
      await writeFile(target, item.content)
      saved.push({
        filename: basename(target),
        path: target,
        size: item.size ?? item.content?.length ?? 0,
        content_type: item.contentType ?? '',
      })
    }
    return { mail_id: uid, directory, saved, ...(skipped.length > 0 ? { skipped } : {}) }
  })
}

async function findTrash(client) {
  const boxes = await client.list()
  const trash = boxes.find((box) => String(box.specialUse ?? '').toLowerCase() === '\\trash')
  return trash?.path
}

async function deleteMessage(folder, mailId) {
  return withImap(folder, async (client) => {
    const uid = String(mailId)
    const trash = await findTrash(client)
    if (trash && trash !== folder) {
      const result = await client.messageMove(uid, trash, { uid: true })
      if (!result) throw new Error(`移动到回收站失败: ${uid}`)
      return { mail_id: uid, moved_to: trash, deleted: true }
    }
    const result = await client.messageDelete(uid, { uid: true })
    if (!result) throw new Error(`删除失败: ${uid}`)
    return { mail_id: uid, permanently_deleted: true, note: '没有找到回收站文件夹，已永久删除' }
  })
}

async function markMessage(folder, mailId, read) {
  return withImap(folder, async (client) => {
    const uid = String(mailId)
    const changed = read
      ? await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true })
      : await client.messageFlagsRemove(uid, ['\\Seen'], { uid: true })
    if (!changed) throw new Error(`标记失败: ${uid}`)
    return { mail_id: uid, seen: read }
  })
}

async function moveMessage(folder, mailId, targetFolder) {
  if (!targetFolder) throw new Error('move 需要 target_folder')
  return withImap(folder, async (client) => {
    const uid = String(mailId)
    const result = await client.messageMove(uid, targetFolder, { uid: true })
    if (!result) throw new Error(`移动失败: ${uid} → ${targetFolder}`)
    return { mail_id: uid, target_folder: targetFolder, moved: result.uidMap?.size ?? 1 }
  })
}

async function listFolders() {
  return withImap(undefined, async (client) => {
    const boxes = await client.list()
    return {
      folders: boxes.map((box) => ({
        path: box.path,
        name: box.name,
        special_use: box.specialUse ?? '',
        delimiter: box.delimiter ?? '',
      })),
    }
  })
}

async function sendMessage(args) {
  ensureConfig()
  const to = typeof args.to === 'string' ? args.to.trim() : ''
  const subject = typeof args.subject === 'string' ? args.subject.trim() : ''
  const body = typeof args.body === 'string' ? args.body : ''
  const html = typeof args.html === 'string' ? args.html : ''
  if (!to) throw new Error('send 需要 to')
  if (!subject) throw new Error('send 需要 subject')
  if (!body && !html) throw new Error('send 需要 body 或 html')

  const attachmentPaths = Array.isArray(args.attachments) ? args.attachments : []
  const resolved = []
  const missing = []
  for (const item of attachmentPaths) {
    if (typeof item !== 'string' || item.trim() === '') continue
    const full = isAbsolute(item) ? item : resolve(process.cwd(), item)
    if (!existsSync(full)) {
      missing.push(full)
      continue
    }
    const info = await stat(full)
    if (!info.isFile()) {
      missing.push(full)
      continue
    }
    resolved.push({ filename: basename(full), path: full })
  }
  if (missing.length > 0) {
    throw new Error(`附件不存在或不是文件：${missing.join('、')}`)
  }

  const transport = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure && config.smtp.port === 465,
    auth: { user: config.address, pass: config.authCode },
    connectionTimeout: 60000,
    greetingTimeout: 20000,
    socketTimeout: 60000,
    ...(config.proxyUrl ? { proxy: config.proxyUrl } : {}),
  })

  const info = await transport.sendMail({
    from: config.address,
    to,
    ...(args.cc ? { cc: args.cc } : {}),
    ...(args.bcc ? { bcc: args.bcc } : {}),
    subject,
    ...(body ? { text: body } : {}),
    ...(html ? { html } : {}),
    ...(resolved.length > 0 ? { attachments: resolved } : {}),
  })
  return {
    message_id: info.messageId ?? '',
    accepted: info.accepted ?? [],
    rejected: info.rejected ?? [],
    response: info.response ?? '',
  }
}

async function execute(args) {
  const action = typeof args.action === 'string' ? args.action : ''
  if (!profile.capabilities.includes(action)) {
    throw new Error(`不支持的操作: ${action || '(空)'}，支持: ${profile.capabilities.join(' / ')}`)
  }

  if (action === 'proxy_status') return proxyStatus()
  if (action === 'proxy_start') return proxyStart()
  if (action === 'proxy_stop') return proxyStop()

  if (action === 'config_advice') {
    const domain = typeof args.domain === 'string' && args.domain.trim()
      ? args.domain.trim()
      : (config.address.includes('@') ? config.address.split('@')[1] : '')
    return configAdvice(domain, args.env_type === 'xc' ? 'xc' : 'general')
  }

  ensureConfig()
  if (action === 'send') return sendMessage(args)
  if (action === 'list') return listMessages(args.folder || 'INBOX', args.limit, args.offset)
  if (action === 'read') {
    if (!args.mail_id) throw new Error('read 需要 mail_id')
    return readMessage(args.folder || 'INBOX', args.mail_id)
  }
  if (action === 'search') {
    return searchMessages(args.folder || 'INBOX', args.query, args.query_filter, args.limit, args.offset)
  }
  if (action === 'download') {
    if (!args.mail_id) throw new Error('download 需要 mail_id')
    return downloadAttachments(args.folder || 'INBOX', args.mail_id, args.attachment_name, args.save_dir)
  }
  if (action === 'delete') {
    if (!args.mail_id) throw new Error('delete 需要 mail_id')
    return deleteMessage(args.folder || 'INBOX', args.mail_id)
  }
  if (action === 'mark_read' || action === 'mark_unread') {
    if (!args.mail_id) throw new Error(`${action} 需要 mail_id`)
    return markMessage(args.folder || 'INBOX', args.mail_id, action === 'mark_read')
  }
  if (action === 'move') {
    if (!args.mail_id) throw new Error('move 需要 mail_id')
    return moveMessage(args.folder || 'INBOX', args.mail_id, args.target_folder)
  }
  if (action === 'folders') return listFolders()
  throw new Error(`未实现的操作: ${action}`)
}

const actionEnum = profile.capabilities

const TOOLS = [
  {
    name: profile.tool,
    description: `${profile.label}收发工具：SMTP 发信，IMAP 读取/搜索/管理邮件，支持纯文本/HTML、抄送密送、附件。`
      + `支持的操作：${actionEnum.join(' / ')}。`
      + `凭据在 MCP 设置 → ${profile.label} → 配置 中填写。${profile.hint}`
      + (profile.proxy
        ? ' Gmail 在国内通常需要代理：开始 Gmail 任务前先调用 proxy_start；'
          + '如果返回 available=false，直接把“本机没有可用代理，Gmail 无法访问”告诉用户，不要继续邮件操作，也不要把它当成任务失败。'
          + '任务结束时，只有 proxy_start 返回 started=true 才调用 proxy_stop；代理本来就在运行（already_running=true）时不要关闭它。'
        : '')
      + '邮件属于隐私：只操作用户明确要求的那封/那一批邮件，不要把无关邮件内容带进回答。'
      + '发送、删除、移动前先向用户确认收件人、主题、正文和目标文件夹。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: actionEnum, description: '操作类型' },
        to: { type: 'string', description: '收件人，多个用逗号/分号分隔（send）' },
        subject: { type: 'string', description: '主题（send）' },
        body: { type: 'string', description: '纯文本正文（send，与 html 至少一个）' },
        html: { type: 'string', description: 'HTML 正文（send）' },
        cc: { type: 'string', description: '抄送（send）' },
        bcc: { type: 'string', description: '密送（send）' },
        attachments: {
          type: 'array',
          items: { type: 'string' },
          description: '附件本地路径列表（send）',
        },
        folder: { type: 'string', description: '文件夹，默认 INBOX；Gmail 可用 [Gmail]/Sent Mail 等', default: 'INBOX' },
        limit: { type: 'integer', minimum: 1, maximum: MAX_LIMIT, description: `返回条数，默认 ${DEFAULT_LIMIT}，最大 ${MAX_LIMIT}` },
        offset: { type: 'integer', minimum: 0, description: '分页偏移，默认 0' },
        mail_id: { type: 'string', description: '邮件 UID（read/download/delete/mark/move）' },
        query: {
          type: 'string',
          description: 'IMAP 搜索串，例如 UNSEEN、SUBJECT "报告"、FROM "a@b.com" SINCE 2026-01-01；Gmail 可用 X-GM-RAW "has:attachment"',
        },
        query_filter: {
          type: 'object',
          description: '结构化搜索条件，优先级高于 query；例如 {"seen":false,"subject":"报告","since":"2026-01-01"}',
          additionalProperties: true,
        },
        target_folder: { type: 'string', description: '移动目标文件夹（move）' },
        attachment_name: { type: 'string', description: '只下载指定附件名；留空下载全部（download）' },
        save_dir: { type: 'string', description: '附件保存目录；默认当前目录下 mail_attachments' },
        domain: { type: 'string', description: '企业邮箱域名（config_advice）' },
        env_type: { type: 'string', enum: ['general', 'xc'], description: '通用或信创环境（config_advice）' },
      },
    },
  },
  {
    name: statusToolName,
    description: `查看 ${profile.label} 的配置状态：地址、SMTP/IMAP 服务器、凭据是否已配置。排障时先调用它。`,
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function respond(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

function textResult(text) {
  return { content: [{ type: 'text', text }] }
}

async function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') {
    respond(id, {
      protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
    return
  }
  if (method === 'notifications/initialized') return
  if (method === 'ping') {
    respond(id, {})
    return
  }
  if (method === 'tools/list') {
    respond(id, { tools: TOOLS })
    return
  }
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    try {
      if (name === statusToolName) {
        respond(id, textResult(JSON.stringify(statusOf(profile, config), null, 2)))
        return
      }
      if (name === profile.tool) {
        const result = await execute(args)
        const text = typeof result === 'string' ? result : JSON.stringify(result, null, 2)
        respond(id, textResult(text.length > MAX_TEXT_CHARS
          ? `${text.slice(0, MAX_TEXT_CHARS)}\n…（结果过长已截断，请缩小 limit 或分页）`
          : text))
        return
      }
      respond(id, { content: [{ type: 'text', text: `未知工具: ${String(name)}` }], isError: true })
    } catch (error) {
      respond(id, {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })
    }
    return
  }
  if (id !== undefined) respondError(id, -32601, `不支持的方法: ${String(method)}`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\n')
    if (newline < 0) break
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      respondError(null, -32700, 'JSON 解析失败')
      continue
    }
    void handle(message).catch((error) => {
      if (message?.id !== undefined) {
        respondError(message.id, -32603, error instanceof Error ? error.message : String(error))
      }
    })
  }
})
process.stdin.on('end', () => process.exit(0))
