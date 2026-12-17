import { resolve } from 'node:path'
import { Kernel, type Agent, type SessionEvent } from '@sigma-plus/core'

interface CliOptions {
  projectRoot: string
  profile?: string
  home?: string
  prompt: string
  model?: string
  listTools: boolean
  quiet: boolean
}

const HELP = `Sigma Plus

用法:
  npm run demo -- --prompt "你的任务"

选项:
  --prompt <text>     要执行的任务描述
  --profile <path>    插件组合文件（默认 profiles/base.json）
  --home <dir>        运行时目录（默认 .sigma-plus）
  --model <name>      覆盖默认模型名
  --list-tools        只列出已加载工具
  --quiet             不打印事件流
  --help              显示帮助
`

function parseArgs(argv: string[]): CliOptions {
  const flags = new Map<string, string>()
  const positional: string[] = []

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (!arg) continue
    if (arg.startsWith('--')) {
      const body = arg.slice(2)
      const separator = body.indexOf('=')
      if (separator >= 0) {
        flags.set(body.slice(0, separator), body.slice(separator + 1))
        continue
      }
      const next = argv[index + 1]
      if (next !== undefined && !next.startsWith('--')) {
        flags.set(body, next)
        index += 1
      } else {
        flags.set(body, 'true')
      }
      continue
    }
    positional.push(arg)
  }

  const projectRoot = process.cwd()
  const prompt = flags.get('prompt') ?? (positional.join(' ').trim() || '演示一次完整的插件加载与工具调用')

  return {
    projectRoot,
    ...(flags.has('profile') ? { profile: flags.get('profile') } : {}),
    ...(flags.has('home') ? { home: flags.get('home') } : {}),
    prompt,
    ...(flags.has('model') ? { model: flags.get('model') } : {}),
    listTools: flags.has('list-tools'),
    quiet: flags.has('quiet'),
  }
}

function describeEvent(event: SessionEvent): string {
  const data = event.data as Record<string, unknown> | null
  switch (event.type) {
    case 'message': {
      const message = data?.message as Record<string, unknown> | undefined
      if (!message) return event.type
      const role = String(message.role)
      if (role === 'assistant' && Array.isArray(message.toolCalls) && message.toolCalls.length > 0) {
        const names = (message.toolCalls as Array<{ name?: string }>).map((call) => call.name).join(', ')
        return `message(assistant → tools: ${names})`
      }
      const text = typeof message.content === 'string' ? message.content : ''
      return `message(${role}: ${truncate(text, 80)})`
    }
    case 'tool/start':
      return `tool/start(${String(data?.name)} ${truncate(JSON.stringify(data?.arguments ?? {}), 80)})`
    case 'tool/progress':
      return `tool/progress(${String(data?.name)}: ${truncate(String(data?.message ?? ''), 80)})`
    case 'tool/result':
      return `tool/result(${String(data?.name)} ok=${String(data?.ok)}: ${truncate(String(data?.content ?? ''), 80)})`
    case 'turn/end':
      return `turn/end(${String(data?.reason)})`
    case 'error':
      return `error(${String(data?.message)})`
    case 'compaction/start':
      return `compaction/start(估算 ${String(data?.estimatedTokens ?? '?')} tokens)`
    case 'compaction/end':
      return `compaction/end(${data?.compacted === true
        ? `折叠 ${String(data?.dropped ?? 0)} 条，保留 ${String(data?.keepCount ?? 0)} 条`
        : '未压缩'}${typeof data?.durationMs === 'number' ? `，${String(data.durationMs)}ms` : ''})`
    default: {
      const payload = JSON.stringify(data ?? null)
      return `${event.type}${payload === 'null' ? '' : ` ${truncate(payload, 100)}`}`
    }
  }
}

function truncate(text: string, limit: number): string {
  const singleLine = text.replace(/\s+/gu, ' ').trim()
  return singleLine.length > limit ? `${singleLine.slice(0, limit)}…` : singleLine
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(HELP)
    return
  }

  const kernel = await Kernel.create({
    projectRoot: options.projectRoot,
    ...(options.profile ? { profilePath: resolve(options.projectRoot, options.profile) } : {}),
    ...(options.home ? { homeDir: resolve(options.projectRoot, options.home) } : {}),
  })

  const controller = new AbortController()
  process.once('SIGINT', () => controller.abort())

  try {
    await kernel.load()

    if (options.listTools) {
      const tools = kernel.tools.list()
      console.log(`已加载 ${tools.length} 个工具:`)
      for (const tool of tools) {
        console.log(`- ${tool.name}: ${tool.description}`)
      }
      return
    }

    const states = kernel.pluginStates
    console.log(`插件: ${states.map((state) => `${state.id}=${state.status}`).join(', ')}`)
    console.log(`工具: ${kernel.tools.list().map((tool) => tool.name).join(', ')}`)
    console.log('---')

    const agent = kernel.ctx.require<Agent>('agent')
    const result = await agent.run({
      prompt: options.prompt,
      signal: controller.signal,
      ...(options.model ? { model: options.model } : {}),
      ...(options.quiet ? {} : {
        onEvent: (event) => {
          console.log(`[${String(event.seq).padStart(2, '0')}] ${describeEvent(event)}`)
        },
      }),
    })

    console.log('---')
    console.log(`stopReason: ${result.stopReason}`)
    console.log(`session: ${result.sessionId}`)
    console.log('')
    console.log(result.text)
  } finally {
    await kernel.dispose()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
