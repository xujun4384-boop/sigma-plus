import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFile, unlink } from 'node:fs/promises'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

interface RpcResponse {
  id?: number
  result?: {
    content?: Array<{ type?: string; text?: string }>
    isError?: boolean
    tools?: Array<{ name?: string }>
    serverInfo?: { name?: string }
  }
  error?: { message?: string }
}

interface EmailProfile {
  id: string
  tool: string
  label: string
  smtp: { host: string; port: number }
  imap: { host: string; port: number }
  env: Record<string, string>
  gmailRaw: boolean
  capabilities: string[]
}

interface EmailCore {
  PROFILES: {
    gmail: EmailProfile
    mail163: EmailProfile
    wecom: EmailProfile
  }
  providerConfig(profile: EmailProfile, env: Record<string, string>): {
    address: string
    authCode: string
    smtp: { host: string; port: number; secure: boolean }
    imap: { host: string; port: number; secure: boolean }
  }
  buildSearchQuery(query: string | undefined, filter: unknown, profile: EmailProfile): Record<string, unknown>
  configAdvice(domain: string, envType: string): string
  sanitizeFilename(name: string): string
  parseProxyUrl(value: string): { host: string; port: number; protocol: string }
  splitCommandArgs(value: string): string[]
}

const coreUrl = pathToFileURL(join(process.cwd(), 'mcp', 'email', 'core.mjs')).href
let corePromise: Promise<EmailCore> | undefined
function loadCore(): Promise<EmailCore> {
  corePromise ??= import(coreUrl) as unknown as Promise<EmailCore>
  return corePromise
}

function cleanEnv(provider: string, overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(GMAIL_|MAIL163_|WECOM_EMAIL_|MAIL_PROVIDER)/u.test(key)) continue
    env[key] = value
  }
  env.MAIL_PROVIDER = provider
  Object.assign(env, overrides)
  return env
}

