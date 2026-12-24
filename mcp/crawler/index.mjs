/**
 * crawler MCP —— 确定性网页采集管线
 *
 * 工具：
 *   crawler_run_pipeline   执行 YAML 管线（无 LLM），返回结构化结果
 *   crawler_validate       校验 YAML 结构
 *   crawler_list           列出 pipelines/ 下所有管线
 *   crawler_status         检查 bridge 控制端点状态
 *
 * 协议：stdio JSON-RPC，MCP 标准。
 */

import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse as parseYaml } from 'yaml'
import { BridgeClient } from './lib/bridge-client.mjs'
import { runPipeline, validatePipeline, bindExtractClient } from './lib/pipeline.mjs'
import { saveResult, summarizeResult, readResultSlice, compactText } from './lib/result-store.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const PIPELINES_DIR = path.join(ROOT, 'crawler', 'pipelines')
const OUTPUT_DIR = path.join(ROOT, 'crawler', 'output')

const SERVER_INFO = { name: 'crawler', version: '0.2.0' }
const DEFAULT_PROTOCOL = '2024-11-05'

const TOOLS = [
  {
    name: 'crawler_run_pipeline',
    description: '执行 YAML 管线（无 LLM）。完整结果自动落盘，默认只返回小摘要与结果路径；禁止要求返回整页 HTML 或全量 items。',
    inputSchema: {
      type: 'object',
      required: ['pipeline'],
      additionalProperties: false,
      properties: {
        pipeline: { type: 'string', description: '管线文件路径（绝对或相对 crawler 项目目录）' },
        preview_limit: { type: 'integer', minimum: 0, maximum: 10, description: '每组预览条数，默认 3；不是全量数据' },
      },
    },
  },
  {
    name: 'crawler_read_result',
    description: '从已落盘的管线结果按需读取一页，避免全量数据进入模型上下文。先运行管线取得 result_path，再调用本工具。',
    inputSchema: {
      type: 'object',
      required: ['result_path'],
      additionalProperties: false,
      properties: {
        result_path: { type: 'string', description: 'crawler_run_pipeline 返回的 result_path' },
        extract: { type: 'string', description: '提取组名称，省略则读取第一组' },
        offset: { type: 'integer', minimum: 0, description: '起始下标，默认 0' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: '一页条数，默认 20，最多 50' },
        fields: { type: 'array', items: { type: 'string' }, description: '只返回指定字段，推荐尽量裁剪' },
      },
    },
  },
  {
    name: 'crawler_validate',
    description: '校验 YAML 管线结构，不执行。',
    inputSchema: {
      type: 'object',
      required: ['yaml'],
      additionalProperties: false,
      properties: {
        yaml: { type: 'string', description: 'YAML 管线内容字符串' },
      },
    },
  },
  {
    name: 'crawler_list',
    description: '列出 pipelines/ 目录下所有可用管线。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'crawler_status',
    description: '检查 bridge 控制端点状态（/ws/control）。',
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
      if (name === 'crawler_status') {
        const client = new BridgeClient()
        await client.connect()
        const status = await client.status()
        client.close()
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status, null, 2) }] })
        return
      }
      if (name === 'crawler_list') {
        if (!existsSync(PIPELINES_DIR)) {
          respond(id, { content: [{ type: 'text', text: 'pipelines/ 目录不存在' }] })
          return
        }
        const files = (await readdir(PIPELINES_DIR)).filter((f) => f.endsWith('.yaml'))
        const lines = []
        for (const file of files) {
          try {
            const raw = await readFile(path.join(PIPELINES_DIR, file), 'utf8')
            const doc = parseYaml(raw)
            const steps = doc.steps?.length || 0
            lines.push(`${doc.name || file}\t${file}\t${steps} 步`)
          } catch (e) {
            lines.push(`${file}\t[解析失败] ${e.message}`)
          }
        }
        respond(id, { content: [{ type: 'text', text: lines.join('\n') || '暂无管线' }] })
        return
      }
      if (name === 'crawler_validate') {
        const yaml = args.yaml
        if (!yaml) {
          respond(id, { content: [{ type: 'text', text: '缺少 yaml 参数' }], isError: true })
          return
        }
        try {
          const doc = parseYaml(yaml)
          validatePipeline(doc, '<inline>')
          respond(id, { content: [{ type: 'text', text: `OK: ${doc.name}（${doc.steps.length} 步）` }] })
        } catch (e) {
          respond(id, { content: [{ type: 'text', text: `校验失败: ${e.message}` }], isError: true })
        }
        return
      }
      if (name === 'crawler_read_result') {
        const resultPath = path.resolve(args.result_path || '')
        const raw = await readFile(resultPath, 'utf8')
        const result = JSON.parse(raw)
        const slice = readResultSlice(result, args)
        respond(id, { content: [{ type: 'text', text: compactText(slice) }] })
        return
      }
      if (name === 'crawler_run_pipeline') {
        const pipelinePath = path.resolve(ROOT, 'crawler', args.pipeline)
        if (!existsSync(pipelinePath)) {
          respond(id, { content: [{ type: 'text', text: `管线文件不存在: ${pipelinePath}` }], isError: true })
          return
        }
        const raw = await readFile(pipelinePath, 'utf8')
        const pipeline = parseYaml(raw)
        validatePipeline(pipeline, pipelinePath)

        const client = new BridgeClient()
        await client.connect()
        bindExtractClient(client)
        try {
          const result = await runPipeline(pipeline, { client })
          const resultPath = await saveResult(result, { pipelinePath, outputDir: OUTPUT_DIR })
          const summary = summarizeResult(result, {
            resultPath,
            pipelinePath,
            previewLimit: args.preview_limit,
          })
          respond(id, {
            content: [{ type: 'text', text: compactText(summary) }],
            ...(result.ok ? {} : { isError: true }),
          })
        } finally {
          client.close()
        }
        return
      }
      respond(id, { content: [{ type: 'text', text: `未知工具: ${name}` }], isError: true })
    } catch (error) {
      respond(id, {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })
    }
    return
  }
  if (id !== undefined) respondError(id, -32601, `不支持的方法: ${method}`)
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

process.stdin.on('end', () => {
  process.exit(0)
})
process.on('SIGTERM', () => {
  process.exit(0)
})
