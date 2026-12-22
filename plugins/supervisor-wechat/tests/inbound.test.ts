import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Kernel, createLogger } from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function waitFor(predicate: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await delay(30)
  }
  throw new Error('等待条件超时')
}

test('微信入站文字消息转交管家并把回复发回用户', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-wechat-inbound-'))
  const sent: Array<Record<string, unknown>> = []
  let updatesCalls = 0
  const server: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk.toString() })
    req.on('end', () => {
      if (req.url?.includes('/ilink/bot/getupdates')) {
        updatesCalls += 1
        res.writeHead(200, { 'content-type': 'application/json' })
        if (updatesCalls === 1) {
          res.end(JSON.stringify({
            ret: 0,
            msgs: [{
              message_id: 'msg-1',
              seq: 1,
              message_type: 1,
              from_user_id: 'owner@im.wechat',
              context_token: 'ctx-1',
              create_time_ms: Date.now(),
              item_list: [{ type: 1, text_item: { text: '你好管家' } }],
            }],
          }))
        } else {
          setTimeout(() => {
            if (!res.writableEnded) res.end(JSON.stringify({ ret: 0, msgs: [] }))
          }, 200)
        }
      } else if (req.url?.includes('/ilink/bot/sendmessage')) {
        sent.push(JSON.parse(body) as Record<string, unknown>)
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ ret: 0, message_id: 'sent-1' }))
      } else {
        res.writeHead(404)
        res.end()
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}`
  const wechatDir = join(home, 'supervisor', 'wechat')
  await mkdir(wechatDir, { recursive: true })
  await writeFile(join(wechatDir, 'account.json'), JSON.stringify({
    botToken: 'bot-token',
    baseUrl,
    userId: 'owner@im.wechat',
    botId: 'bot@im.bot',
    contextToken: 'ctx-old',
    savedAt: new Date().toISOString(),
  }), 'utf8')
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'provider-mock', path: join(projectRoot, 'plugins', 'provider-mock'), config: { turns: [{ text: '测试回复：管家收到' }] } },
      { id: 'agent-loop', path: join(projectRoot, 'packages', 'agent-loop') },
      {
        id: 'supervisor',
        path: join(projectRoot, 'plugins', 'supervisor'),
        config: {
          enabled: true,
          dailyAt: '22:00',
          model: { provider: 'mock', model: 'mock-1' },
          report: { notifyChannels: false },
        },
      },
      { id: 'supervisor-wechat', path: join(projectRoot, 'plugins', 'supervisor-wechat') },
    ],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    await waitFor(() => sent.length > 0)
    const envelope = sent[0] as { msg?: { to_user_id?: string; context_token?: string; item_list?: Array<{ text_item?: { text?: string } }> } }
    assert.equal(envelope.msg?.to_user_id, 'owner@im.wechat')
    assert.equal(envelope.msg?.context_token, 'ctx-1')
    const reply = envelope.msg?.item_list?.[0]?.text_item?.text ?? ''
    assert.match(reply, /测试回复：管家收到/u)
  } finally {
    await kernel.dispose()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(home, { recursive: true, force: true }).catch(() => undefined)
  }
})
