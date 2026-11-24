/**
 * 测试用最小 MCP server：实现 initialize / tools/list / tools/call。
 * 只用于验证 client 的协议处理，不依赖任何外部库。
 */
import { createInterface } from 'node:readline'

interface RpcRequest {
  jsonrpc: '2.0'
  id?: number | string
  method?: string
  params?: unknown
}

function send(payload: unknown): void {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function handle(message: RpcRequest): void {
  const id = message.id
  if (id === undefined) return

  switch (message.method) {
    case 'initialize':
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture-echo', version: '0.1.0' },
        },
      })
      return

    case 'tools/list':
      send({
        jsonrpc: '2.0',
        id,
        result: {
          tools: [
            {
              name: 'echo',
              description: '回显输入文本',
              inputSchema: {
                type: 'object',
                additionalProperties: false,
                required: ['text'],
                properties: {
                  text: { type: 'string', description: '要回显的文本' },
                },
              },
            },
            {
              name: 'image',
              description: '返回一张图片',
              inputSchema: { type: 'object', additionalProperties: false, properties: {} },
            },
          ],
        },
      })
      return

    case 'tools/call': {
      const params = message.params as { name?: string; arguments?: { text?: string } } | undefined
      if (params?.name === 'image') {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              { type: 'text', text: '图片如下' },
              {
                type: 'image',
                data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
                mimeType: 'image/png',
              },
            ],
            isError: false,
          },
        })
        return
      }
      if (params?.name !== 'echo') {
        send({
          jsonrpc: '2.0',
          id,
          result: {
            content: [{ type: 'text', text: `未知工具: ${String(params?.name)}` }],
            isError: true,
          },
        })
        return
      }
      const text = String(params.arguments?.text ?? '')
      send({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: `echo: ${text}` }],
          structuredContent: { text },
          isError: false,
        },
      })
      return
    }

    case 'ping':
      send({ jsonrpc: '2.0', id, result: {} })
      return

    default:
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } })
  }
}

const reader = createInterface({ input: process.stdin })
reader.on('line', (line) => {
  const text = line.trim()
  if (!text) return
  try {
    handle(JSON.parse(text) as RpcRequest)
  } catch {
    // 忽略非法输入。
  }
})
process.stdin.on('end', () => process.exit(0))
