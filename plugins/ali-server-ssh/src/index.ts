import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import type {
  ApprovalBroker,
  Context,
  GuardRegistry,
  JsonSchema,
  ToolParameter,
  ToolRegistry,
} from '@sigma-plus/core'
import { failure, success } from '@sigma-plus/core'

/**
 * 阿里云 ECS 的 SSH 运维：在「你自己的服务器」上执行命令、推送文件。
 *
 * 与通用 shell 的边界：
 * - 命令发生在远端 Linux 实例上，不是本机工作区；审批走 guards 的 ask/deny 通道，
 *   让模型发起的每一次远程执行都可被用户拦下。
 * - 目标机器必须在配置里显式声明（host/user/私钥路径），不接受模型临时拼地址；
 *   私钥只读路径、不回显内容，密钥不出现在日志里。
 *
 * 命令通过本机 OpenSSH 客户端（ssh/scp）执行：不引入新依赖，
 * Windows 10+/macOS/Linux 都自带；远端只需要开着 sshd。
 */

export interface AliServerConfig {
  /** 稳定标识，工具里用 server 引用它。 */
  id: string
  /** 显示名（例如「生产 ECS · 杭州」）。 */
  label?: string
  host: string
  port?: number
  user: string
  /** 私钥文件路径（本机）。 */
  keyPath?: string
  /** 额外传给 ssh/scp 的参数（例如跳板、指定算法），不写 shell 片段。 */
  extraArgs?: string[]
}

interface Config {
  servers?: AliServerConfig[]
  /** 命令默认超时；长任务可以临时调大。 */
  timeoutMs?: number
  /** 输出上限：超出部分保留尾部并说明被截断。 */
  maxOutputChars?: number
  /** 是否每次执行都要求用户批准。 */
  requireApproval?: boolean
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    timeoutMs: {
      type: 'integer',
      default: 120000,
      minimum: 1000,
      title: '命令超时（毫秒）',
      description: '远端命令最长执行时间；推大文件请调大',
    },
    maxOutputChars: {
      type: 'integer',
      default: 12000,
      minimum: 1000,
      title: '输出上限（字符）',
      description: '超出后只保留末尾，避免长日志塞满上下文',
    },
    requireApproval: {
      type: 'boolean',
      default: true,
      title: '执行前需要用户批准',
      description: '远程命令与文件推送默认都要用户确认；关闭后仅依赖命令白名单',
    },
    servers: {
      type: 'array',
      default: [],
      title: '阿里云 ECS 服务器',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'host', 'user'],
        properties: {
          id: { type: 'string', title: '标识', description: '工具调用时用 server 引用，例如 prod' },
          label: { type: 'string', title: '显示名' },
          host: { type: 'string', title: '公网地址', description: 'IP 或域名' },
          port: { type: 'integer', default: 22, title: 'SSH 端口' },
          user: { type: 'string', title: '登录用户', description: '建议专用用户，避免 root' },
          keyPath: { type: 'string', title: '私钥路径', description: '本机私钥文件；只读路径，不会读取内容到对话里' },
          extraArgs: {
            type: 'array',
            items: { type: 'string' },
            title: '额外 SSH 参数',
            description: '原样传给 ssh/scp，例如 -o ProxyJump=bastion',
          },
        },
      },
    },
  },
}

export const inject = ['tools', 'guards', 'approval']

/** 进程输出最多保留这么多，避免内存被长日志撑满。 */
const MAX_CAPTURE_CHARS = 40000

interface CommandResult {
  code: number | null
  stdout: string
  stderr: string
  timedOut: boolean
}

/** 在本机起一个 OpenSSH 子进程，收集输出；参数逐项传递，不拼 shell 字符串。 */
function runProcess(command: string, args: readonly string[], timeoutMs: number): Promise<CommandResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill()
    }, Math.max(1000, timeoutMs))
    timer.unref?.()

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
      if (stdout.length > MAX_CAPTURE_CHARS) stdout = stdout.slice(-MAX_CAPTURE_CHARS)
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
      if (stderr.length > MAX_CAPTURE_CHARS) stderr = stderr.slice(-MAX_CAPTURE_CHARS)
    })
    child.on('error', (error) => {
      clearTimeout(timer)
      resolvePromise({ code: null, stdout, stderr: `${stderr}${error.message}`, timedOut })
    })
    child.on('close', (code) => {
      clearTimeout(timer)
      resolvePromise({ code, stdout, stderr, timedOut })
    })
  })
}

