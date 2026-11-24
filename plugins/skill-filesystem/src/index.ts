import { access, lstat, readdir, readFile, rm, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  Context,
  JsonSchema,
  KernelPaths,
  PluginConfigService,
  PluginRpcRegistry,
  SkillDefinition,
  SkillRegistry,
  SkillSummary,
} from '@sigma-plus/core'
import { parseSkillFile } from './frontmatter.ts'

export interface SkillFsConfig {
  /** 项目私有技能目录（相对项目根）；空数组表示不扫项目根。 */
  defaultDirs?: string[]
  /** 额外技能目录（相对项目根）；支持绝对路径与 ~ 展开。 */
  dirs?: string[]
  /** 全局技能目录（相对用户主目录）；省略时扫 ~/.sigma-plus/skills 与 ~/.agents/skills。 */
  userDirs?: string[]
  /** 已停用的技能名：停用后不进入技能目录，也无法被 skill 工具加载。 */
  disabled?: string[]
}

/**
 * 分层顺序（同名先到先得）：
 * 项目 .sigma-plus/skills → 项目 .agents/skills → 自定义目录 → 全局技能目录。
 * 项目根取最近的 .git 祖先，子目录打开时也能命中仓库级技能。
 */
export const DEFAULT_SKILL_DIRS = ['.sigma-plus/skills', '.agents/skills']

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    defaultDirs: {
      type: 'array',
      items: { type: 'string' },
      default: DEFAULT_SKILL_DIRS,
      description: '相对项目根扫描的技能目录；空数组则不扫项目根',
    },
    dirs: {
      type: 'array',
      items: { type: 'string' },
      description: '额外技能目录（相对项目根，支持绝对路径与 ~）',
    },
    userDirs: {
      type: 'array',
      items: { type: 'string' },
      description: '全局技能目录（相对用户主目录）；省略时扫 ~/.sigma-plus/skills 与 ~/.agents/skills',
    },
    disabled: {
      type: 'array',
      items: { type: 'string' },
      description: '已停用的技能名；停用后不会进入技能目录，skill 工具也会拒绝加载',
    },
  },
}

/**
 * 本地技能发现：目录里的 `SKILL.md` 或平铺的 `<name>.md` 就是一份技能。
 * 只负责"有哪些技能、正文是什么"，不认识工具、依赖或执行方式。
 */
export default class SkillFilesystem implements SkillRegistry {
  static provides = 'skills'
  static Config = Config

  readonly #defaultDirs: readonly string[]
  readonly #dirs: readonly string[]
  readonly #userDirs: readonly string[]
  /** 市场安装目录：这里的技能由市场管理，不能从设置页直接删。 */
  readonly #marketDir: string | undefined
  /** 停用名单只影响「呈现与加载」，技能文件本身不动；删除仍走市场/CLI。 */
  #disabled: Set<string>

  constructor(ctx: Context, config: SkillFsConfig) {
    this.#defaultDirs = config.defaultDirs ?? DEFAULT_SKILL_DIRS
    this.#dirs = config.dirs ?? []
    const homeDir = ctx.get<KernelPaths>('paths')?.homeDir
    // 市场把技能装到 <home>/skills；显式配置 userDirs 时以配置为准。
    this.#userDirs = config.userDirs ?? defaultUserSkillDirs(homeDir)
    this.#marketDir = homeDir ? resolve(join(homeDir, 'skills')) : undefined
    this.#disabled = new Set(config.disabled ?? [])
    this.#registerOperations(ctx)
  }

  async list(cwd: string): Promise<SkillSummary[]> {
    const skills = (await this.#discover(cwd)).filter((skill) => !this.#disabled.has(skill.name))
    return skills.map((skill) => ({
      name: skill.name,
      description: skill.description,
      ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
      ...(skill.path === undefined ? {} : { path: skill.path }),
      ...(skill.source === undefined ? {} : { source: skill.source }),
      ...(skill.modelInvocable === undefined ? {} : { modelInvocable: skill.modelInvocable }),
    }))
  }

  async load(cwd: string, name: string): Promise<SkillDefinition | undefined> {
    if (this.#disabled.has(name)) return undefined
    const skills = await this.#discover(cwd)
    return skills.find((skill) => skill.name === name)
  }

  /**
   * 设置页用的操作：list 连已停用的技能一起返回，set-enabled 改停用名单，remove 删除文件。
   * 只由内核插件上下文注册，测试里直接 new 出来的实例没有 pluginId，会跳过。
   */
  #registerOperations(ctx: Context): void {
    if (!ctx.pluginId) return
    const rpc = ctx.get<PluginRpcRegistry>('rpc')
    if (!rpc) return

    ctx.effect(() => rpc.register(ctx, 'list', {
      description: '列出全部技能（含已停用），供设置页展示、启停与清理',
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          cwd: { type: 'string', description: '按哪个工作目录解析技能；省略时用进程当前目录' },
        },
      },
      execute: async (payload: { cwd?: unknown } | undefined) => {
        const cwd = typeof payload?.cwd === 'string' && payload.cwd.trim()
          ? payload.cwd.trim()
          : process.cwd()
        const roots = await this.#roots(cwd)
        const skills = await this.#discover(cwd)
        return skills.map((skill) => {
          const target = skillTarget(skill, roots)
          return {
            name: skill.name,
            description: skill.description,
            ...(skill.whenToUse === undefined ? {} : { whenToUse: skill.whenToUse }),
            ...(skill.path === undefined ? {} : { path: skill.path }),
            ...(skill.source === undefined ? {} : { source: skill.source }),
            baseDir: skill.baseDir,
            enabled: !this.#disabled.has(skill.name),
            // 市场安装的技能由安装记录管理，删除必须走市场。
            managed: this.#marketDir !== undefined && isInsideDir(this.#marketDir, target),
          }
        })
      },
    }))

