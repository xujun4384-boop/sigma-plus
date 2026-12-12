import { spawn } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import {
  errorMessage,
  failure,
  success,
  type Context,
  type JsonSchema,
  type KernelPaths,
  type PromptSections,
  type ToolParameter,
  type ToolRegistry,
} from '@sigma-plus/core'
import { linkPackages } from './link.ts'

/**
 * 共享 Node 依赖层。
 *
 * 体积大、安装慢的第三方依赖（视频渲染、截图等）只在 Sigma Plus 里装一次，
 * 需要时用目录联接接进目标工作区，避免每个工作区重复 npm install。
 * 这里不猜测哪些包"属于视频"：是否使用本工具由系统提示约定，清单来自配置。
 */

export interface RuntimeDepsConfig {
  directory?: string
  packages?: Record<string, string>
  registry?: string
}

export const DEFAULT_DIRECTORY = 'runtimes/node'
export const DEFAULT_REGISTRY = 'https://registry.npmmirror.com'

/** 默认共享的包：与内置视频运行时保持同一组版本。 */
export const DEFAULT_PACKAGES: Readonly<Record<string, string>> = {
  remotion: '4.0.545',
  '@remotion/cli': '4.0.545',
  '@remotion/bundler': '4.0.545',
  '@remotion/renderer': '4.0.545',
  react: '18.3.1',
  'react-dom': '18.3.1',
  hyperframes: '0.9.79',
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    directory: {
      type: 'string',
      default: DEFAULT_DIRECTORY,
      description: '共享依赖层目录；相对路径基于 .sigma-plus',
    },
    packages: {
      type: 'object',
      additionalProperties: { type: 'string' },
      description: '默认共享的包与版本（name: version）',
    },
    registry: {
      type: 'string',
      default: DEFAULT_REGISTRY,
      description: 'npm 源；留空使用 npm 自身配置',
    },
  },
}

export const inject = ['tools', 'paths', 'prompt']

interface RuntimeDepsArgs extends Record<string, unknown> {
  action: 'ensure' | 'link' | 'status'
  packages?: string[]
  workspace?: string
  force?: boolean
}

const PARAMETERS: Record<string, ToolParameter> = {
  action: {
    type: 'string',
    required: true,
    enum: ['ensure', 'link', 'status'],
    description: 'ensure 安装共享依赖；link 接进工作区；status 查看状态',
  },
  packages: {
    type: 'array',
    items: { type: 'string' },
    description: '要处理的包，格式 name 或 name@版本；省略时用配置里的默认清单',
  },
  workspace: {
    type: 'string',
    description: '目标工作区目录；默认当前会话工作目录（仅 link / status 使用）',
  },
  force: {
    type: 'boolean',
    description: '强制重新安装（仅 ensure 使用）',
  },
}

interface Settings {
  directory: string
  nodeModules: string
  packages: Record<string, string>
  registry: string | undefined
}

interface CommandResult {
  code: number | null
  output: string
  error?: string
}

interface PackageSpec {
  name: string
  range: string | undefined
}

/** 安装输出只需要尾部：前面多半是进度和无关的警告。 */
const MAX_OUTPUT = 8_000

