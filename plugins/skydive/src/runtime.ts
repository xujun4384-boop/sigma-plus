import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process'
import { createWriteStream, existsSync, mkdirSync, type WriteStream } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { errorMessage, type Logger } from '@sigma-plus/core'

/**
 * MiniSkydive 运行时托管：探测安装目录、启动后台引擎（Brain）与 Windows 悬浮条、
 * 下发模型配置，并在悬浮条被关闭时自动收尾。
 */

export type SkydiveState = 'stopped' | 'starting' | 'running' | 'error'

export interface SkydiveEnvStatus {
  ok: boolean
  installDir?: string
  pythonPath?: string
  uiScript?: string
  configPath?: string
  issues: string[]
}

export function candidateInstallDirs(
  configured: string | undefined,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const output: string[] = []
  const push = (value: string | undefined): void => {
    const trimmed = value?.trim()
    if (trimmed) output.push(resolve(trimmed))
  }
  push(configured)
  push(env.MINISKYDIVE_HOME)
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local')
    push(join(local, 'Programs', 'MiniSkydive'))
  }
  push(join(homedir(), 'MiniSkydive'))
  push(join(homedir(), 'Documents', 'MiniSkydive'))
  return [...new Set(output)]
}

export function probeInstall(dir: string, platform: NodeJS.Platform = process.platform): SkydiveEnvStatus {
  const pythonPath = platform === 'win32'
    ? join(dir, '.venv', 'Scripts', 'python.exe')
    : join(dir, '.venv', 'bin', 'python')
  const uiScript = join(dir, 'windows', 'miniskydive_win.py')
  const configPath = join(dir, 'config.toml')
  const issues: string[] = []
  if (!existsSync(dir)) {
    issues.push(`未找到 MiniSkydive 目录：${dir}`)
    return { ok: false, installDir: dir, issues }
  }
  if (!existsSync(pythonPath)) issues.push('缺少 Python 虚拟环境（.venv），请先运行 MiniSkydive 安装脚本')
  if (platform === 'win32' && !existsSync(uiScript)) issues.push('缺少 Windows 悬浮条脚本 windows/miniskydive_win.py')
  if (!existsSync(configPath)) issues.push('缺少配置文件 config.toml')
  return {
    ok: issues.length === 0,
    installDir: dir,
    pythonPath,
    uiScript,
    configPath,
    issues,
  }
}

export function resolveInstall(
  configured: string | undefined,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): SkydiveEnvStatus {
  const candidates = candidateInstallDirs(configured, platform, env)
  let firstExisting: SkydiveEnvStatus | undefined
  for (const dir of candidates) {
    const status = probeInstall(dir, platform)
    if (status.ok) return status
    if (!firstExisting && existsSync(dir)) firstExisting = status
  }
  if (firstExisting) return firstExisting
  return {
    ok: false,
    ...(candidates[0] ? { installDir: candidates[0] } : {}),
    issues: candidates.length > 0
      ? [`未找到 MiniSkydive 安装目录（已检查：${candidates.join('、')}）`]
      : ['未找到 MiniSkydive 安装目录，请在插件配置里填写 installDir'],
  }
}

export interface SkydiveRuntimeDeps {
  platform?: NodeJS.Platform
  env?: NodeJS.ProcessEnv
  spawn?: typeof nodeSpawn
  fetch?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  /** 探测端口上是否已有 MiniSkydive 引擎（默认 GET /v1/config）。 */
  probePort?: (port: number) => Promise<boolean>
  readyTimeoutMs?: number
  readyPollMs?: number
}

export interface StartRuntimeOptions {
  installDir: string
  port: number
  payload: Record<string, unknown>
  launchUi?: boolean
  /** 子进程 stdout/stderr 落盘目录；用于排障。 */
  logDir?: string
  /** 指定输入设备（索引或名称片段）；空表示系统默认。 */
  audioDevice?: string
}

export interface SkydiveStatus {
  state: SkydiveState
  installDir?: string
  port: number
  brainPid?: number
  uiPid?: number
  lastError?: string
  logDir?: string
}

