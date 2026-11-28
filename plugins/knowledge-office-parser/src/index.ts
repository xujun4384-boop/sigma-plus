import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import type { Context, JsonSchema, PluginRpcRegistry } from '@sigma-plus/core'

/**
 * Office/PPT 解析器：把「格式解析」留在 Python 提取器里，由本插件按需启动一次进程。
 *
 * 为什么不做成 runtime=python 的常驻插件：解析依赖（docx/openpyxl/PyMuPDF/python-pptx）
 * 并不保证每台机器都有。常驻插件的激活失败会让显式 profile 条目阻断整个内核启动；
 * 按需解析则只在用户真正导入 Office 文件时报告缺失，Markdown/TXT 仍可用。
 */

export interface ParserConfig {
  command?: string
  args?: string[]
  timeoutMs?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    command: { type: 'string', default: 'python', title: 'Python 解释器' },
    args: { type: 'array', items: { type: 'string' }, title: '解释器参数' },
    timeoutMs: { type: 'integer', default: 180000, minimum: 1000, title: '解析超时（毫秒）' },
  },
}

export const inject = ['rpc']

const MARKER = '__SIGMA_PARSED__'
const RUNNER = fileURLToPath(new URL('../runner.py', import.meta.url))
const MAX_OUTPUT_CHARS = 64 * 1024 * 1024

interface RunnerResult {
  ok: boolean
  error?: string
  [key: string]: unknown
}

/** 单次运行 runner.py：请求走 stdin，结果取带标记的单行 JSON。 */
function runRunner(request: unknown, config: ParserConfig, signal?: AbortSignal): Promise<RunnerResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(config.command ?? 'python', [...(config.args ?? []), RUNNER], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error(`解析超时（${config.timeoutMs ?? 180000}ms）`))
    }, Math.max(1000, config.timeoutMs ?? 180000))
    timer.unref?.()

    const abort = (): void => {
      child.kill()
      finish(new Error('解析已取消'))
    }
    signal?.addEventListener('abort', abort, { once: true })

    function finish(error: Error | undefined, value?: RunnerResult): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      if (error) reject(error)
      else resolve(value ?? { ok: false, error: '解析器没有返回结果' })
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > MAX_OUTPUT_CHARS) {
        child.kill()
        finish(new Error('解析结果超过大小上限'))
      }
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
      if (stderr.length > 8000) stderr = stderr.slice(-8000)
    })
    child.on('error', (error) => {
      finish(new Error(`无法启动 Python（${config.command ?? 'python'}）：${error.message}；可在解析器插件配置里调整解释器命令`))
    })
    child.on('close', () => {
      const line = stdout.split(/\r?\n/u).reverse().find(item => item.startsWith(MARKER))
      if (!line) {
        finish(new Error(`解析器未返回结果${stderr.trim() ? `：${stderr.trim().slice(-800)}` : ''}`))
        return
      }
      try {
        const parsed = JSON.parse(line.slice(MARKER.length)) as RunnerResult
        if (parsed.ok === false) finish(new Error(String(parsed.error ?? '解析失败')))
        else finish(undefined, parsed)
      } catch (error) {
        finish(new Error(`解析器返回了无效 JSON：${error instanceof Error ? error.message : String(error)}`))
      }
    })
    child.stdin.end(JSON.stringify(request))
  })
}

export function apply(ctx: Context, config: ParserConfig): void {
  const rpc = ctx.require<PluginRpcRegistry>('rpc')

  ctx.effect(() => rpc.register(ctx, 'capabilities', {
    description: '报告 Office 解析依赖与预览能力；缺失时知识库只处理 Markdown/TXT',
    execute: async () => runRunner({ action: 'capabilities' }, config),
  }))

  ctx.effect(() => rpc.register(ctx, 'parse', {
    description: '解析一个明确指定的 Office 文件；PPTX 可在给定目录生成逐页预览',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['path'],
      properties: {
        path: { type: 'string' },
        renderDir: { type: 'string' },
      },
    },
    execute: async (payload: { path: string; renderDir?: string }) => {
      return await runRunner({ action: 'parse', path: payload.path, renderDir: payload.renderDir }, config)
    },
  }))
}
