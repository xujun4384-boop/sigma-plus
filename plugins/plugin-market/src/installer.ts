import { createHash, randomUUID } from 'node:crypto'
import { cp, mkdir, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { readManifest, type PluginConfigService } from '@sigma-plus/core'
import { readTarGz } from './archive.ts'
import { entryIdOfComponent, type MarketEntry, type MarketMcpComponent, type MarketSource } from './catalog.ts'
import type { InstalledBundle, InstalledComponent, InstalledStore } from './installed.ts'

const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
/** 单个包上限，避免市场条目把磁盘打满。 */
const MAX_BYTES = 64 * 1024 * 1024

export interface InstalledPlugin {
  id: string
  name: string
  version: string
  kind: string
  dir: string
  permissions: string[]
}

export interface InstallRoots {
  /** 插件安装目录。 */
  plugins: string
  /** 技能安装目录（SKILL.md 所在的父目录）。 */
  skills: string
}

export interface BundleInstallOptions extends InstallRoots {
  timeoutMs: number
  store: InstalledStore
  /** 写 MCP 组件配置；没有提供时含 MCP 的包会失败。 */
  configs: PluginConfigService
}

/** 扫描安装目录：每个有合法 plugin.json 的子目录都算已安装。 */
export async function listInstalled(root: string): Promise<InstalledPlugin[]> {
  let names: string[]
  try {
    const items = await readdir(root, { withFileTypes: true })
    names = items.filter((item) => item.isDirectory() && !item.name.startsWith('.')).map((item) => item.name)
  } catch {
    return []
  }

  const installed: InstalledPlugin[] = []
  for (const name of names.sort()) {
    const dir = join(root, name)
    try {
      const manifest = await readManifest(dir)
      installed.push({
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        kind: manifest.kind,
        dir,
        permissions: [...(manifest.permissions ?? [])],
      })
    } catch {
      // 目录里没有合法清单：不是插件，忽略。
    }
  }
  return installed
}

/**
 * 安装一个能力包：按组件类型落地，全部成功后才写安装记录；
 * 中途失败时回滚已落地的组件，不留半套。
 */
export async function installBundle(
  entry: MarketEntry,
  options: BundleInstallOptions,
): Promise<InstalledBundle> {
  if (!ID_PATTERN.test(entry.id)) throw new Error(`包 id 不合法: ${entry.id}`)
  if (options.store.get(entry.id)) throw new Error(`包已安装: ${entry.id}`)

  const installed: InstalledComponent[] = []
  const appliedMcp: string[] = []
  try {
    for (const component of entry.components) {
      switch (component.type) {
        case 'plugin': {
          const plugin = await installPluginSource(
            component.id,
            component.source,
            options.plugins,
            options.timeoutMs,
            { allowUi: entry.trusted === true },
          )
          installed.push({ type: 'plugin', id: plugin.id, path: plugin.dir })
          break
        }
        case 'skill': {
          const id = entryIdOfComponent(entry.id, component)
          const path = await installSkillSource(id, component.source, options.skills, options.timeoutMs)
          installed.push({ type: 'skill', id, path })
          break
        }
        case 'mcp': {
          const id = await installMcpComponent(entry.id, component, options.configs)
          installed.push({ type: 'mcp', id })
          appliedMcp.push(id)
          break
        }
      }
    }

    const bundle: InstalledBundle = {
      id: entry.id,
      name: entry.name,
      version: entry.version,
      installedAt: new Date().toISOString(),
      components: installed,
    }
    await options.store.save(bundle)
    return bundle
  } catch (error) {
    await removePaths(installed)
    for (const id of appliedMcp) await removeMcpComponent(id, options.configs)
    throw error
  }
}

/** 兼容旧调用：只安装条目里的第一个插件组件。 */
export async function installEntry(
  entry: MarketEntry,
  root: string,
  timeoutMs: number,
): Promise<InstalledPlugin> {
  const component = entry.components.find((item) => item.type === 'plugin')
  if (!component || component.type !== 'plugin') {
    throw new Error(`市场条目没有插件组件: ${entry.id}`)
  }
  return installPluginSource(component.id, component.source, root, timeoutMs)
}

/** 卸载一个能力包：按记录精确清理插件/技能目录，并移除 MCP server。 */
export async function uninstallBundle(
  bundle: InstalledBundle,
  roots: InstallRoots,
  store: InstalledStore,
  configs: PluginConfigService,
): Promise<void> {
  for (const component of bundle.components) {
    if (component.type === 'mcp') {
      await removeMcpComponent(component.id, configs)
      continue
    }
    const path = component.path
    if (!path) continue
    const root = component.type === 'plugin' ? roots.plugins : roots.skills
    await removeInstalledPath(root, { ...component, path })
  }
  await store.remove(bundle.id)
}

/** 只安装插件来源；目录来源与 tar.gz 来源共用同一套临时目录 + 校验流程。 */
export async function installPluginSource(
  id: string | undefined,
  source: MarketSource,
  root: string,
  timeoutMs: number,
  options: { allowUi?: boolean } = {},
): Promise<InstalledPlugin> {
  if (id !== undefined && !ID_PATTERN.test(id)) throw new Error(`插件 id 不合法: ${id}`)
  await mkdir(root, { recursive: true })

  const temp = join(root, `.install-${id ?? 'plugin'}-${randomUUID()}`)
  try {
    await materialize(source, temp, timeoutMs)
    const manifest = await readManifest(temp)
    if (id !== undefined && manifest.id !== id) {
      throw new Error(`插件清单 id 与市场条目不匹配: ${manifest.id} != ${id}`)
    }
    if (!ID_PATTERN.test(manifest.id)) throw new Error(`插件 id 不合法: ${manifest.id}`)
    const target = join(root, manifest.id)
    if (await isDirectory(target)) throw new Error(`插件已安装: ${manifest.id}`)

    // 浏览器代码会拿到整个宿主桥：只有官方清单（trusted）的包才允许安装。
    if (manifest.kind === 'ui' && options.allowUi !== true) {
      throw new Error('市场插件暂不支持携带浏览器界面代码，请在 plugin.json 里声明 ui')
    }
    await rename(temp, target)
    return {
      id: manifest.id,
      name: manifest.name,
      version: manifest.version,
      kind: manifest.kind,
      dir: target,
      permissions: [...(manifest.permissions ?? [])],
    }
  } catch (error) {
    await rm(temp, { recursive: true, force: true })
    throw error
  }
}

/** 安装技能组件：目标目录里必须有 SKILL.md。 */
export async function installSkillSource(
  id: string,
  source: MarketSource,
  root: string,
  timeoutMs: number,
): Promise<string> {
  if (!ID_PATTERN.test(id)) throw new Error(`技能 id 不合法: ${id}`)
  await mkdir(root, { recursive: true })
  const target = join(root, id)
  if (await isDirectory(target)) throw new Error(`技能已安装: ${id}`)

  const temp = join(root, `.install-${id}-${randomUUID()}`)
  try {
    await materialize(source, temp, timeoutMs)
    await ensureSkillFile(temp)
    await rename(temp, target)
    return target
  } catch (error) {
    await rm(temp, { recursive: true, force: true })
    throw error
  }
}

/** 卸载只允许删除安装目录内的子目录，防止 id 或符号链接越界。 */
export async function uninstallEntry(id: string, root: string): Promise<void> {
  if (!ID_PATTERN.test(id)) throw new Error(`插件 id 不合法: ${id}`)
  const removed = await removeInstalledPath(root, { type: 'plugin', id, path: join(root, id) })
  if (!removed) throw new Error(`插件未安装: ${id}`)
}

/** @returns 目录存在并已删除时为 true；本来就不存在时为 false。 */
async function removeInstalledPath(
  root: string,
  component: InstalledComponent & { path: string },
): Promise<boolean> {
  const target = resolve(component.path)
  const base = resolve(root)
  const rel = relative(base, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || basename(target) !== component.id) {
    throw new Error(`拒绝卸载安装目录之外的路径: ${component.path}`)
  }
  if (!await isDirectory(target)) return false
  await rm(target, { recursive: true, force: true })
  return true
}

async function removePaths(components: readonly InstalledComponent[]): Promise<void> {
  for (const component of components) {
    if (component.path) await rm(component.path, { recursive: true, force: true })
  }
}

/** mcp-client 配置面板允许的 settingsSchema 字段；未知字段会让配置校验失败。 */
const SETTINGS_SCHEMA_KEYS = new Set([
  'credential',
  'label',
  'type',
  'allowCustom',
  'customPlaceholder',
  'placeholder',
  'help',
  'options',
])

/** 安装前校验 MCP 配置，坏包只能失败自己，不能写进 profile 拖垮内核。 */
function assertMcpConfig(config: Record<string, unknown>, id: string): void {
  const command = config.command
  const url = config.url
  if (command !== undefined && typeof command !== 'string') throw new Error(`${id} 的 command 必须是字符串`)
  if (url !== undefined && typeof url !== 'string') throw new Error(`${id} 的 url 必须是字符串`)
  if (!command && !url) throw new Error(`${id} 缺少 command 或 url`)
  const transport = config.transport
  if (transport !== undefined && !['stdio', 'http', 'sse'].includes(String(transport))) {
    throw new Error(`${id} 的 transport 不合法`)
  }
  const args = config.args
  if (args !== undefined && (!Array.isArray(args) || args.some((item) => typeof item !== 'string'))) {
    throw new Error(`${id} 的 args 必须是字符串数组`)
  }
  const env = config.env
  if (env !== undefined && (!isObject(env) || Object.values(env).some((item) => typeof item !== 'string'))) {
    throw new Error(`${id} 的 env 必须是字符串键值`)
  }
  const headers = config.headers
  if (headers !== undefined && (!isObject(headers) || Object.values(headers).some((item) => typeof item !== 'string'))) {
    throw new Error(`${id} 的 headers 必须是字符串键值`)
  }
  const timeoutMs = config.timeoutMs
  if (timeoutMs !== undefined && (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 0)) {
    throw new Error(`${id} 的 timeoutMs 必须是非负数字`)
  }
  const schema = config.settingsSchema
  if (schema !== undefined) {
    if (!Array.isArray(schema)) throw new Error(`${id} 的 settingsSchema 必须是数组`)
    for (const [index, field] of schema.entries()) {
      if (!isObject(field)) throw new Error(`${id} 的 settingsSchema[${index}] 必须是对象`)
      for (const key of Object.keys(field)) {
        if (!SETTINGS_SCHEMA_KEYS.has(key)) {
          throw new Error(`${id} 的 settingsSchema[${index}] 含未知字段 ${key}`)
        }
      }
      if (typeof field.credential !== 'string' || !field.credential) {
        throw new Error(`${id} 的 settingsSchema[${index}] 缺少 credential`)
      }
      if (typeof field.label !== 'string' || !field.label) {
        throw new Error(`${id} 的 settingsSchema[${index}] 缺少 label`)
      }
      if (field.type !== 'text' && field.type !== 'select') {
        throw new Error(`${id} 的 settingsSchema[${index}] type 不合法`)
      }
      if (field.options !== undefined && !Array.isArray(field.options)) {
        throw new Error(`${id} 的 settingsSchema[${index}].options 必须是数组`)
      }
    }
  }
}

/** 把 MCP server 追加到 mcp-client 配置；同 id 已存在时拒绝。 */
async function installMcpComponent(
  entryId: string,
  component: MarketMcpComponent,
  configs: PluginConfigService,
): Promise<string> {
  const config = { ...component.config }
  const declared = typeof config.id === 'string' && config.id ? config.id : undefined
  const id = component.id ?? declared ?? entryId
  if (declared !== undefined && declared !== id) {
    throw new Error(`MCP 配置 id 与组件 id 不一致: ${declared} != ${id}`)
  }
  if (!ID_PATTERN.test(id)) throw new Error(`MCP server id 不合法: ${id}`)
  assertMcpConfig(config, id)

  const current = configs.get('mcp-client')
  const servers = Array.isArray(current.servers) ? current.servers : []
  if (servers.some((item) => isObject(item) && item.id === id)) {
    throw new Error(`MCP server 已存在: ${id}`)
  }
  await configs.set('mcp-client', { ...current, servers: [...servers, { ...config, id }] })
  return id
}

async function removeMcpComponent(id: string, configs: PluginConfigService): Promise<void> {
  const current = configs.get('mcp-client')
  const servers = Array.isArray(current.servers) ? current.servers : []
  const next = servers.filter((item) => !(isObject(item) && item.id === id))
  if (next.length === servers.length) return
  await configs.set('mcp-client', { ...current, servers: next })
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 把目录或 tar.gz 落到临时目录；插件与技能共用。 */
async function materialize(source: MarketSource, temp: string, timeoutMs: number): Promise<void> {
  if (source.dir) {
    // 目录来源直接复制；temp 不存在时 cp 会以它为根创建。
    await cp(source.dir, temp, { recursive: true })
    return
  }
  if (source.url) {
    await downloadAndExtract(source, temp, timeoutMs)
    return
  }
  throw new Error('市场条目缺少安装来源')
}

async function downloadAndExtract(source: MarketSource, temp: string, timeoutMs: number): Promise<void> {
  const url = source.url
  if (!url) throw new Error('市场条目缺少下载地址')

  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
  if (!response.ok) throw new Error(`下载失败: HTTP ${response.status}`)
  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.byteLength > MAX_BYTES) throw new Error('插件包超过大小上限')

  const expected = source.sha256?.toLowerCase()
  if (expected) {
    const actual = createHash('sha256').update(buffer).digest('hex')
    if (actual !== expected) throw new Error('插件包校验失败（sha256 不匹配）')
  }

  const files = readTarGz(buffer)
  if (files.length === 0) throw new Error('插件包为空或格式不受支持')
  for (const file of files) {
    const target = safePath(temp, file.path)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, file.data)
  }
}

/** 技能目录约定是 SKILL.md；从旧仓库迁移时常见小写 skill.md，这里顺手改名。 */
async function ensureSkillFile(dir: string): Promise<void> {
  const upper = join(dir, 'SKILL.md')
  if (await isFile(upper)) return
  const lower = join(dir, 'skill.md')
  if (await isFile(lower)) {
    await rename(lower, upper)
    return
  }
  throw new Error('技能包缺少 SKILL.md')
}

function safePath(root: string, archivePath: string): string {
  const normalized = archivePath.replace(/\\/gu, '/')
  const parts = normalized.split('/')
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/u.test(normalized)) {
    throw new Error(`插件包包含绝对路径: ${archivePath}`)
  }
  if (parts.some((part) => part === '..' || part === '.' || part === '')) {
    throw new Error(`插件包包含越界路径: ${archivePath}`)
  }
  const target = resolve(root, ...parts)
  const rel = relative(root, target)
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`插件包包含越界路径: ${archivePath}`)
  }
  return target
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}