export class SkydiveRuntime {
  #state: SkydiveState = 'stopped'
  #installDir: string | undefined
  #port = 8790
  #brain: ChildProcess | undefined
  #ui: ChildProcess | undefined
  #lastError: string | undefined
  #logDir: string | undefined
  readonly #deps: {
    platform: NodeJS.Platform
    env?: NodeJS.ProcessEnv
    spawn: typeof nodeSpawn
    fetch: typeof fetch
    sleep: (ms: number) => Promise<void>
    probePort: (port: number) => Promise<boolean>
    readyTimeoutMs: number
    readyPollMs: number
  }
  readonly #logger: Logger

  constructor(logger: Logger, deps: SkydiveRuntimeDeps = {}) {
    this.#logger = logger
    const fetchImpl = deps.fetch ?? globalThis.fetch
    this.#deps = {
      platform: deps.platform ?? process.platform,
      env: deps.env,
      spawn: deps.spawn ?? nodeSpawn,
      fetch: fetchImpl,
      sleep: deps.sleep ?? ((ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms))),
      probePort: deps.probePort ?? (async (port) => {
        try {
          const response = await fetchImpl(`http://127.0.0.1:${port}/v1/config`, { method: 'GET' })
          return response.ok
        } catch {
          return false
        }
      }),
      readyTimeoutMs: deps.readyTimeoutMs ?? 60_000,
      readyPollMs: deps.readyPollMs ?? 500,
    }
  }

  status(): SkydiveStatus {
    return {
      state: this.#state,
      ...(this.#installDir ? { installDir: this.#installDir } : {}),
      port: this.#port,
      ...(this.#brain?.pid ? { brainPid: this.#brain.pid } : {}),
      ...(this.#ui?.pid ? { uiPid: this.#ui.pid } : {}),
      ...(this.#lastError ? { lastError: this.#lastError } : {}),
      ...(this.#logDir ? { logDir: this.#logDir } : {}),
    }
  }

  async start(options: StartRuntimeOptions): Promise<SkydiveStatus> {
    if (this.#state === 'starting') throw new Error('Skydive 正在启动中')
    if (this.#state === 'running') {
      await this.applyConfig(options.port, options.payload)
      return this.status()
    }
    const probe = probeInstall(options.installDir, this.#deps.platform)
    if (!probe.ok || !probe.pythonPath || !probe.configPath) {
      const message = probe.issues.join('；') || 'MiniSkydive 安装不完整'
      this.#state = 'error'
      this.#lastError = message
      throw new Error(message)
    }
    if (await this.#deps.probePort(options.port)) {
      const message = `本机端口 ${options.port} 已被占用（可能已有 MiniSkydive 在运行或残留进程），请先结束旧进程或更换端口`
      this.#state = 'error'
      this.#lastError = message
      throw new Error(message)
    }
    this.#installDir = options.installDir
    this.#port = options.port
    this.#logDir = options.logDir
    this.#state = 'starting'
    this.#lastError = undefined

    const env = { ...process.env, ...this.#deps.env }
    const brainArgs = [
      '-m', 'skydive_agent.cli', 'serve',
      '--config', probe.configPath,
      ...(this.#deps.platform === 'win32' ? ['--target', 'windows'] : []),
      '--live',
      '--port', String(options.port),
    ]
    const brain = this.#spawnLogged(
      probe.pythonPath,
      brainArgs,
      options.installDir,
      env,
      options.logDir ? join(options.logDir, 'brain.log') : undefined,
    )
    this.#brain = brain
    brain.once('exit', (code) => {
      if (this.#brain !== brain) return
      this.#brain = undefined
      if (this.#state === 'starting' || this.#state === 'running') {
        this.#abort(`后台引擎已退出（code=${code ?? 'null'}），可查看日志确认原因`)
      }
    })
    brain.once('error', (error) => {
      if (this.#brain !== brain) return
      this.#brain = undefined
      if (this.#state === 'starting' || this.#state === 'running') {
        this.#abort(`后台引擎启动失败：${errorMessage(error)}`)
      }
    })

    try {
      await this.#waitReady(brain, options.port)
      await this.applyConfig(options.port, options.payload)
      if (options.launchUi !== false && probe.uiScript) {
        this.#launchUi(probe.pythonPath, options.installDir, probe.uiScript, options.port, options.audioDevice, options.logDir)
      }
      if (this.#state !== 'starting') {
        throw new Error(this.#lastError ?? 'Skydive 后台引擎已退出')
      }
      this.#state = 'running'
      return this.status()
    } catch (error) {
      const message = errorMessage(error)
      this.#abort(message)
      throw new Error(message)
    }
  }

  async applyConfig(port: number, payload: Record<string, unknown>): Promise<void> {
    const response = await this.#deps.fetch(`http://127.0.0.1:${port}/v1/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`配置模型失败（HTTP ${response.status}）${text ? `：${text.slice(0, 200)}` : ''}`)
    }
  }

  async stop(): Promise<SkydiveStatus> {
    const ui = this.#ui
    const brain = this.#brain
    this.#ui = undefined
    this.#brain = undefined
    if (ui) this.#kill(ui)
    if (brain) this.#kill(brain)
    if ((ui || brain) && this.#deps.platform === 'win32') {
      // 等 taskkill 把进程树清掉，避免端口短暂占用影响立刻重新进入。
      await this.#deps.sleep(350)
    }
    this.#state = 'stopped'
    this.#lastError = undefined
    return this.status()
  }

  async #waitReady(brain: ChildProcess, port: number): Promise<void> {
    const deadline = Date.now() + this.#deps.readyTimeoutMs
    while (Date.now() < deadline) {
      if (this.#brain !== brain) {
        throw new Error(this.#lastError ?? '后台引擎已退出')
      }
      try {
        const response = await this.#deps.fetch(`http://127.0.0.1:${port}/v1/config`, { method: 'GET' })
        if (response.ok) return
      } catch {
        // 服务尚未就绪，继续轮询。
      }
      await this.#deps.sleep(this.#deps.readyPollMs)
    }
    throw new Error(`等待 MiniSkydive 后台引擎就绪超时（${Math.round(this.#deps.readyTimeoutMs / 1000)} 秒）`)
  }

  #launchUi(
    pythonPath: string,
    dir: string,
    uiScript: string,
    port: number,
    audioDevice: string | undefined,
    logDir: string | undefined,
  ): void {
    const audio = audioDevice?.trim()
    const env = {
      ...process.env,
      ...this.#deps.env,
      ...(audio ? { SKYDIVE_AUDIO_DEVICE: audio } : {}),
    }
    const ui = this.#spawnLogged(
      pythonPath,
      [uiScript, '--url', `ws://127.0.0.1:${port}/v1/session`],
      dir,
      env,
      logDir ? join(logDir, 'floating.log') : undefined,
    )
    this.#ui = ui
    ui.once('exit', () => {
      if (this.#ui !== ui) return
      this.#ui = undefined
      // 用户关闭了悬浮条：收尾后台引擎并回到 stopped，由界面自动恢复 Sigma 窗口。
      const brain = this.#brain
      this.#brain = undefined
      if (brain) this.#kill(brain)
      if (this.#state === 'running' || this.#state === 'starting') {
        this.#state = 'stopped'
        this.#lastError = undefined
      }
    })
    ui.once('error', (error) => {
      if (this.#ui !== ui) return
      this.#ui = undefined
      this.#abort(`悬浮条启动失败：${errorMessage(error)}`)
    })
  }

  #spawnLogged(
    command: string,
    args: string[],
    cwd: string,
    env: NodeJS.ProcessEnv,
    logPath: string | undefined,
  ): ChildProcess {
    let stream: WriteStream | undefined
    if (logPath) {
      try {
        mkdirSync(dirname(logPath), { recursive: true })
        stream = createWriteStream(logPath, { flags: 'a' })
      } catch {
        stream = undefined
      }
    }
    const child = this.#deps.spawn(command, args, {
      cwd,
      env,
      windowsHide: true,
      stdio: stream ? ['ignore', 'pipe', 'pipe'] : 'ignore',
    })
    if (stream) {
      const target = stream
      child.stdout?.on('data', (chunk: Buffer | string) => target.write(chunk))
      child.stderr?.on('data', (chunk: Buffer | string) => target.write(chunk))
      child.once('exit', () => {
        try {
          target.end()
        } catch {
          // 忽略关闭失败。
        }
      })
    }
    return child
  }

  #abort(message: string): void {
    this.#logger.warn(`[skydive] ${message}`)
    this.#lastError = message
    this.#state = 'error'
    const ui = this.#ui
    const brain = this.#brain
    this.#ui = undefined
    this.#brain = undefined
    if (ui) this.#kill(ui)
    if (brain) this.#kill(brain)
  }

  #kill(child: ChildProcess): void {
    const pid = child.pid
    if (this.#deps.platform === 'win32' && pid) {
      // venv 里的 python.exe 是启动器，真正跑代码的是它派生的子进程；
      // 必须按进程树结束，否则子进程会残留并继续占着端口。
      try {
        const killer = this.#deps.spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        })
        killer.once('error', () => undefined)
        return
      } catch {
        // 退回直接 kill。
      }
    }
    try {
      child.kill()
    } catch {
      // 进程可能已退出。
    }
  }
}
