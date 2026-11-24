import { spawn, type ChildProcess } from 'node:child_process'
import { errorMessage } from '@sigma-plus/core'
import { StreamCapture, type ReadDelta } from './capture.ts'

export interface ShellSpec {
  command: string
  cwd: string
  shellPath: string
  shellArgs: readonly string[]
  maxOutputBytes: number
  maxSpillBytes: number
  spillDir: string
  /** 传给子进程的环境变量；不传则继承当前进程。 */
  env?: NodeJS.ProcessEnv
  /** 可选：把整条 shell 调用包装成受限执行（例如 Windows ACL 沙箱 runner）。 */
  wrap?: (input: ShellWrapInput) => ShellWrapResult
  /** 实时输出回调：终端面板靠它拿到增量。 */
  onChunk?: (stream: 'stdout' | 'stderr', text: string) => void
  /** 进程结算回调：无论是否在等待窗口内结束，都会触发一次。 */
  onExit?: (state: ShellState) => void
}

export interface ShellWrapInput {
  shellPath: string
  args: readonly string[]
  cwd: string
  sessionId: string
  env?: NodeJS.ProcessEnv
}

export interface ShellWrapResult {
  command: string
  args: readonly string[]
  env?: NodeJS.ProcessEnv
}

export type ShellWrap = (input: ShellWrapInput) => ShellWrapResult

export interface ShellState {
  running: boolean
  exitCode: number | null
  signal: NodeJS.Signals | null
  /** 调用方取消（用户按下停止）。 */
  aborted: boolean
  /** 由 shell_kill 主动结束。 */
  killed: boolean
  /** 进程没能启动时的原因；给出即代表工具本身失败。 */
  spawnError?: string
}

export interface ShellRead {
  state: ShellState
  stdout: ReadDelta
  stderr: ReadDelta
}

let counter = 0

/**
 * 一个正在运行（或已结束）的 shell 进程。
 *
 * 没有总超时：长任务该跑完就跑完。调用方只"等待一段时间"，到点拿回当前输出，
 * 由模型决定继续等、看进度还是结束——这样长任务和死循环都能被模型自己处理。
 */
export class RunningShell {
  readonly id: string
  readonly sessionId: string
  readonly command: string

  #child: ChildProcess | undefined
  #state: ShellState
  #settled: Promise<void>
  #resolveSettled: () => void = () => undefined
  #stdout: StreamCapture
  #stderr: StreamCapture
  #stdoutOffset = 0
  #stderrOffset = 0
  #delivered = false
  #onExit: ((state: ShellState) => void) | undefined