export function apply(ctx: Context, config: RuntimeDepsConfig): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const paths = ctx.require<KernelPaths>('paths')
  const prompt = ctx.get<PromptSections>('prompt')
  const settings = resolveSettings(config, paths.homeDir)

  // 同一进程内的 ensure 串行执行：并发会话同时安装会互相覆盖 node_modules。
  let installing: Promise<CommandResult | undefined> | undefined

  const ensure = async (
    desired: Record<string, string>,
    force: boolean,
    signal: AbortSignal,
  ): Promise<{ result?: CommandResult; installed: Array<{ name: string; version?: string }>; skipped: boolean }> => {
    await mkdir(settings.directory, { recursive: true })
    const manifestPath = join(settings.directory, 'package.json')
    const current = await readManifest(manifestPath)
    const dependencies = { ...(current?.dependencies ?? {}), ...desired }

    let needInstall = force || !sameDependencies(current?.dependencies, dependencies)
    for (const [name, range] of Object.entries(desired)) {
      const installed = await installedVersion(settings.nodeModules, name)
      if (installed === undefined) needInstall = true
      else if (isExactVersion(range) && installed !== range) needInstall = true
    }
    if (!needInstall) {
      return { installed: await describeInstalled(settings.nodeModules, desired), skipped: true }
    }

    if (!sameDependencies(current?.dependencies, dependencies) || current === undefined) {
      await writeFile(manifestPath, `${JSON.stringify({
        name: 'sigma-plus-runtime-deps',
        private: true,
        version: '0.1.0',
        description: 'Sigma Plus 共享 Node 依赖层，由 tool-runtime-deps 维护',
        dependencies,
      }, null, 2)}\n`, 'utf8')
    }

    while (installing) await installing.catch(() => undefined)
    if (signal.aborted) return { installed: [], skipped: false }

    installing = runNpmInstall(settings.directory, settings.registry, signal)
    try {
      const result = await installing
      return { result, installed: await describeInstalled(settings.nodeModules, desired), skipped: false }
    } finally {
      installing = undefined
    }
  }

  ctx.effect(() => tools.register<RuntimeDepsArgs>({
    name: 'runtime_deps',
    description: '共享 Node 依赖层：把体积大、安装慢的第三方依赖（如视频渲染库）统一装在 Sigma Plus 里，'
      + '再用目录联接接入当前工作区，避免每个工作区重复 npm install。'
      + 'action=link 会链接配置清单（或 packages 指定）里已安装到共享层的包；'
      + 'action=ensure 在共享层缺包时安装一次；action=status 查看两边状态。'
      + '工作区里已有的同名包不会被覆盖。',
    parameters: PARAMETERS,
    async execute(args, exec) {
      try {
        const action = args.action
        if (action !== 'ensure' && action !== 'link' && action !== 'status') {
          return failure(`未知 action: ${String(action)}`)
        }
        const parsed = parsePackages(args.packages)
        if (typeof parsed === 'string') return failure(parsed)

        const workspace = resolveWorkspace(args.workspace, exec.cwd)

        if (action === 'link') {
          const names = parsed.length > 0
            ? parsed.map((item) => item.name)
            : Object.keys(settings.packages)
          const outcome = await linkPackages(settings.nodeModules, workspace, names)
          const lines = [`共享层: ${settings.directory}`, `工作区: ${workspace}`]
          if (outcome.linked.length > 0) lines.push(`已链接: ${outcome.linked.join(', ')}`)
          if (outcome.bins.length > 0) lines.push(`已补齐命令: ${outcome.bins.join(', ')}`)
          if (outcome.skipped.length > 0) lines.push(`工作区已有同名包，保持原样: ${outcome.skipped.join(', ')}`)
          if (outcome.missing.length > 0) {
            lines.push(`共享层尚未安装: ${outcome.missing.join(', ')}；先执行 runtime_deps(action="ensure")`)
          }
          const content = lines.join('\n')
          if (outcome.linked.length === 0 && outcome.skipped.length === 0 && outcome.missing.length > 0) {
            return failure(content)
          }
          return success(content, { workspace, ...outcome })
        }

        if (action === 'status') {
          return success(await renderStatus(settings, workspace, parsed), {
            directory: settings.directory,
            nodeModules: settings.nodeModules,
            workspace,
          })
        }

        const desired = toDependencies(parsed, settings.packages)
        exec.progress('正在检查共享依赖…')
        const outcome = await ensure(desired, args.force === true, exec.signal)
        if (outcome.skipped) {
          return success(renderInstalled(settings, desired, outcome.installed, '共享依赖已就绪，无需安装'), {
            directory: settings.directory,
            installed: outcome.installed,
          })
        }
        const result = outcome.result
        if (!result) return failure('安装已取消')
        if (result.error !== undefined) {
          return failure(`无法启动 npm: ${result.error}\n请在终端确认 npm 可用，或手动安装到 ${settings.directory}`)
        }
        if (result.code !== 0) {
          return failure([
            `共享依赖安装失败（exit ${String(result.code)}）`,
            result.output,
          ].filter(Boolean).join('\n'))
        }
        return success(renderInstalled(settings, desired, outcome.installed, '共享依赖安装完成'), {
          directory: settings.directory,
          installed: outcome.installed,
        })
      } catch (error) {
        return failure(errorMessage(error))
      }
    },
  }))

  if (prompt) {
    ctx.effect(() => prompt.section({
      id: 'runtime-deps',
      order: 60,
      title: 'Node 第三方依赖',
      content: [
        '需要 Node 第三方依赖（视频渲染、页面截图等）时，优先用 runtime_deps，不要在目标目录里反复 npm install。',
        `共享依赖层: ${settings.directory}（已配置: ${Object.entries(settings.packages)
          .map(([name, version]) => `${name}@${version}`)
          .join(', ')}）`,
        '- runtime_deps(action="link")：把共享层里的包以目录联接接入当前工作区，之后 node / npx 可直接使用；工作区已有同名包时不覆盖。',
        '- runtime_deps(action="ensure")：共享层缺少包时安装一次；安装完成后再 link。',
        '- runtime_deps(action="status")：查看共享层与当前工作区各自的状态。',
        '清单外的包可传 packages（如 ["some-lib@1.2.3"]），同样走共享层。',
      ].join('\n'),
    }))
  }
}