function startServer(provider: string, overrides: Record<string, string> = {}): {
  request(method: string, params?: unknown): Promise<RpcResponse>
  close(): void
} {
  const proc = spawn(process.execPath, [join(process.cwd(), 'mcp', 'email', 'index.mjs')], {
    env: cleanEnv(provider, overrides),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  const pending = new Map<number, (message: RpcResponse) => void>()
  const lines = createInterface({ input: proc.stdout })
  lines.on('line', (line) => {
    let message: RpcResponse
    try {
      message = JSON.parse(line) as RpcResponse
    } catch {
      return
    }
    if (typeof message.id !== 'number') return
    const resolve = pending.get(message.id)
    if (!resolve) return
    pending.delete(message.id)
    resolve(message)
  })
  let sequence = 0
  const request = (method: string, params?: unknown): Promise<RpcResponse> => new Promise((resolve, reject) => {
    const id = sequence + 1
    sequence = id
    pending.set(id, resolve)
    proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
    setTimeout(() => {
      if (pending.delete(id)) reject(new Error(`MCP 请求超时: ${method}`))
    }, 8000)
  })
  return {
    request,
    close: () => proc.kill(),
  }
}

test('email core：provider 默认值与凭据覆盖', async () => {
  const core = await loadCore()
  assert.equal(core.PROFILES.gmail.tool, 'gmail')
  assert.equal(core.PROFILES.mail163.tool, 'mail_163')
  assert.equal(core.PROFILES.wecom.tool, 'wecom_email')

  const gmail = core.providerConfig(core.PROFILES.gmail, {})
  assert.equal(gmail.smtp.host, 'smtp.gmail.com')
  assert.equal(gmail.imap.host, 'imap.gmail.com')
  assert.equal(gmail.address, '')

  const custom = core.providerConfig(core.PROFILES.wecom, {
    WECOM_EMAIL_ADDRESS: 'a@company.com',
    WECOM_EMAIL_AUTH_CODE: 'secret',
    WECOM_EMAIL_SMTP_HOST: 'xcsmtp.exmail.qq.com',
    WECOM_EMAIL_IMAP_PORT: '1993',
  })
  assert.equal(custom.address, 'a@company.com')
  assert.equal(custom.smtp.host, 'xcsmtp.exmail.qq.com')
  assert.equal(custom.imap.port, 1993)
})

test('email core：IMAP 搜索串与 Gmail 原始搜索', async () => {
  const core = await loadCore()
  const gmail = core.PROFILES.gmail
  assert.deepEqual(core.buildSearchQuery('UNSEEN', undefined, gmail), { seen: false })
  assert.deepEqual(
    core.buildSearchQuery('SUBJECT "报告" FROM "boss@example.com" SINCE 2026-01-01', undefined, gmail),
    { subject: '报告', from: 'boss@example.com', since: '2026-01-01' },
  )
  assert.deepEqual(
    core.buildSearchQuery('X-GM-RAW "has:attachment is:unread"', undefined, gmail),
    { gmraw: 'has:attachment is:unread' },
  )
  assert.deepEqual(
    core.buildSearchQuery(undefined, { seen: false, subject: '报告' }, gmail),
    { seen: false, subject: '报告' },
  )

  assert.throws(() => core.buildSearchQuery('X-GM-RAW "test"', undefined, core.PROFILES.mail163), /不支持 X-GM-RAW/u)
  assert.throws(() => core.buildSearchQuery('OR SEEN UNSEEN', undefined, gmail), /不支持 NOT\/OR/u)
  assert.throws(() => core.buildSearchQuery('UNKNOWN', undefined, gmail), /不认识的搜索条件/u)
})

test('email core：配置建议与文件名清理', async () => {
  const core = await loadCore()
  const general = core.configAdvice('company.com', 'general')
  assert.match(general, /smtp\.exmail\.qq\.com/u)
  assert.match(general, /Exchange/u)

  const xc = core.configAdvice('company.com', 'xc')
  assert.match(xc, /xcsmtp\.exmail\.qq\.com/u)
  assert.match(xc, /xcimap\.exmail\.qq\.com/u)
  assert.doesNotMatch(xc, /【Exchange】/u)

  assert.equal(core.sanitizeFilename('../../报告.pdf'), '报告.pdf')
  assert.equal(core.sanitizeFilename('a?b*.txt'), 'a_b_.txt')
})

for (const [provider, tool, envName] of [
  ['gmail', 'gmail', 'GMAIL_ADDRESS'],
  ['mail163', 'mail_163', 'MAIL163_ADDRESS'],
  ['wecom', 'wecom_email', 'WECOM_EMAIL_ADDRESS'],
] as const) {
  test(`email MCP：${provider} 未配置凭据时工具可见且报错明确`, async () => {
    const client = startServer(provider)
    try {
      const init = await client.request('initialize', { protocolVersion: '2024-11-05' })
      assert.equal(init.result?.serverInfo?.name, 'sigma-email')

      const list = await client.request('tools/list')
      assert.deepEqual(
        (list.result?.tools ?? []).map((item) => item.name).sort(),
        [tool, `${tool}_status`].sort(),
      )

      const status = await client.request('tools/call', { name: `${tool}_status`, arguments: {} })
      assert.match(status.result?.content?.[0]?.text ?? '', /"configured": false/u)

      const call = await client.request('tools/call', {
        name: tool,
        arguments: { action: 'list' },
      })
      assert.equal(call.result?.isError, true)
      assert.match(call.result?.content?.[0]?.text ?? '', new RegExp(envName, 'u'))
    } finally {
      client.close()
    }
  })
}

test('email MCP：企业微信 config_advice 不需要凭据', async () => {
  const client = startServer('wecom')
  try {
    const response = await client.request('tools/call', {
      name: 'wecom_email',
      arguments: { action: 'config_advice', domain: 'company.com', env_type: 'xc' },
    })
    const text = response.result?.content?.[0]?.text ?? ''
    assert.equal(response.result?.isError, undefined)
    assert.match(text, /xcsmtp\.exmail\.qq\.com/u)
    assert.match(text, /xcimap\.exmail\.qq\.com/u)
  } finally {
    client.close()
  }
})

test('email core：代理地址解析与启动参数拆分', async () => {
  const core = await loadCore()
  assert.deepEqual(core.parseProxyUrl('http://127.0.0.1:12450'), {
    host: '127.0.0.1',
    port: 12450,
    protocol: 'http:',
  })
  assert.deepEqual(core.parseProxyUrl('socks5://127.0.0.1'), {
    host: '127.0.0.1',
    port: 1080,
    protocol: 'socks5:',
  })
  assert.throws(() => core.parseProxyUrl('ftp://127.0.0.1:21'), /不支持的代理协议/u)
  assert.deepEqual(
    core.splitCommandArgs('--port 12450 --mode "fast mode" \'quiet mode\''),
    ['--port', '12450', '--mode', 'fast mode', 'quiet mode'],
  )
})

function parseToolText(response: RpcResponse): Record<string, unknown> {
  return JSON.parse(response.result?.content?.[0]?.text ?? '{}') as Record<string, unknown>
}

function isPortOpen(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    const done = (value: boolean) => {
      socket.destroy()
      resolve(value)
    }
    socket.setTimeout(800)
    socket.once('connect', () => done(true))
    socket.once('timeout', () => done(false))
    socket.once('error', () => done(false))
  })
}