  constructor(sessionId: string, spec: ShellSpec) {
    counter += 1
    this.id = `sh-${counter}`
    this.sessionId = sessionId
    this.command = spec.command
    this.#onExit = spec.onExit
    this.#state = { running: true, exitCode: null, signal: null, aborted: false, killed: false }
    this.#stdout = new StreamCapture({
      maxBytes: spec.maxOutputBytes,
      maxSpillBytes: spec.maxSpillBytes,
      spillDir: spec.spillDir,
      label: 'stdout',
    })
    this.#stderr = new StreamCapture({
      maxBytes: spec.maxOutputBytes,
      maxSpillBytes: spec.maxSpillBytes,
      spillDir: spec.spillDir,
      label: 'stderr',
    })
    this.#settled = new Promise<void>((resolve) => {
      this.#resolveSettled = resolve
    })

    let child: ChildProcess
    try {
      const baseArgs = [...spec.shellArgs, adaptCommand(spec.shellPath, spec.command)]
      const wrapped = spec.wrap?.({
        shellPath: spec.shellPath,
        args: baseArgs,
        cwd: spec.cwd,
        sessionId,
        ...(spec.env === undefined ? {} : { env: spec.env }),
      })
      const command = wrapped?.command ?? spec.shellPath
      const args = [...(wrapped?.args ?? baseArgs)]
      const env = wrapped?.env ?? spec.env
      child = spawn(command, args, {
        cwd: spec.cwd,
        windowsHide: true,
        // POSIX 下放进独立进程组，取消时能连同子进程一起结束。
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(env === undefined ? {} : { env }),
      })
    } catch (error) {
      // 沙箱不可用或 runner 启动失败：失败关闭，不退回不受限执行。
      this.#finish({ spawnError: errorMessage(error) })
      return
    }

    this.#child = child
    child.stdout?.on('data', (chunk: Buffer) => {
      this.#stdout.push(chunk)
      spec.onChunk?.('stdout', chunk.toString('utf8'))
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      this.#stderr.push(chunk)
      spec.onChunk?.('stderr', chunk.toString('utf8'))
    })
    child.once('error', (error) => {
      // 启动失败时 close 不一定触发，这里兜底结算。
      this.#finish({ spawnError: errorMessage(error) })
    })
    child.once('close', (code, signal) => {
      this.#finish({ exitCode: code, signal })
    })
  }

  get state(): ShellState {
    return { ...this.#state }
  }

  get delivered(): boolean {
    return this.#delivered
  }

  markDelivered(): void {
    this.#delivered = true
  }

  /** 读取自上次读取以来的增量；同时给出当前状态。 */
  read(): ShellRead {
    const stdout = this.#stdout.readFrom(this.#stdoutOffset)
    this.#stdoutOffset = stdout.nextOffset
    const stderr = this.#stderr.readFrom(this.#stderrOffset)
    this.#stderrOffset = stderr.nextOffset
    return { state: { ...this.#state }, stdout, stderr }
  }

  /**
   * 最多等 `ms` 毫秒。返回时进程可能仍在运行——这是刻意的：
   * 由调用方（模型）决定下一步，而不是到点就杀。
   */
  wait(ms: number, signal?: AbortSignal): Promise<ShellState> {
    if (!this.#state.running || ms <= 0) return Promise.resolve({ ...this.#state })

    return new Promise<ShellState>((resolve) => {
      let done = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const finish = (): void => {
        if (done) return
        done = true
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolve({ ...this.#state })
      }
      // 取消等待等于取消这个命令：用户按了停止，进程不该继续在后台跑。
      const onAbort = (): void => {
        this.abort()
        finish()
      }

      timer = setTimeout(finish, ms)
      timer.unref?.()
      if (signal?.aborted) {
        onAbort()
        return
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      void this.#settled.then(finish)
    })
  }

  kill(): void {
    if (this.#child !== undefined) killTree(this.#child)
    this.#state = { ...this.#state, killed: true }
  }

  /** 用户取消：标记原因后再结束进程树。 */
  abort(): void {
    this.#state = { ...this.#state, aborted: true }
    this.kill()
  }

  #finish(patch: Partial<ShellState>): void {
    if (!this.#state.running) return
    this.#state = { ...this.#state, ...patch, running: false }
    this.#stdout.close()
    this.#stderr.close()
    this.#resolveSettled()
    this.#onExit?.({ ...this.#state })
  }
}

const POWERSHELL = /(?:^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i

/**
 * PowerShell 适配：Windows PowerShell 5.1 默认按控制台代码页输出，且 `-Command`
 * 不会把最后一条原生命令的退出码带出来。这里统一成 UTF-8 并显式 `exit $LASTEXITCODE`，
 * 让 `[exit code: N]` 这个契约在所有 shell 上成立。其它 shell 原样传递。
 *
 * 注意：stdout 被重定向时，PS 5.1 的 `exit` 会丢掉尚未刷出的表格输出
 * （`Get-Location`、`Get-ChildItem` 这类 cmdlet 全部变成空结果）。
 * 因此只在原生命令真的设置过 `$LASTEXITCODE` 时才退出。
 */
export function adaptCommand(shellPath: string, command: string): string {
  if (!POWERSHELL.test(shellPath)) return command
  const utf8 = '[System.Text.UTF8Encoding]::new($false)'
  return `[Console]::OutputEncoding = ${utf8}; $OutputEncoding = ${utf8}; ${command}; if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }`
}

/** 结束整棵进程树：Windows 用 taskkill /T，POSIX 用独立进程组的负 PID。 */
export function killTree(child: ChildProcess): void {
  const pid = child.pid
  if (pid === undefined) return

  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true })
      .on('error', () => undefined)
    return
  }

  try {
    process.kill(-pid, 'SIGTERM')
  } catch {
    child.kill('SIGTERM')
  }
  const timer = setTimeout(() => {
    try {
      process.kill(-pid, 'SIGKILL')
    } catch {
      // 已经退出。
    }
  }, 3000)
  timer.unref()
}
