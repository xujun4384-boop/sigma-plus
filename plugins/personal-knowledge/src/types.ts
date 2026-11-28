/** 解析插件与主插件之间稳定、可版本化的文档契约。 */
export const PARSED_SCHEMA_VERSION = 1
export const CHUNKER_VERSION = 1

export type KnowledgeFormat = 'markdown' | 'text' | 'docx' | 'xlsx' | 'pdf' | 'pptx'

export interface SourceLocation {
  heading?: string
  page?: number
  slide?: number
  sheet?: string
  range?: string
}

export interface KnowledgeBlock {
  id: string
  text: string
  location: SourceLocation
}

export interface DocumentAsset {
  id: string
  kind: 'image' | 'presentation' | 'preview'
  path?: string
  location: SourceLocation
  data?: unknown
}

export interface ParsedDocument {
  schemaVersion: number
  parserVersion: number
  format: KnowledgeFormat
  blocks: KnowledgeBlock[]
  assets: DocumentAsset[]
  warnings: string[]
}

export interface DocumentRecord {
  id: string
  title: string
  origin: string
  storedSource: string
  parsedPath: string
  format: KnowledgeFormat
  hash: string
  importedAt: string
  updatedAt: string
  chunkCount: number
  warnings: string[]
  status: 'ready' | 'error'
  error?: string
}

export interface KnowledgeHit {
  documentId: string
  documentTitle: string
  blockId: string
  text: string
  location: SourceLocation
  score: number
}