    ctx.effect(() => rpc.register(ctx, 'set-enabled', {
      description: '启用或停用技能；停用后不会出现在技能目录里，skill 工具也会拒绝加载',
      inputSchema: {
        type: 'object',
        required: ['name', 'enabled'],
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          enabled: { type: 'boolean' },
        },
      },
      execute: async ({ name, enabled }: { name: string; enabled: boolean }) => {
        const trimmed = name.trim()
        if (!trimmed) throw new Error('技能名不能为空')
        const next = new Set(this.#disabled)
        if (enabled) next.delete(trimmed)
        else next.add(trimmed)
        this.#disabled = next
        await this.#persistDisabled(ctx)
        return { name: trimmed, enabled }
      },
    }))

    ctx.effect(() => rpc.register(ctx, 'remove', {
      description: '删除磁盘上的技能（目录型技能删除整个目录）；市场安装的技能请走市场卸载',
      inputSchema: {
        type: 'object',
        required: ['name'],
        additionalProperties: false,
        properties: {
          name: { type: 'string' },
          cwd: { type: 'string', description: '按哪个工作目录解析技能；省略时用进程当前目录' },
        },
      },
      execute: async ({ name, cwd }: { name: string; cwd?: string }) => {
        const trimmed = name.trim()
        if (!trimmed) throw new Error('技能名不能为空')
        const workdir = typeof cwd === 'string' && cwd.trim() ? cwd.trim() : process.cwd()
        const roots = await this.#roots(workdir)
        const skill = (await this.#discover(workdir)).find((item) => item.name === trimmed)
        if (!skill) throw new Error(`没有找到技能: ${trimmed}`)

        const target = resolve(skillTarget(skill, roots))
        if (this.#marketDir !== undefined && isInsideDir(this.#marketDir, target)) {
          throw new Error('这是市场安装的技能，请在市场里卸载，避免安装记录不一致')
        }
        if (!roots.some((root) => isInsideDir(resolve(root), target))) {
          throw new Error(`拒绝删除技能目录之外的路径: ${target}`)
        }

        // 跟随链接只删链接本身；真实目录才递归删除。
        const info = await lstat(target)
        if (info.isSymbolicLink() || !info.isDirectory()) await unlink(target)
        else await rm(target, { recursive: true, force: true })

        if (this.#disabled.delete(trimmed)) await this.#persistDisabled(ctx)
        return { name: trimmed, path: target }
      },
    }))
  }

  /** 停用名单写回插件配置，重启后仍然保持。 */
  async #persistDisabled(ctx: Context): Promise<void> {
    const configs = ctx.get<PluginConfigService>('configs')
    if (!configs) return
    await configs.set('skill-filesystem', {
      ...configs.get('skill-filesystem'),
      disabled: [...this.#disabled].sort(),
    })
  }

  /** 同名技能按根目录顺序先到先得；根目录顺序稳定，结果可复现。 */
  async #discover(cwd: string): Promise<SkillDefinition[]> {
    const byName = new Map<string, SkillDefinition>()
    for (const root of await this.#roots(cwd)) {
      for (const skill of await readSkills(root)) {
        if (!byName.has(skill.name)) byName.set(skill.name, skill)
      }
    }
    return [...byName.values()].sort((left, right) => left.name.localeCompare(right.name))
  }