async function waitForPortClosed(port: number, timeout = 4000): Promise<boolean> {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (!(await isPortOpen(port))) return true
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  return false
}

async function freePort(): Promise<number> {
  const server = net.createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as net.AddressInfo).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

test('email MCP：未配置代理时 proxy_start 返回不可用且不算错误', async () => {
  const client = startServer('gmail')
  try {
    const response = await client.request('tools/call', {
      name: 'gmail',
      arguments: { action: 'proxy_start' },
    })
    assert.equal(response.result?.isError, undefined)
    const result = parseToolText(response)
    assert.equal(result.available, false)
    assert.match(String(result.reason), /GMAIL_PROXY_URL/u)
  } finally {
    client.close()
  }
})

test('email MCP：代理已在运行时 proxy_start 不接管也不关闭', async () => {
  const server = net.createServer((socket) => socket.end())
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const port = (server.address() as net.AddressInfo).port
  const client = startServer('gmail', { GMAIL_PROXY_URL: `http://127.0.0.1:${port}` })
  try {
    const startResponse = await client.request('tools/call', {
      name: 'gmail',
      arguments: { action: 'proxy_start' },
    })
    assert.equal(startResponse.result?.isError, undefined)
    const start = parseToolText(startResponse)
    assert.equal(start.available, true)
    assert.equal(start.already_running, true)
    assert.equal(start.started, false)

    const status = parseToolText(await client.request('tools/call', {
      name: 'gmail',
      arguments: { action: 'proxy_status' },
    }))
    assert.equal(status.listening, true)
    assert.equal(status.started_by_us, false)

    const stop = parseToolText(await client.request('tools/call', {
      name: 'gmail',
      arguments: { action: 'proxy_stop' },
    }))
    assert.equal(stop.stopped, false)
    assert.equal(await isPortOpen(port), true)
  } finally {
    client.close()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test('email MCP：proxy_start 启动代理，proxy_stop 关闭本次启动的进程', async () => {
  const port = await freePort()
  const script = join(tmpdir(), `sigma-fake-proxy-${process.pid}-${Date.now()}.cjs`)
  await writeFile(
    script,
    "const net = require('node:net')\n"
      + 'const port = Number(process.argv[2])\n'
      + "net.createServer((socket) => socket.end()).listen(port, '127.0.0.1')\n",
    'utf8',
  )
  const client = startServer('gmail', {
    GMAIL_PROXY_URL: `http://127.0.0.1:${port}`,
    GMAIL_PROXY_COMMAND: process.execPath,
    GMAIL_PROXY_ARGS: `"${script}" ${port}`,
    GMAIL_PROXY_START_TIMEOUT_MS: '5000',
  })
  try {
    const startResponse = await client.request('tools/call', {
      name: 'gmail',
      arguments: { action: 'proxy_start' },
    })
    assert.equal(startResponse.result?.isError, undefined)
    const start = parseToolText(startResponse)
    assert.equal(start.available, true)
    assert.equal(start.started, true)
    assert.equal(start.already_running, false)
    assert.equal(typeof start.pid, 'number')

    const status = parseToolText(await client.request('tools/call', {
      name: 'gmail',
      arguments: { action: 'proxy_status' },
    }))
    assert.equal(status.listening, true)
    assert.equal(status.started_by_us, true)

    const stop = parseToolText(await client.request('tools/call', {
      name: 'gmail',
      arguments: { action: 'proxy_stop' },
    }))
    assert.equal(stop.stopped, true)
    assert.equal(await waitForPortClosed(port), true)
  } finally {
    client.close()
    await unlink(script).catch(() => {})
  }
})