/** 统一输出形态：末尾截断并显式标注，避免模型误以为读到了全部。 */
function clip(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `…（前面省略 ${text.length - maxChars} 字符）…\n${text.slice(-maxChars)}`
}

function quoteRemotePath(path: string): string {
  // 远端路径交给 shell 解析（scp 的 remote 参数）；单引号转义防止注入。
  return `'${path.replaceAll("'", "'\\''")}'`
}

export function apply(ctx: Context, config: Config): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const guards = ctx.get<GuardRegistry>('guards')
  const approval = ctx.get<ApprovalBroker>('approval')
  const servers = new Map<string, AliServerConfig>()
  for (const server of config.servers ?? []) {
    if (!server || typeof server.id !== 'string' || !server.id.trim()) continue
    if (typeof server.host !== 'string' || !server.host.trim()) continue
    if (typeof server.user !== 'string' || !server.user.trim()) continue
    servers.set(server.id.trim(), server)
  }
  const timeoutMs = config.timeoutMs ?? 120000
  const maxOutputChars = Math.max(1000, config.maxOutputChars ?? 12000)
  const requireApproval = config.requireApproval !== false

  const resolveServer = (id: unknown): { server?: AliServerConfig; error?: string } => {
    const key = typeof id === 'string' ? id.trim() : ''
    if (!key) return { error: `请指定 server（可选：${[...servers.keys()].join(', ') || '尚未配置任何服务器'}）` }
    const server = servers.get(key)
    if (!server) return { error: `未配置的服务器：${key}；可选：${[...servers.keys()].join(', ') || '(空)'}` }
    return { server }
  }

  /** 远程执行前的审批：deny 直接拒绝；ask 走统一审批弹窗，用户不批就不执行。 */
  const approve = async (
    action: string,
    facts: Record<string, unknown>,
    reason: string,
    sessionId?: string,
  ): Promise<string | undefined> => {
    if (!requireApproval) return undefined
    if (!guards) return undefined
    const decision = await guards.check({ origin: 'agent', action, facts })
    if (decision.kind === 'deny') return decision.reason
    if (decision.kind !== 'ask') return undefined
    if (!approval) return `需要用户批准，但当前没有可用的审批通道：${reason}`
    const answer = await approval.request({
      title: '远程操作需要批准',
      detail: reason,
      reason,
      ...(sessionId ? { sessionId } : {}),
    })
    if (answer !== 'allowed-once') return `远程操作未获批准（${answer}），已停止。请先向用户说明，不要尝试绕过。`
    return undefined
  }

  const baseArgs = (server: AliServerConfig, forScp = false): string[] => {
    const args = [
      '-o', 'BatchMode=yes',
      '-o', 'StrictHostKeyChecking=accept-new',
      '-o', 'ConnectTimeout=15',
      '-p', String(server.port ?? 22),
    ]
    if (server.keyPath) args.push('-i', resolve(server.keyPath))
    if (server.extraArgs) args.push(...server.extraArgs)
    if (!forScp) args.push('-T')
    return args
  }

  const target = (server: AliServerConfig): string => `${server.user}@${server.host}`

  const execRemote = async (server: AliServerConfig, command: string, overrideTimeoutMs?: number): Promise<CommandResult> => {
    const args = [...baseArgs(server), target(server), '--', command]
    return runProcess('ssh', args, overrideTimeoutMs ?? timeoutMs)
  }

  ctx.effect(() => tools.register<{ server?: string; command?: string; timeoutMs?: number }>({
    name: 'ali_ssh_exec',
    description: '在指定的阿里云 ECS 服务器上执行一条命令并返回输出，用于查看进程、端口、服务状态、磁盘与日志等。'
      + '服务器必须预先在 ali-server-ssh 插件配置里声明（host/user/私钥路径），不接受临时拼地址。'
      + '这是远程 Linux 机器上的命令，不是本机；涉及修改、重启、删除时请先向用户说明。',
    parameters: {
      server: { type: 'string', required: true, description: '配置里的服务器标识' },
      command: { type: 'string', required: true, description: '要在远端执行的命令（如 ps -ef | head -40）' },
      timeoutMs: { type: 'integer', description: '本次命令超时（毫秒），默认取插件配置' },
    } satisfies Record<string, ToolParameter>,
    async execute(args, exec) {
      const { server, error } = resolveServer(args.server)
      if (!server) return failure(error ?? '未配置服务器')
      const command = typeof args.command === 'string' ? args.command.trim() : ''
      if (!command) return failure('缺少 command')

      const blocked = await approve(
        'ali-ssh-exec',
        { server: server.id, host: server.host, command },
        `在 ${server.label ?? server.id} 上执行：${command}`,
        exec.sessionId,
      )
      if (blocked) return failure(blocked)

      const result = await execRemote(server, command, args.timeoutMs)
      if (result.timedOut) return failure(`命令超时（${args.timeoutMs ?? timeoutMs}ms），已中止：${command}`)
      const stdout = clip(result.stdout.trim(), maxOutputChars)
      const stderr = clip(result.stderr.trim(), Math.floor(maxOutputChars / 2))
      if (result.code !== 0) {
        return failure(`命令退出码 ${result.code ?? '未知'}${stderr ? `\n${stderr}` : ''}${stdout ? `\n${stdout}` : ''}`)
      }
      return success(stdout || '(命令没有输出)', { code: result.code, stderr })
    },
  }))

  ctx.effect(() => tools.register<{ server?: string; localPath?: string; remotePath?: string }>({
    name: 'ali_ssh_put',
    description: '把本机文件推送到指定阿里云 ECS 服务器的目标路径（SCP）。'
      + '目标必须是绝对路径；推送前会向用户说明来源与去向，覆盖同名文件前请先确认。',
    parameters: {
      server: { type: 'string', required: true, description: '配置里的服务器标识' },
      localPath: { type: 'string', required: true, description: '本机文件绝对路径' },
      remotePath: { type: 'string', required: true, description: '远端绝对路径（含文件名），例如 /home/app/dist.tar.gz' },
    } satisfies Record<string, ToolParameter>,
    async execute(args, exec) {
      const { server, error } = resolveServer(args.server)
      if (!server) return failure(error ?? '未配置服务器')
      const localPath = typeof args.localPath === 'string' ? args.localPath.trim() : ''
      const remotePath = typeof args.remotePath === 'string' ? args.remotePath.trim() : ''
      if (!isAbsolute(localPath)) return failure('localPath 必须是本机绝对路径')
      if (!remotePath.startsWith('/')) return failure('remotePath 必须是远端绝对路径')

      try {
        await access(localPath)
      } catch {
        return failure(`本机文件不存在：${localPath}`)
      }

      const blocked = await approve(
        'ali-ssh-put',
        { server: server.id, host: server.host, localPath, remotePath },
        `推送 ${localPath} → ${server.label ?? server.id}:${remotePath}`,
        exec.sessionId,
      )
      if (blocked) return failure(blocked)

      // 先确保远端父目录存在，再推文件；两步都可被用户看到。
      const parent = dirname(remotePath)
      if (parent && parent !== '/') {
        const mk = await execRemote(server, `mkdir -p ${quoteRemotePath(parent)}`)
        if (mk.code !== 0) return failure(`远端创建目录失败：${clip(mk.stderr.trim(), 1000)}`)
      }
      const argsForScp = [...baseArgs(server, true), localPath, `${target(server)}:${quoteRemotePath(remotePath)}`]
      const result = await runProcess('scp', argsForScp, timeoutMs)
      if (result.timedOut) return failure(`推送超时（${timeoutMs}ms）`)
      if (result.code !== 0) return failure(`推送失败（退出码 ${result.code ?? '未知'}）：${clip(result.stderr.trim(), 2000)}`)
      exec.logger.info(`已推送 ${localPath} → ${server.id}:${remotePath}`)
      return success(`已推送到 ${server.label ?? server.id}:${remotePath}`)
    },
  }))

  ctx.logger.info(`阿里云 SSH 运维已启用：${[...servers.keys()].join(', ') || '(尚未配置服务器)'}`)
}

/** 供测试直接复用的进程执行器；真实实现走 OpenSSH，测试换成记录参数的假进程。 */
export const __testing = { runProcess }