  async #roots(cwd: string): Promise<string[]> {
    const projectRoot = await findProjectRoot(cwd)
    const roots = this.#defaultDirs.map((dir) => resolveDir(projectRoot, dir))
    for (const dir of this.#dirs) roots.push(resolveDir(projectRoot, dir))
    for (const dir of this.#userDirs) roots.push(resolveUserDir(dir))
    return roots
  }
}

/** 全局根：内核 home 优先（市场安装位置），再兼容旧的 ~/.sigma-plus 与 ~/.agents。 */
function defaultUserSkillDirs(homeDir?: string): string[] {
  const override = process.env.SIGMA_PLUS_HOME?.trim()
  const sigmaHome = override ? resolve(override) : join(homedir(), '.sigma-plus')
  const dirs = [
    ...(homeDir ? [join(homeDir, 'skills')] : []),
    join(sigmaHome, 'skills'),
    join(homedir(), '.agents', 'skills'),
  ]
  return [...new Set(dirs.map((dir) => resolve(dir)))]
}

/** 项目根：最近的包含 .git 的祖先；没有则退回当前工作目录。 */
async function findProjectRoot(cwd: string): Promise<string> {
  const start = resolve(cwd)
  let current = start
  for (;;) {
    if (await pathExists(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return start
    current = parent
  }
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

/** 项目根下的目录：支持 ~ 与绝对路径。 */
function resolveDir(projectRoot: string, dir: string): string {
  const expanded = expandHome(dir)
  return isAbsolute(expanded) ? expanded : resolve(projectRoot, expanded)
}

/** 全局目录：相对路径以用户主目录为基准。 */
function resolveUserDir(dir: string): string {
  const expanded = expandHome(dir)
  return isAbsolute(expanded) ? expanded : resolve(homedir(), expanded)
}

function expandHome(dir: string): string {
  if (dir === '~') return homedir()
  if (dir.startsWith('~/') || dir.startsWith('~\\')) return join(homedir(), dir.slice(2))
  return dir
}

async function readSkills(dir: string): Promise<SkillDefinition[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return []
    throw error
  })

  const skills: SkillDefinition[] = []
  for (const entry of entries) {
    const full = join(dir, entry.name)
    // 市场技能常用符号链接 / Windows junction；跟随一次，拿到真实类型。
    const info = entry.isSymbolicLink() ? await stat(full).catch(() => undefined) : entry
    if (!info) continue
    if (info.isDirectory()) {
      try {
        const skill = await readSkillFile(join(full, 'SKILL.md'), entry.name, full)
        if (skill) skills.push(skill)
      } catch {
        // 单个技能的 frontmatter/内容损坏只跳过它自己，不能让整个技能目录失效。
      }
      continue
    }
    if (!info.isFile() || extname(entry.name).toLowerCase() !== '.md') continue
    try {
      const skill = await readSkillFile(full, basename(entry.name, extname(entry.name)), dir)
      if (skill) skills.push(skill)
    } catch {
      // 同上：坏文件只影响自己。
    }
  }
  return skills
}

async function readSkillFile(
  path: string,
  fallbackName: string,
  baseDir: string,
): Promise<SkillDefinition | undefined> {
  const text = await readFile(path, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') return undefined
    throw error
  })
  if (text === undefined) return undefined

  const { data, body } = parseSkillFile(text)
  const name = (data.name || fallbackName).trim()
  if (!name) return undefined

  const description = (data.description || firstMeaningfulLine(body) || name).trim()
  const modelInvocable = !isEnabled(data['disable-model-invocation'])
  return {
    name,
    description,
    ...(data.whenToUse ? { whenToUse: data.whenToUse } : {}),
    path,
    source: 'filesystem',
    ...(modelInvocable ? {} : { modelInvocable: false }),
    body,
    baseDir,
  }
}

/** 市场技能常用这几种布尔写法；无法识别的一律按 false 处理，宁可少暴露。 */
function isEnabled(value: string | undefined): boolean {
  if (value === undefined) return false
  return ['true', 'yes', 'on', '1'].includes(value.trim().toLowerCase())
}

/** 没有 description 时用正文第一行兜底：宁可展示得糙一点，也不让技能消失。 */
function firstMeaningfulLine(body: string): string {
  for (const line of body.split('\n')) {
    const text = line.trim().replace(/^#+\s*/u, '')
    if (text) return text
  }
  return ''
}

/** 目录型技能的 baseDir 是技能目录；平铺型技能的 baseDir 正好是扫描根。 */
function skillTarget(skill: SkillDefinition, roots: readonly string[]): string {
  const base = resolve(skill.baseDir)
  const isRoot = roots.some((root) => resolve(root) === base)
  return isRoot ? (skill.path ?? skill.baseDir) : skill.baseDir
}

/** target 是否严格位于 dir 之内；等于 dir 也算越界，避免误删扫描根。 */
function isInsideDir(dir: string, target: string): boolean {
  const rel = relative(resolve(dir), resolve(target))
  return rel !== ''
    && rel !== '..'
    && !rel.startsWith(`..${sep}`)
    && !isAbsolute(rel)
}
