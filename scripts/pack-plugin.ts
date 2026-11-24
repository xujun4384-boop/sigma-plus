import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync } from 'node:zlib'
import { build } from 'esbuild'

/**
 * 把插件目录打成市场可分发的产物：
 *   market/packages/<id>-<version>/   解包目录（本地市场直接安装）
 *   market/packages/<id>-<version>.tar.gz  + sha256（未来托管到 OSS/CDN）
 * 同时把条目合并进 market/catalog.json。
 */

export interface PackOptions {
  pluginDir: string
  /** 输出目录，默认 <projectRoot>/market/packages */
  packagesDir?: string
  /** 清单文件，默认 <projectRoot>/market/catalog.json */
  catalogPath?: string
  projectRoot?: string
}

export interface PackResult {
  id: string
  version: string
  dir: string
  archive: string
  sha256: string
  catalogPath: string
}

interface PluginManifest {
  id: string
  name: string
  version: string
  kind: string
  entry?: string
  runtime?: string
  description?: string
  author?: string
  homepage?: string
  permissions?: string[]
  [key: string]: unknown
}

interface CatalogEntry {
  id: string
  name: string
  version: string
  kind?: string
  description?: string
  author?: string
  homepage?: string
  permissions?: string[]
  source: { dir: string }
}

const SKIP_DIRS = new Set(['node_modules', 'src', 'tests', 'dist', '.git', '.trae'])
const SKIP_FILES = new Set(['package.json', 'tsconfig.json', 'plugin.json'])
const SKIP_SUFFIX = ['.map', '.test.ts']

export async function packPlugin(options: PackOptions): Promise<PackResult> {
  const projectRoot = resolve(options.projectRoot ?? process.cwd())
  const pluginDir = resolve(options.pluginDir)
  const packagesDir = resolve(options.packagesDir ?? join(projectRoot, 'market', 'packages'))
  const catalogPath = resolve(options.catalogPath ?? join(projectRoot, 'market', 'catalog.json'))

  const manifest = JSON.parse(await readFile(join(pluginDir, 'plugin.json'), 'utf8')) as PluginManifest
  assertManifest(manifest, pluginDir)
  if (manifest.kind === 'ui') {
    throw new Error('市场插件不支持浏览器 UI 代码；请改用声明式 ui（plugin.json 里的 ui 字段）')
  }
  if ((manifest.runtime ?? 'node') !== 'node') {
    throw new Error(`第一期只打包 node 运行时插件，收到 ${manifest.runtime}`)
  }

  const name = `${manifest.id}-${manifest.version}`
  const outDir = join(packagesDir, name)
  await rm(outDir, { recursive: true, force: true })
  await mkdir(join(outDir, 'dist'), { recursive: true })

  const entry = resolve(pluginDir, manifest.entry ?? './src/index.ts')
  await build({
    entryPoints: [entry],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: ['node22'],
    outfile: join(outDir, 'dist', 'index.mjs'),
    absWorkingDir: projectRoot,
    logLevel: 'silent',
  })

  await copyAssets(pluginDir, outDir)
  const packaged: PluginManifest = {
    ...manifest,
    runtime: 'node',
    entry: './dist/index.mjs',
  }
  await writeFile(join(outDir, 'plugin.json'), `${JSON.stringify(packaged, null, 2)}\n`, 'utf8')

  const archive = join(packagesDir, `${name}.tar.gz`)
  const sha256 = await writeTarGz(outDir, archive)
  const entryDir = relative(dirname(catalogPath), outDir).split(sep).join('/')
  await upsertCatalog(catalogPath, manifest, entryDir)

  return { id: manifest.id, version: manifest.version, dir: outDir, archive, sha256, catalogPath }
}

function assertManifest(manifest: PluginManifest, dir: string): void {
  for (const key of ['id', 'name', 'version', 'kind'] as const) {
    if (typeof manifest[key] !== 'string' || !manifest[key]) {
      throw new Error(`插件清单缺少 ${key}: ${dir}`)
    }
  }
}

/** 只复制运行期需要的资源；源码、测试与依赖不进入市场包。 */
async function copyAssets(from: string, to: string): Promise<void> {
  for (const item of await readdir(from, { withFileTypes: true })) {
    if (item.isDirectory()) {
      if (SKIP_DIRS.has(item.name)) continue
      await cp(join(from, item.name), join(to, item.name), { recursive: true })
      continue
    }
    if (SKIP_FILES.has(item.name)) continue
    if (SKIP_SUFFIX.some((suffix) => item.name.endsWith(suffix))) continue
    await cp(join(from, item.name), join(to, item.name))
  }
}

