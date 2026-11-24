import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export type InstalledComponentType = 'plugin' | 'skill' | 'mcp'

/** 已落地的组件：文件型记录路径，MCP 只记录 server id。 */
export interface InstalledComponent {
  type: InstalledComponentType
  id: string
  path?: string
}

export interface InstalledBundle {
  id: string
  name: string
  version: string
  installedAt: string
  components: InstalledComponent[]
}

interface RegistryFile {
  version: 1
  bundles: InstalledBundle[]
}

/**
 * 能力包安装记录（<home>/market-installed.json）。
 * 一个包一行；卸载时按组件路径精确清理。
 */
export class InstalledStore {
  readonly #file: string
  readonly #bundles = new Map<string, InstalledBundle>()

  constructor(file: string) {
    this.#file = file
  }

  async load(): Promise<void> {
    this.#bundles.clear()
    try {
      const parsed = JSON.parse(await readFile(this.#file, 'utf8')) as Partial<RegistryFile>
      for (const bundle of parsed.bundles ?? []) {
        if (!isBundle(bundle)) continue
        this.#bundles.set(bundle.id, bundle)
      }
    } catch {
      // 还没装过任何包是常态。
    }
  }

  get(id: string): InstalledBundle | undefined {
    return this.#bundles.get(id)
  }

  list(): InstalledBundle[] {
    return [...this.#bundles.values()].sort((left, right) => left.id.localeCompare(right.id))
  }

  async save(bundle: InstalledBundle): Promise<void> {
    this.#bundles.set(bundle.id, bundle)
    await this.#write()
  }

  async remove(id: string): Promise<InstalledBundle | undefined> {
    const bundle = this.#bundles.get(id)
    if (!bundle) return undefined
    this.#bundles.delete(id)
    await this.#write()
    return bundle
  }

  async #write(): Promise<void> {
    await mkdir(dirname(this.#file), { recursive: true })
    const payload: RegistryFile = { version: 1, bundles: this.list() }
    await writeFile(this.#file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
  }
}

function isBundle(value: unknown): value is InstalledBundle {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.id !== 'string' || !record.id) return false
  if (typeof record.name !== 'string' || typeof record.version !== 'string') return false
  if (!Array.isArray(record.components)) return false
  return record.components.every((item) => {
    if (typeof item !== 'object' || item === null) return false
    const component = item as Record<string, unknown>
    if (component.type !== 'plugin' && component.type !== 'skill' && component.type !== 'mcp') return false
    if (typeof component.id !== 'string') return false
    if (component.type === 'mcp') return true
    return typeof component.path === 'string'
  })
}
