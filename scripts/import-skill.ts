import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseSkillFile } from '../plugins/skill-filesystem/src/frontmatter.ts'

/**
 * 把上游技能目录原样导入市场：
 *   market/skills/<id>/        SKILL.md + scripts/references 等
 *   market/catalog.json        合并一个 skill-only 能力包条目
 *
 * 刻意不做代码改写：上游是 Python / Node / CLI 都保持原样，由模型按 SKILL.md 执行。
 */

export interface ImportSkillOptions {
  source: string
  id?: string
  name?: string
  version?: string
  description?: string
  catalogPath?: string
  skillsDir?: string
  force?: boolean
}

export interface ImportSkillResult {
  id: string
  name: string
  version: string
  dir: string
  catalogPath: string
}

interface CatalogPluginEntry {
  id: string
  name: string
  version: string
  kind?: string
  description?: string
  components?: unknown[]
  [key: string]: unknown
}

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.trae', '.sigma2.0'])
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db'])
const SKIP_SUFFIX = ['.pyc', '.pyo']

export async function importSkill(options: ImportSkillOptions): Promise<ImportSkillResult> {
  const source = resolve(options.source)
  const catalogPath = resolve(options.catalogPath ?? join(process.cwd(), 'market', 'catalog.json'))
  const skillsDir = resolve(options.skillsDir ?? join(process.cwd(), 'market', 'skills'))
  const sourceStat = await stat(source).catch(() => undefined)
  if (!sourceStat?.isDirectory()) throw new Error(`技能来源不是目录: ${source}`)

  const skillFile = await findSkillFile(source)
  if (!skillFile) throw new Error(`技能目录缺少 SKILL.md: ${source}`)
  const parsed = parseSkillFile(await readFile(skillFile, 'utf8'))

  const name = (options.name ?? parsed.data.name ?? basename(source)).trim()
  const id = (options.id ?? slug(name) ?? slug(basename(source)) ?? '').trim()
  if (!ID_PATTERN.test(id)) {
    throw new Error(`技能 id 不合法: ${id || '(空)'}；请用 --id 指定 kebab-case 名称`)
  }
  const version = (options.version ?? '0.1.0').trim()
  const description = (options.description ?? parsed.data.description ?? firstLine(parsed.body) ?? name).trim()

  const target = join(skillsDir, id)
  if (await exists(target)) {
    if (!options.force) throw new Error(`技能已存在: ${target}（需要覆盖请加 --force）`)
    await rm(target, { recursive: true, force: true })
  }
  await mkdir(skillsDir, { recursive: true })
  await cp(source, target, {
    recursive: true,
    filter: (path) => shouldCopy(path, source),
  })
  await normalizeSkillFile(target)

  const dir = relative(dirname(catalogPath), target).split(sep).join('/')
  await upsertCatalog(catalogPath, { id, name, version, description, dir })
  return { id, name, version, dir: target, catalogPath }
}

/** 上游大小写不统一：优先 SKILL.md，其次 skill.md。 */
async function findSkillFile(dir: string): Promise<string | undefined> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files = entries.filter((item) => item.isFile()).map((item) => item.name)
  const exact = files.find((name) => name === 'SKILL.md')
  if (exact) return join(dir, exact)
  const lower = files.find((name) => name.toLowerCase() === 'skill.md')
  return lower ? join(dir, lower) : undefined
}

/** 统一成 SKILL.md，skill-filesystem 只认这个名字。 */
async function normalizeSkillFile(target: string): Promise<void> {
  const entries = await readdir(target, { withFileTypes: true })
  const names = entries.filter((item) => item.isFile()).map((item) => item.name)
  // Windows 大小写不敏感，不能用 exists() 判断；必须看目录里的真实文件名。
  if (names.includes('SKILL.md')) return
  const lower = names.find((name) => name.toLowerCase() === 'skill.md')
  if (!lower) throw new Error(`导入后找不到 SKILL.md: ${target}`)
  // 大小写重命名在部分文件系统上需要经过一个临时名。
  const temp = join(target, `.skill-${Date.now()}.md`)
  await rename(join(target, lower), temp)
  await rename(temp, join(target, 'SKILL.md'))
}

function shouldCopy(path: string, root: string): boolean {
  const name = basename(path)
  if (name === basename(root)) return true
  if (SKIP_DIRS.has(name) || SKIP_FILES.has(name)) return false
  return !SKIP_SUFFIX.some((suffix) => name.endsWith(suffix))
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
}

function firstLine(body: string): string {
  return body.split('\n').map((line) => line.trim()).find((line) => line !== '') ?? ''
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function upsertCatalog(
  catalogPath: string,
  entry: { id: string; name: string; version: string; description: string; dir: string },
): Promise<void> {
  let plugins: CatalogPluginEntry[] = []
  try {
    const parsed = JSON.parse(await readFile(catalogPath, 'utf8')) as { plugins?: unknown }
    if (Array.isArray(parsed.plugins)) plugins = parsed.plugins as CatalogPluginEntry[]
  } catch {
    // 首次导入时清单还不存在。
  }

  const next: CatalogPluginEntry = {
    id: entry.id,
    name: entry.name,
    version: entry.version,
    kind: 'skill',
    description: entry.description,
    components: [{
      type: 'skill',
      id: entry.id,
      source: { dir: entry.dir },
    }],
  }
  const index = plugins.findIndex((item) => item.id === entry.id)
  if (index >= 0) plugins[index] = next
  else plugins.push(next)
  plugins.sort((left, right) => left.id.localeCompare(right.id))

  await mkdir(dirname(catalogPath), { recursive: true })
  await writeFile(catalogPath, `${JSON.stringify({ version: 1, plugins }, null, 2)}\n`, 'utf8')
}

function parseArgs(argv: string[]): ImportSkillOptions {
  const values = new Map<string, string>()
  const flags = new Set<string>()
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index] ?? ''
    if (!arg.startsWith('--')) continue
    const [key, inline] = arg.slice(2).split('=', 2)
    if (!key) continue
    if (inline !== undefined) {
      values.set(key, inline)
      continue
    }
    const next = argv[index + 1]
    if (next !== undefined && !next.startsWith('--')) {
      values.set(key, next)
      index += 1
    } else {
      flags.add(key)
    }
  }
  const source = values.get('source')
  if (!source) {
    throw new Error('用法: npm run import:skill -- --source <技能目录> [--id <id>] [--name <名称>] [--version <版本>] [--force]')
  }
  return {
    source,
    ...(values.get('id') ? { id: values.get('id') } : {}),
    ...(values.get('name') ? { name: values.get('name') } : {}),
    ...(values.get('version') ? { version: values.get('version') } : {}),
    ...(values.get('description') ? { description: values.get('description') } : {}),
    ...(values.get('catalog') ? { catalogPath: values.get('catalog') } : {}),
    ...(values.get('skills-dir') ? { skillsDir: values.get('skills-dir') } : {}),
    force: flags.has('force') || values.get('force') === 'true',
  }
}

const invoked = process.argv[1]
if (invoked && isAbsolute(invoked)) {
  const scriptPath = fileURLToPath(import.meta.url)
  if (resolve(invoked) === scriptPath) {
    try {
      const options = parseArgs(process.argv.slice(2))
      const result = await importSkill(options)
      console.log(`已导入技能 ${result.id}@${result.version}`)
      console.log(`  目录: ${result.dir}`)
      console.log(`  清单: ${result.catalogPath}`)
    } catch (error) {
      console.error(`导入失败: ${error instanceof Error ? error.message : String(error)}`)
      process.exit(1)
    }
  }
}
