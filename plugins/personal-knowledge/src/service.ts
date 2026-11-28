import { createHash } from 'node:crypto'
import { copyFile, readFile, realpath, rm, stat } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import type { PluginRpcRegistry } from '@sigma-plus/core'
import { EmbeddingClient } from './embeddings.ts'
import { formatOf } from './formats.ts'
import { hybridRank } from './retrieval.ts'
import { KnowledgeStore, sourceId, type IndexEntry, type VectorIndex } from './store.ts'
import { parseTextDocument } from './text.ts'
import { CHUNKER_VERSION, PARSED_SCHEMA_VERSION, type DocumentRecord, type KnowledgeHit, type ParsedDocument } from './types.ts'

export interface KnowledgeOptions {
  store: KnowledgeStore
  embeddings: EmbeddingClient
  rpc?: PluginRpcRegistry
  parseCaller?: import('@sigma-plus/core').Context
  maxChars?: number
  overlapChars?: number
  maxFileBytes?: number
}

export class KnowledgeService {
  #writes: Promise<void> = Promise.resolve()
  readonly #options: KnowledgeOptions

  constructor(options: KnowledgeOptions) {
    this.#options = options
  }

  async import(paths: readonly string[], signal?: AbortSignal): Promise<DocumentRecord[]> {
    return this.#serial(async () => {
      await this.#options.store.init()
      const imported: DocumentRecord[] = []
      for (const path of paths) imported.push(await this.#importOne(path, signal))
      return imported
    })
  }

  async status(): Promise<Record<string, unknown>> {
    const documents = await this.#options.store.documents()
    const index = await this.#options.store.readIndex()
    return {
      root: this.#options.store.root,
      documents,
      documentCount: documents.length,
      chunkCount: documents.reduce((sum, item) => sum + item.chunkCount, 0),
      index: index ? { chunkerVersion: index.chunkerVersion, fingerprint: index.fingerprint, dimension: index.dimension, vectors: index.entries.length } : undefined,
      embedding: this.#options.embeddings.describe(),
      ...await this.#parserStatus(),
    }
  }

  async search(query: string, limit: number, documentId?: string, signal?: AbortSignal): Promise<{ hits: KnowledgeHit[]; warning?: string }> {
    const text = query.trim()
    if (!text) throw new Error('检索内容不能为空')
    const documents = (await this.#options.store.documents()).filter(item => item.status === 'ready')
    const index = await this.#options.store.readIndex()
    if (!index || index.chunkerVersion !== CHUNKER_VERSION) throw new Error('知识库尚无可用向量索引，请先配置 Embedding 并导入或重建资料')
    const embedded = await this.#options.embeddings.embed([text], signal)
    const vector = embedded.vectors[0]
    if (!vector || embedded.fingerprint !== index.fingerprint) {
      throw new Error('当前 Embedding 配置或维度与已有索引不同；请先执行 knowledge_rebuild，未混用新旧向量')
    }
    const parsed = new Map<string, ParsedDocument>()
    for (const document of documents) parsed.set(document.id, await this.#options.store.parsedDocument(document))
    return { hits: hybridRank(text, documents, parsed, index, vector, limit, documentId) }
  }

  async read(
    documentId: string,
    blockId?: string,
    slides?: readonly number[],
    includeImages = false,
  ): Promise<{ document: DocumentRecord; parsed: ParsedDocument; text: string; images: Array<{ data: string; mediaType: string; name: string }> }> {
    const document = await this.#options.store.document(documentId)
    const parsed = await this.#options.store.parsedDocument(document)
    const selectedSlides = new Set(slides)
    const blocks = parsed.blocks.filter(block => (
      (!blockId || block.id === blockId)
      && (selectedSlides.size === 0 || (block.location.slide !== undefined && selectedSlides.has(block.location.slide)))
    ))
    const assets = parsed.assets.filter(asset => selectedSlides.size === 0 || (asset.location.slide !== undefined && selectedSlides.has(asset.location.slide)))
    const images: Array<{ data: string; mediaType: string; name: string }> = []
    if (includeImages) {
      if (document.format !== 'pptx') throw new Error('页面预览只对 PPTX 资料开放')
      if (selectedSlides.size === 0) throw new Error('读取 PPT 预览时必须明确指定 slides，避免一次加载整份演示文稿')
      const previews = assets.filter(asset => asset.kind === 'preview' && asset.path).slice(0, 12)
      for (const preview of previews) {
        const path = preview.path as string
        if (!path.startsWith(join(this.#options.store.renders, document.id))) throw new Error('预览资源不在知识库目录内')
        images.push({ data: await readFile(path, { encoding: 'base64' }), mediaType: 'image/png', name: basename(path) })
      }
    }
    const location = (block: ParsedDocument['blocks'][number]): string => Object.entries(block.location).map(([key, value]) => `${key}=${value}`).join(', ')
    return {
      document,
      parsed: blockId || selectedSlides.size > 0 ? { ...parsed, blocks, assets } : parsed,
      text: blocks.map(block => `[${document.title} · ${block.id}${location(block) ? ` · ${location(block)}` : ''}]\n${block.text}`).join('\n\n'),
      images,
    }
  }

  async remove(documentId: string): Promise<void> {
    await this.#serial(async () => {
      const document = await this.#options.store.document(documentId)
      const documents = (await this.#options.store.documents()).filter(item => item.id !== documentId)
      const oldIndex = await this.#options.store.readIndex()
      await this.#options.store.saveManifest(documents)
      if (oldIndex) await this.#options.store.saveIndex({ ...oldIndex, entries: oldIndex.entries.filter(item => item.documentId !== documentId) })
      await this.#options.store.removeDerived(document)
    })
  }

  async rebuild(signal?: AbortSignal): Promise<{ documents: number; vectors: number }> {
    return this.#serial(async () => {
      const documents = (await this.#options.store.documents()).filter(item => item.status === 'ready')
      const allEntries: IndexEntry[] = []
      let activeIndex: VectorIndex | undefined
      for (const document of documents) {
        const parsed = await this.#options.store.parsedDocument(document)
        const embedded = await this.#options.embeddings.embed(parsed.blocks.map(block => block.text), signal)
        if (activeIndex && activeIndex.fingerprint !== embedded.fingerprint) throw new Error('不同文档的 Embedding 指纹不一致')
        activeIndex = { version: 1, chunkerVersion: CHUNKER_VERSION, fingerprint: embedded.fingerprint, dimension: embedded.dimension, entries: [] }
        allEntries.push(...parsed.blocks.map((block, position) => ({ documentId: document.id, blockId: block.id, vector: embedded.vectors[position] ?? [] })))
      }
      if (!activeIndex) throw new Error('没有可重建的知识库文档')
      await this.#options.store.saveIndex({ ...activeIndex, entries: allEntries })
      return { documents: documents.length, vectors: allEntries.length }
    })
  }

  async #importOne(path: string, signal?: AbortSignal): Promise<DocumentRecord> {
    if (!isAbsolute(path)) throw new Error('导入路径必须是绝对路径')
    const origin = await realpath(path)
    const format = formatOf(origin)
    if ((await stat(origin)).size > (this.#options.maxFileBytes ?? 104857600)) throw new Error('文件超过知识库配置的大小上限')
    const hash = createHash('sha256').update(await readFile(origin)).digest('hex')
    const id = sourceId(origin)
    const records = await this.#options.store.documents()
    const previous = records.find(item => item.id === id)
    if (previous?.hash === hash && previous.status === 'ready') return previous
    if (!this.#options.embeddings.configured) throw new Error('请先配置 Embedding 服务，再导入资料；不会只导入一半而无法检索')
    const document: DocumentRecord = {
      id, title: basename(origin), origin,
      storedSource: join(this.#options.store.sources, `${id}${extname(origin).toLowerCase()}`),
      parsedPath: join(this.#options.store.parsed, `${id}.json`),
      format, hash,
      importedAt: previous?.importedAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(), chunkCount: 0, warnings: [], status: 'ready',
    }
    const temporaryRender = join(this.#options.store.root, 'staging', `${id}-${Date.now()}`)
    try {
      const parsed = await this.#parse(origin, format, temporaryRender)
      if (parsed.schemaVersion !== PARSED_SCHEMA_VERSION) throw new Error(`解析结果版本不兼容: ${parsed.schemaVersion}`)
      if (parsed.blocks.length === 0) throw new Error('文档没有可索引的文本；扫描 PDF 需要后续 OCR 支持')
      const embedded = await this.#options.embeddings.embed(parsed.blocks.map(block => block.text), signal)
      if (embedded.vectors.length !== parsed.blocks.length) throw new Error('向量数量与知识片段不一致')
      const index = await this.#options.store.readIndex()
      if (index && (index.fingerprint !== embedded.fingerprint || index.chunkerVersion !== CHUNKER_VERSION)) {
        throw new Error('Embedding 配置或索引版本已变化，请先重建已有资料后再导入')
      }
      document.chunkCount = parsed.blocks.length
      document.warnings = parsed.warnings
      const nextEntries: IndexEntry[] = parsed.blocks.map((block, position) => ({ documentId: id, blockId: block.id, vector: embedded.vectors[position] ?? [] }))
      const { mkdir } = await import('node:fs/promises')
      for (const asset of parsed.assets.filter(item => item.kind === 'preview' && item.path)) {
        const source = asset.path as string
        if (!source.startsWith(temporaryRender)) throw new Error('解析插件返回了知识库之外的预览路径')
        const target = join(this.#options.store.renders, id, basename(source))
        await mkdir(join(this.#options.store.renders, id), { recursive: true })
        await copyFile(source, target)
        asset.path = target
      }
      await copyFile(origin, document.storedSource)
      await this.#options.store.commit([...records.filter(item => item.id !== id), document], [{ document, value: parsed }], {
        version: 1, chunkerVersion: CHUNKER_VERSION,
        fingerprint: embedded.fingerprint, dimension: embedded.dimension,
        entries: [...(index?.entries ?? []).filter(item => item.documentId !== id), ...nextEntries],
      })
      return document
    } finally {
      await rm(temporaryRender, { recursive: true, force: true })
    }
  }

  async #parse(path: string, format: DocumentRecord['format'], renderDir: string): Promise<ParsedDocument> {
    if (format === 'markdown' || format === 'text') return parseTextDocument(await readFile(path, 'utf8'), format, this.#options)
    if (!this.#options.rpc || !this.#options.parseCaller) throw new Error('Office 解析插件尚未接入')
    const value = await this.#options.rpc.invoke('knowledge-office-parser', 'parse', {
      path, ...(format === 'pptx' ? { renderDir } : {}),
    }, this.#options.parseCaller)
    if (typeof value !== 'object' || value === null) throw new Error('Office 解析插件返回无效结果')
    const result = value as ParsedDocument
    if (result.format !== format || !Array.isArray(result.blocks) || !Array.isArray(result.assets)) throw new Error('Office 解析结果与文件格式不匹配')
    return result
  }

  /** 解析器能力是运行时可选项：缺失时如实报告原因，不阻断 Markdown/TXT 使用。 */
  async #parserStatus(): Promise<{ parserAvailable: boolean; parser?: unknown; parserError?: string }> {
    if (!this.#options.rpc || !this.#options.parseCaller) return { parserAvailable: false, parserError: '未加载 Office 解析插件' }
    try {
      const parser = await this.#options.rpc.invoke('knowledge-office-parser', 'capabilities', {}, this.#options.parseCaller)
      return { parserAvailable: true, parser }
    } catch (error) {
      return { parserAvailable: false, parserError: error instanceof Error ? error.message : String(error) }
    }
  }

  async #serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#writes.then(operation, operation)
    this.#writes = result.then(() => undefined, () => undefined)
    return result
  }
}