function resolveSettings(config: RuntimeDepsConfig, homeDir: string): Settings {
  const rawDirectory = config.directory?.trim() || DEFAULT_DIRECTORY
  const directory = isAbsolute(rawDirectory) ? resolve(rawDirectory) : resolve(homeDir, rawDirectory)
  const packages = config.packages && Object.keys(config.packages).length > 0
    ? { ...config.packages }
    : { ...DEFAULT_PACKAGES }
  const registry = config.registry === undefined ? DEFAULT_REGISTRY : config.registry.trim()
  return {
    directory,
    nodeModules: join(directory, 'node_modules'),
    packages,
    registry: registry === '' ? undefined : registry,
  }
}

/** 把工具参数解析成包清单；空数组表示沿用默认清单。 */
function parsePackages(value: unknown): PackageSpec[] | string {
  if (value === undefined) return []
  if (!Array.isArray(value)) return 'packages 必须是字符串数组'
  const parsed: PackageSpec[] = []
  for (const item of value) {
    if (typeof item !== 'string') return 'packages 必须是字符串数组'
    const spec = parsePackageSpec(item)
    if (spec === undefined) return `无法解析包名: ${item}`
    parsed.push(spec)
  }
  return parsed
}

export function parsePackageSpec(input: string): PackageSpec | undefined {
  const spec = input.trim()
  if (spec === '') return undefined
  const at = spec.lastIndexOf('@')
  // 没有版本（包括 @scope/name 这种以 @ 开头的名字）：整个字符串就是包名。
  if (at <= 0) return { name: spec, range: undefined }
  const name = spec.slice(0, at)
  const range = spec.slice(at + 1).trim()
  if (name === '') return undefined
  return { name, range: range === '' ? undefined : range }
}

/** 显式传 packages 时只处理这些包；未写版本则沿用默认清单里的版本。 */
function toDependencies(parsed: readonly PackageSpec[], defaults: Record<string, string>): Record<string, string> {
  const output: Record<string, string> = {}
  if (parsed.length === 0) return { ...defaults }
  for (const item of parsed) {
    output[item.name] = item.range ?? defaults[item.name] ?? 'latest'
  }
  return output
}

async function renderStatus(
  settings: Settings,
  workspace: string,
  parsed: readonly PackageSpec[],
): Promise<string> {
  const names = parsed.length > 0 ? parsed.map((item) => item.name) : Object.keys(settings.packages)
  const lines = [
    `共享层: ${settings.directory}`,
    `工作区: ${workspace}`,
  ]
  for (const name of names) {
    const version = await installedVersion(settings.nodeModules, name)
    const shared = version === undefined ? '未安装' : `已安装 ${version}`
    lines.push(`- ${name}: ${shared}；${await linkState(settings.nodeModules, workspace, name)}`)
  }
  return lines.join('\n')
}

function renderInstalled(
  settings: Settings,
  desired: Record<string, string>,
  installed: Array<{ name: string; version?: string }>,
  title: string,
): string {
  const lines = [title, `目录: ${settings.directory}`]
  for (const [name, range] of Object.entries(desired)) {
    const found = installed.find((item) => item.name === name)
    lines.push(`- ${name}@${range}: ${found?.version === undefined ? '未安装' : found.version}`)
  }
  return lines.join('\n')
}

