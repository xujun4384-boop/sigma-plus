import { mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSelfWorkspaceTagged, pathsOverlap, type Context, type JsonSchema, type KernelPaths } from '@sigma-plus/core'

/** 一次 shell 调用的受限包装输入：完整的 shell 与参数由调用方给出。 */
export interface ShellSandboxRequest {
  shellPath: string
  args: readonly string[]
  cwd: string
  sessionId: string
  /** 调用方已经清理过的环境；省略时用当前进程环境。 */
  env?: NodeJS.ProcessEnv
}

/** 包装后的可执行程序与环境；调用方直接 spawn。 */
export interface ShellSandboxPlan {
  command: string
  args: readonly string[]
  env?: NodeJS.ProcessEnv
}

/**
 * shell 沙箱服务。启用后由 tool-shell 在每次执行前调用 wrap；
 * 无法隔离时抛错，调用方据此失败关闭，而不是静默退回不受限执行。
 */
export interface ShellSandbox {
  readonly mode: SandboxMode
  wrap(request: ShellSandboxRequest): ShellSandboxPlan
}

export type SandboxMode = 'workspace-write' | 'read-only'

export interface SandboxConfig {
  mode?: SandboxMode
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: {
      type: 'string',
      enum: ['workspace-write', 'read-only'],
      default: 'workspace-write',
      title: '沙箱模式',
      description: 'workspace-write：只能写工作区与附加目录；read-only：禁止任何写入',
    },
  },
}

export const inject = ['paths']

interface WorkspaceRuntime {
  root(): string
  extras(): string[]
}

const RUNNER = fileURLToPath(new URL('./acl/runner.ts', import.meta.url))

/**
 * 构造 runner 的启动参数：工作区目录可重复，临时目录与其他参数固定。
 * @param mode - 沙箱模式。
 * @param writable - 允许写入的目录（工作区、附加目录、会话目录）。
 * @param request - 原始 shell 调用。
 * @param tempRoot - 私有临时目录根。
 * @returns 可直接 spawn 的计划。
 */
export function buildShellSandboxPlan(
  mode: SandboxMode,
  writable: readonly string[],
  request: { shellPath: string; args: readonly string[] },
  tempRoot: string,
): ShellSandboxPlan {
  return {
    // Electron 主进程也是 Node：用同一个可执行文件以纯 Node 模式启动 runner。
    command: process.execPath,
    args: [
      RUNNER,
      ...writable.flatMap((dir) => ['--workspace', dir]),
      '--temp', tempRoot,
      '--mode', mode,
      '--',
      request.shellPath,
      ...request.args,
    ],
  }
}

/**
 * Windows ACL 沙箱：每个 shell 命令都经由受限令牌 runner 执行。
 * 读取不受限制；写入只允许工作区、附加目录和本次会话的私有临时目录。
 * 只有显式启用本插件才会接管 shell，禁用后回退为普通执行。
 */
export async function apply(ctx: Context, config: SandboxConfig): Promise<void> {
  const mode: SandboxMode = config.mode ?? 'workspace-write'
  const paths = ctx.require<KernelPaths>('paths')
  // 临时写目录必须与工作区分离，否则会把工作区权限带进临时目录。
  const tempRoot = join(tmpdir(), 'sigma-plus-sandbox')
  await mkdir(tempRoot, { recursive: true })

  ctx.provide<ShellSandbox>('shell-sandbox', {
    mode,
    wrap(request) {
      if (process.platform !== 'win32') {
        throw new Error('Windows ACL 沙箱仅支持 Windows；请停用该插件或改用普通 shell')
      }
      const workspace = ctx.get<WorkspaceRuntime>('workspace')
      const writable = [...new Set([
        ...(workspace ? [workspace.root()] : []),
        request.cwd,
        ...(workspace?.extras() ?? []),
      ].filter(Boolean))]
      // 工作区进入带标签的自身目录时，沙箱自动退出：直接按普通 shell 执行，
      // 避免给自身目录（及其中 Electron 可执行文件）写入 Low 标签和 ACL。
      if (isSelfWorkspaceTagged(paths.projectRoot) && writable.some((dir) => pathsOverlap(dir, paths.projectRoot))) {
        return { command: request.shellPath, args: [...request.args] }
      }
      const plan = buildShellSandboxPlan(mode, writable, request, tempRoot)
      return {
        ...plan,
        env: {
          ...(request.env ?? process.env),
          ELECTRON_RUN_AS_NODE: '1',
        },
      }
    },
  })

  ctx.logger.info(`shell 沙箱已启用: ${mode}（临时目录 ${tempRoot}）`)
}
