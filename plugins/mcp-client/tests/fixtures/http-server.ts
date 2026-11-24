/**
 * 测试用最小 MCP server，同时覆盖两种远程传输：
 * - POST /mcp      Streamable HTTP（JSON 响应）
 * - GET /sse      旧版 HTTP+SSE（endpoint 事件 + POST /messages）
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'

interface RpcMessage {
  jsonrpc?: '2.0'
  id?: number | string
  method?: string
  params?: unknown
}

interface RpcReply {
  jsonrpc: '2.0'
  id?: number | string
  result?: unknown
  error?: { code: number; message: string }
}

export interface McpFixtureServer {
  httpUrl: string
  sseUrl: string
  received: string[]
  close(): Promise<void>
}

export async function startMcpFixture(options: { token?: string } = {}): Promise<McpFixtureServer> {
  const streams = new Set<ServerResponse>()
  const received: string[] = []

  const server = createServer((request, response) => {
    void handle(request, response).catch((error: unknown) => {
      response.writeHead(500, { 'content-type': 'text/plain' })
      response.end(error instanceof Error ? error.message : String(error))
    })
  })

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const authorized = options.token === undefined
      || request.headers.authorization === `Bearer ${options.token}`
    if (!authorized) {
      response.writeHead(401, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error: 'unauthorized' }))
      return
    }

    if (request.method === 'GET' && url.pathname === '/sse') {
      response.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      })
      response.write('event: endpoint\ndata: /messages\n\n')
      streams.add(response)
      response.on('close', () => streams.delete(response))
      return
    }

    if (request.method !== 'POST') {
      response.writeHead(404).end()
      return
    }

    const message = JSON.parse(await readBody(request)) as RpcMessage
    if (message.method) received.push(message.method)

    if (url.pathname === '/sse' || url.pathname === '/messages') {
      // 旧版 SSE：POST 只确认收到，真正的响应走 SSE 流。
      response.writeHead(202, { 'content-type': 'text/plain' })
      response.end()
      const reply = replyTo(message)
      if (reply) broadcast(streams, reply)
      return
    }

    if (url.pathname === '/mcp') {
      const reply = replyTo(message)
      if (!reply) {
        response.writeHead(202, { 'content-type': 'text/plain' })
        response.end()
        return
      }
      if (url.searchParams.get('stream') === '1') {
        // Streamable HTTP 也允许用 SSE 帧返回单次响应。
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'mcp-session-id': 'fixture-session',
        })
        response.end(`event: message\ndata: ${JSON.stringify(reply)}\n\n`)
        return
      }
      response.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'fixture-session',
      })
      response.end(JSON.stringify(reply))
      return
    }

    response.writeHead(404).end()
  }

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const { port } = server.address() as { port: number }
  const origin = `http://127.0.0.1:${port}`

  return {
    httpUrl: `${origin}/mcp`,
    sseUrl: `${origin}/sse`,
    received,
    async close(): Promise<void> {
      for (const stream of streams) stream.end()
      streams.clear()
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    },
  }
}

function replyTo(message: RpcMessage): RpcReply | undefined {
  if (message.id === undefined) return undefined

  switch (message.method) {
    case 'initialize':
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture-http', version: '0.1.0' },
        },
      }

    case 'tools/list':
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          tools: [{
            name: 'echo',
            description: '回显输入文本',
            inputSchema: {
              type: 'object',
              additionalProperties: false,
              required: ['text'],
              properties: { text: { type: 'string', description: '要回显的文本' } },
            },
          }],
        },
      }

    case 'tools/call': {
      const params = message.params as { name?: string; arguments?: { text?: string } } | undefined
      if (params?.name !== 'echo') {
        return {
          jsonrpc: '2.0',
          id: message.id,
          result: {
            content: [{ type: 'text', text: `未知工具: ${String(params?.name)}` }],
            isError: true,
          },
        }
      }
      const text = String(params.arguments?.text ?? '')
      return {
        jsonrpc: '2.0',
        id: message.id,
        result: {
          content: [{ type: 'text', text: `echo: ${text}` }],
          structuredContent: { text },
          isError: false,
        },
      }
    }

    case 'ping':
      return { jsonrpc: '2.0', id: message.id, result: {} }

    default:
      return {
        jsonrpc: '2.0',
        id: message.id,
        error: { code: -32601, message: 'method not found' },
      }
  }
}

function broadcast(streams: Set<ServerResponse>, payload: unknown): void {
  for (const stream of streams) stream.write(`event: message\ndata: ${JSON.stringify(payload)}\n\n`)
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  return Buffer.concat(chunks).toString('utf8')
}