async function upsertCatalog(
  catalogPath: string,
  manifest: PluginManifest,
  dir: string,
): Promise<void> {
  let plugins: CatalogEntry[] = []
  try {
    const parsed = JSON.parse(await readFile(catalogPath, 'utf8')) as { plugins?: unknown }
    if (Array.isArray(parsed.plugins)) plugins = parsed.plugins as CatalogEntry[]
  } catch {
    // 首次打包时清单还不存在。
  }

  const entry: CatalogEntry = {
    id: manifest.id,
    name: manifest.name,
    version: manifest.version,
    kind: manifest.kind,
    source: { dir },
    ...(manifest.description ? { description: manifest.description } : {}),
    ...(manifest.author ? { author: manifest.author } : {}),
    ...(manifest.homepage ? { homepage: manifest.homepage } : {}),
    ...(manifest.permissions ? { permissions: [...manifest.permissions] } : {}),
  }
  const index = plugins.findIndex((item) => item.id === entry.id)
  if (index >= 0) plugins[index] = entry
  else plugins.push(entry)
  plugins.sort((left, right) => left.id.localeCompare(right.id))

  await mkdir(dirname(catalogPath), { recursive: true })
  await writeFile(
    catalogPath,
    `${JSON.stringify({ version: 1, plugins }, null, 2)}\n`,
    'utf8',
  )
}

/** 最小 ustar 写法：只写普通文件，目录由解包方按需创建。 */
async function writeTarGz(dir: string, archivePath: string): Promise<string> {
  const files: Array<{ path: string; data: Buffer }> = []
  await collect(dir, dir, files)
  files.sort((left, right) => left.path.localeCompare(right.path))

  const blocks: Buffer[] = []
  for (const file of files) {
    blocks.push(tarHeader(file.path, file.data.byteLength))
    blocks.push(file.data)
    const padding = (512 - (file.data.byteLength % 512)) % 512
    if (padding > 0) blocks.push(Buffer.alloc(padding))
  }
  blocks.push(Buffer.alloc(1024))
  const tar = Buffer.concat(blocks)
  const gz = gzipSync(tar)
  await mkdir(dirname(archivePath), { recursive: true })
  await writeFile(archivePath, gz)
  return createHash('sha256').update(gz).digest('hex')
}

async function collect(
  root: string,
  current: string,
  output: Array<{ path: string; data: Buffer }>,
): Promise<void> {
  for (const item of await readdir(current, { withFileTypes: true })) {
    const full = join(current, item.name)
    if (item.isDirectory()) {
      await collect(root, full, output)
      continue
    }
    if (!item.isFile()) continue
    output.push({
      path: relative(root, full).split(sep).join('/'),
      data: await readFile(full),
    })
  }
}

function tarHeader(name: string, size: number): Buffer {
  const header = Buffer.alloc(512)
  header.write(name, 0, 100, 'utf8')
  header.write('0000644\0', 100, 'ascii')
  header.write('0000000\0', 108, 'ascii')
  header.write('0000000\0', 116, 'ascii')
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii')
  header.write(`${Math.floor(Date.now() / 1000).toString(8).padStart(11, '0')}\0`, 136, 'ascii')
  header.write('        ', 148, 'ascii')
  header.write('0', 156, 'ascii')
  header.write('ustar\0', 257, 'ascii')
  header.write('00', 263, 'ascii')
  let sum = 0
  for (const byte of header) sum += byte
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  return header
}

const invoked = process.argv[1]
if (invoked && isAbsolute(invoked)) {
  const scriptPath = fileURLToPath(import.meta.url)
  if (resolve(invoked) === scriptPath) {
    const target = process.argv[2]
    if (!target) {
      console.error('用法: npm run pack:plugin -- plugins/<plugin-id>')
      process.exit(1)
    }
    try {
      const result = await packPlugin({ pluginDir: resolve(target) })
      console.log(`已打包 ${result.id}@${result.version}`)
      console.log(`  目录: ${result.dir}`)
      console.log(`  压缩包: ${result.archive}`)
      console.log(`  sha256: ${result.sha256}`)
      console.log(`  清单: ${result.catalogPath}`)
    } catch (error) {
      console.error(`打包失败: ${error instanceof Error ? error.message : String(error)}`)
      process.exit(1)
    }
  }
}

export type { CatalogEntry, PluginManifest }