async function describeInstalled(
  nodeModules: string,
  desired: Record<string, string>,
): Promise<Array<{ name: string; version?: string }>> {
  const output: Array<{ name: string; version?: string }> = []
  for (const name of Object.keys(desired)) {
    const version = await installedVersion(nodeModules, name)
    output.push(version === undefined ? { name } : { name, version })
  }
  return output
}

interface Manifest {
  dependencies?: Record<string, string>
}

async function readManifest(path: string): Promise<Manifest | undefined> {
  try {
    const parsed = JSON.parse(await readFile(path, 'utf8')) as unknown
    if (typeof parsed !== 'object' || parsed === null) return undefined
    const dependencies = (parsed as { dependencies?: unknown }).dependencies
    if (dependencies === undefined) return {}
    if (!isStringRecord(dependencies)) return undefined
    return { dependencies }
  } catch {
    return undefined
  }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  return Object.values(value).every((item) => typeof item === 'string')
}

function sameDependencies(
  left: Record<string, string> | undefined,
  right: Record<string, string>,
): boolean {
  if (left === undefined) return false
  const leftKeys = Object.keys(left)
  const rightKeys = Object.keys(right)
  if (leftKeys.length !== rightKeys.length) return false
  return rightKeys.every((key) => left[key] === right[key])
}

/** 读已安装版本；目录存在但 manifest 损坏时返回 unknown，避免误判成已就绪。 */
async function installedVersion(nodeModules: string, name: string): Promise<string | undefined> {
  try {
    const raw = await readFile(join(nodeModules, name, 'package.json'), 'utf8')
    const parsed = JSON.parse(raw) as { version?: unknown }
    return typeof parsed.version === 'string' ? parsed.version : 'unknown'
  } catch {
    return undefined
  }
}

function isExactVersion(range: string): boolean {
  return /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(range)
}

function resolveWorkspace(value: unknown, cwd: string): string {
  if (typeof value !== 'string' || value.trim() === '') return resolve(cwd)
  const raw = value.trim()
  return isAbsolute(raw) ? resolve(raw) : resolve(cwd, raw)
}

async function linkState(nodeModules: string, workspace: string, name: string): Promise<string> {
  const target = join(workspace, 'node_modules', name)
  const info = await lstat(target).catch(() => undefined)
  if (info === undefined) return '工作区未链接'
  if (!info.isSymbolicLink()) return '工作区有独立副本'
  const real = await realpath(target).catch(() => undefined)
  const source = await realpath(join(nodeModules, name)).catch(() => undefined)
  if (real !== undefined && source !== undefined && samePath(real, source)) return '已链接到共享层'
  return '工作区有其它链接'
}

function samePath(left: string, right: string): boolean {
  const normalize = (value: string): string => {
    const resolved = resolve(value)
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved
  }
  return normalize(left) === normalize(right)
}

async function runNpmInstall(
  cwd: string,
  registry: string | undefined,
  signal: AbortSignal,
): Promise<CommandResult> {
  const args = ['install', '--no-audit', '--no-fund', '--prefer-offline', '--loglevel=error']
  if (registry !== undefined) args.push('--registry', registry)
  return runProcess('npm', args, cwd, signal)
}

function runProcess(
  command: string,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
): Promise<CommandResult> {
  return new Promise((finish) => {
    const child = spawn(command, [...args], {
      cwd,
      // Windows 上 .cmd 包装必须经过 shell；cwd 走参数，命令行里没有带空格的路径。
      shell: process.platform === 'win32',
      windowsHide: true,
      env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false' },
    })

    let output = ''
    const collect = (chunk: Buffer | string): void => {
      output += chunk.toString()
      if (output.length > MAX_OUTPUT) output = output.slice(-MAX_OUTPUT)
    }
    child.stdout?.on('data', collect)
    child.stderr?.on('data', collect)

    const abort = (): void => {
      child.kill()
    }
    signal.addEventListener('abort', abort, { once: true })
    const settle = (result: CommandResult): void => {
      signal.removeEventListener('abort', abort)
      finish({ ...result, output: tidy(output) })
    }
    child.on('error', (error) => settle({ code: null, output, error: errorMessage(error) }))
    child.on('close', (code) => settle({ code, output }))
  })
}

function tidy(text: string): string {
  const lines = text
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
  return lines.slice(-40).join('\n')
}
