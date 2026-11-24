import { readFileSync } from 'node:fs'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Logger } from './logger.ts'

/**
 * 凭据仓库。优先级：托管存储 > 进程环境变量 > 本地 .env 文件。
 * 关键约束：解析结果只按需返回给调用方，绝不写回 process.env，
 * 避免一个插件读到的密钥被另一个插件通过环境间接拿到。
 */

export interface CredentialRef {
  key?: string
  env?: string
}

interface CredentialFile {
  version: number
  values: Record<string, string>
}

export interface CredentialStoreOptions {
  file: string
  env?: NodeJS.ProcessEnv
  dotenvFile?: string
  logger?: Logger
}

export class CredentialStore {
  readonly #file: string
  readonly #env: NodeJS.ProcessEnv
  readonly #dotenvFile: string | undefined
  readonly #logger: Logger | undefined
  #values: Record<string, string> = {}
  #dotenv: Record<string, string> | undefined
  #writeQueue: Promise<void> = Promise.resolve()

  constructor(options: CredentialStoreOptions) {
    this.#file = options.file
    this.#env = options.env ?? process.env
    this.#dotenvFile = options.dotenvFile ?? join(dirname(options.file), '.env')
    this.#logger = options.logger
  }

  async load(): Promise<void> {
    try {
      const text = await readFile(this.#file, 'utf8')
      const parsed = JSON.parse(text) as Partial<CredentialFile>
      if (parsed && typeof parsed.values === 'object' && parsed.values !== null) {
        this.#values = { ...parsed.values }
      }
    } catch (error) {
      if (!isMissingFile(error)) {
        this.#logger?.warn(`读取凭据文件失败，将使用空仓库: ${this.#file}`, error)
      }
    }
  }

  /** 解析引用；返回 undefined 表示三处来源都没有。 */
  get(ref: string | CredentialRef): string | undefined {
    const resolved = typeof ref === 'string' ? { key: ref } : ref
    if (resolved.key) {
      const managed = this.#values[resolved.key]
      if (managed !== undefined && managed !== '') return managed
    }
    if (resolved.env) {
      const fromEnv = this.#env[resolved.env]
      if (fromEnv !== undefined && fromEnv !== '') return fromEnv
      const fromDotEnv = this.#readDotenv()[resolved.env]
      if (fromDotEnv !== undefined && fromDotEnv !== '') return fromDotEnv
    }
    return undefined
  }

  require(ref: string | CredentialRef, purpose: string): string {
    const value = this.get(ref)
    if (value === undefined) {
      const resolved = typeof ref === 'string' ? `key=${ref}` : `key=${ref.key ?? '-'} env=${ref.env ?? '-'}`
      throw new Error(`缺少凭据（${purpose}）：${resolved}`)
    }
    return value
  }

  keys(): string[] {
    return Object.keys(this.#values)
  }

  async set(key: string, value: string): Promise<void> {
    this.#values[key] = value
    await this.#persist()
  }

  async delete(key: string): Promise<void> {
    delete this.#values[key]
    await this.#persist()
  }

  #persist(): Promise<void> {
    const run = async (): Promise<void> => {
      await mkdir(dirname(this.#file), { recursive: true })
      const payload: CredentialFile = { version: 1, values: this.#values }
      await writeFile(this.#file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
      try {
        await chmod(this.#file, 0o600)
      } catch {
        // Windows 上 chmod 语义有限，失败不影响功能。
      }
    }
    const next = this.#writeQueue.then(run, run)
    this.#writeQueue = next.catch(() => undefined)
    return next
  }

  #readDotenv(): Record<string, string> {
    if (this.#dotenv !== undefined) return this.#dotenv
    this.#dotenv = {}
    if (!this.#dotenvFile) return this.#dotenv
    try {
      // 凭据读取要求同步返回；.env 很小，同步读可接受。
      this.#dotenv = parseDotenv(readFileSync(this.#dotenvFile, 'utf8'))
    } catch {
      // 没有 .env 是常态。
    }
    return this.#dotenv
  }
}

function parseDotenv(text: string): Record<string, string> {
  const output: Record<string, string> = {}
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const withoutExport = line.startsWith('export ') ? line.slice(7).trim() : line
    const separator = withoutExport.indexOf('=')
    if (separator <= 0) continue
    const key = withoutExport.slice(0, separator).trim()
    let value = withoutExport.slice(separator + 1).trim()
    if (
      (value.startsWith('"') && value.endsWith('"'))
      || (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    output[key] = value
  }
  return output
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT'
}
