import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { DocumentRecord, ParsedDocument } from './types.ts'

interface DocumentFile {
  version: 1
  documents: DocumentRecord[]
}

export interface IndexEntry {
  documentId: string
  blockId: string
  vector: number[]
}

export interface VectorIndex {
  version: 1
  chunkerVersion: number
  fingerprint: string
  dimension: number
  entries: IndexEntry[]
}

/** 知识库的唯一持久化入口：进程内串行提交，原子替换 JSON 文件。 */
export class KnowledgeStore {
  readonly root: string
  readonly sources: string
  readonly parsed: string
  readonly renders: string
  readonly indexPath: string
  readonly manifestPath: string
  #queue: Promise<void> = Promise.resolve()

  constructor(homeDir: string) {
    this.root = join(homeDir, 'personal-knowledge')
    this.sources = join(this.root, 'sources')
    this.parsed = join(this.root, 'parsed')
    this.renders = join(this.root, 'renders')
    this.manifestPath = join(this.root, 'documents.json')
    this.indexPath = join(this.root, 'indexes', 'v1', 'vectors.json')
  }

  async init(): Promise<void> {
    await Promise.all([
      mkdir(this.sources, { recursive: true }),
      mkdir(this.parsed, { recursive: true }),
      mkdir(this.renders, { recursive: true }),
      mkdir(dirname(this.indexPath), { recursive: true }),
    ])
  }

  async documents(): Promise<DocumentRecord[]> {
    try {
      const value = JSON.parse(await readFile(this.manifestPath, 'utf8')) as DocumentFile
      return value.version === 1 && Array.isArray(value.documents) ? value.documents : []
    } catch (error) {
      if (isMissing(error)) return []
      throw error
    }
  }

  async document(id: string): Promise<DocumentRecord> {
    const document = (await this.documents()).find(item => item.id === id)
    if (!document) throw new Error(`找不到知识库文档: ${id}`)
    return document
  }

  async parsedDocument(document: DocumentRecord): Promise<ParsedDocument> {
    return JSON.parse(await readFile(document.parsedPath, 'utf8')) as ParsedDocument
  }

  async readIndex(): Promise<VectorIndex | undefined> {
    try {
      const value = JSON.parse(await readFile(this.indexPath, 'utf8')) as VectorIndex
      return value.version === 1 && Array.isArray(value.entries) ? value : undefined
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
  }

  async commit(
    records: DocumentRecord[],
    parsed: Array<{ document: DocumentRecord; value: ParsedDocument }>,
    index: VectorIndex,
  ): Promise<void> {
    await this.#enqueue(async () => {
      for (const item of parsed) await writeJson(item.document.parsedPath, item.value)
      await writeJson(this.indexPath, index)
      await writeJson(this.manifestPath, { version: 1, documents: records } satisfies DocumentFile)
    })
  }

  async saveManifest(records: DocumentRecord[]): Promise<void> {
    await this.#enqueue(() => writeJson(this.manifestPath, { version: 1, documents: records } satisfies DocumentFile))
  }

  async saveIndex(index: VectorIndex): Promise<void> {
    await this.#enqueue(() => writeJson(this.indexPath, index))
  }

  async removeDerived(document: DocumentRecord): Promise<void> {
    await this.#enqueue(async () => {
      await rm(document.storedSource, { force: true })
      await rm(document.parsedPath, { force: true })
      await rm(join(this.renders, document.id), { recursive: true, force: true })
    })
  }
  async #enqueue(operation: () => Promise<void>): Promise<void> {
    const result = this.#queue.then(operation, operation)
    this.#queue = result.catch(() => undefined)
    return result
  }
}

export function sourceId(origin: string): string {
  return createHash('sha256').update(origin).digest('hex').slice(0, 24)
}

export function fingerprint(baseUrl: string, model: string, dimension: number): string {
  return createHash('sha256').update(JSON.stringify({ baseUrl, model, dimension })).digest('hex')
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === 'ENOENT'
}
