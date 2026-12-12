import { createServer } from 'node:http'

const APP_ID = process.env.SIGMA_APP_ID ?? ''
const HOST_URL = (process.env.SIGMA_HOST_URL ?? '').replace(/\/+$/u, '')
const HOST_TOKEN = process.env.SIGMA_HOST_TOKEN ?? ''
const APP_TOKEN = process.env.SIGMA_APP_TOKEN ?? ''
const MAX_BODY = 2 * 1024 * 1024

export function createApp() {
  let stateFn = () => ({})
  let uiHtml = ''
  const commands = new Map()

  const app = {
    state(fn) {
      stateFn = fn
    },
    command(name, fn) {
      commands.set(name, fn)
    },
    set ui(html) {
      uiHtml = html
    },
    async wake(type, payload, dedupeKey) {
      return callHost('/v1/wake', {
        type,
        payload: payload ?? null,
        ...(dedupeKey ? { dedupeKey } : {}),
      })
    },
    async tool(name, args) {
      const result = await callHost('/v1/tool', { name, args: args ?? {} })
      return result.data
    },
    async log(level, message, fields) {
      try {
        await callHost('/v1/log', {
          level,
          message,
          ...(fields ? { fields } : {}),
        })
      } catch (error) {
        console.error('[sigma-app] log failed:', error instanceof Error ? error.message : String(error))
      }
    },
    start() {
      const server = createServer((request, response) => {
        void handle(request, response).catch((error) => {
          sendJson(response, 500, {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          })
        })
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (typeof address !== 'object' || address === null) {
          console.error('[sigma-app] failed to resolve port')
          process.exit(1)
        }
        console.log(`SIGMA_APP_READY ${JSON.stringify({ port: address.port })}`)
      })
      const shutdown = () => {
        server.close(() => process.exit(0))
        setTimeout(() => process.exit(0), 2_000).unref()
      }
      process.on('SIGTERM', shutdown)
      process.on('SIGINT', shutdown)
      return app
    },
  }

  async function handle(request, response) {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')

    if (request.method === 'GET' && url.pathname === '/health') {
      sendJson(response, 200, { ok: true, appId: APP_ID })
      return
    }

    if (request.method === 'GET' && url.pathname === '/ui') {
      sendText(response, 200, uiHtml || '<!doctype html><meta charset="utf-8"><p>这个 App 还没有界面。</p>', 'text/html; charset=utf-8')
      return
    }

    if (request.method === 'GET' && url.pathname === '/ui-state') {
      sendJson(response, 200, { ok: true, state: await safeState() })
      return
    }

    if (!authorized(request)) {
      sendJson(response, 403, { ok: false, error: 'App token mismatch' })
      return
    }

    if (request.method === 'GET' && url.pathname === '/state') {
      sendJson(response, 200, { ok: true, state: await safeState() })
      return
    }

    if (request.method === 'POST' && url.pathname === '/command') {
      const body = await readJson(request)
      const name = typeof body.name === 'string' ? body.name : ''
      const args = isRecord(body.args) ? body.args : {}
      const handler = commands.get(name)
      if (!handler) {
        sendJson(response, 400, { ok: false, error: `Unknown command: ${name}` })
        return
      }
      try {
        const data = await handler(args)
        sendJson(response, 200, { ok: true, data: data ?? null })
      } catch (error) {
        sendJson(response, 500, {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        })
      }
      return
    }

    sendJson(response, 404, { ok: false, error: 'Not found' })
  }

  async function safeState() {
    try {
      return await stateFn()
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }

  return app
}

async function callHost(path, body) {
  if (!HOST_URL || !HOST_TOKEN || !APP_ID) {
    throw new Error('Missing SIGMA_HOST_URL / SIGMA_HOST_TOKEN / SIGMA_APP_ID')
  }
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(`${HOST_URL}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-sigma-app-id': APP_ID,
          'x-sigma-app-token': HOST_TOKEN,
        },
        body: JSON.stringify(body ?? {}),
      })
      const data = await response.json()
      if (!response.ok || data.ok === false) {
        throw new Error(data.error || `Host ${path} failed with HTTP ${response.status}`)
      }
      return data
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)))
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError))
}

function authorized(request) {
  return APP_TOKEN !== '' && request.headers['x-sigma-app-token'] === APP_TOKEN
}

async function readJson(request) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_BODY) throw new Error('Request body too large')
    chunks.push(buffer)
  }
  if (chunks.length === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) return {}
  return JSON.parse(text)
}

function sendJson(response, status, body) {
  sendText(response, status, JSON.stringify(body), 'application/json; charset=utf-8')
}

function sendText(response, status, text, contentType) {
  if (response.writableEnded) return
  response.writeHead(status, { 'content-type': contentType })
  response.end(text)
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
