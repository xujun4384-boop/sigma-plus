import type { KnowledgeFormat } from './types.ts'

const FORMATS: Record<string, KnowledgeFormat> = {
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.txt': 'text',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.pdf': 'pdf',
  '.pptx': 'pptx',
}

export function formatOf(path: string): KnowledgeFormat {
  const match = /\.[^.\\/]+$/u.exec(path)?.[0].toLowerCase() ?? ''
  const format = FORMATS[match]
  if (!format) {
    throw new Error(`不支持的格式 ${match || '(无扩展名)'}；支持 md、txt、docx、xlsx、pdf、pptx`)
  }
  return format
}

/** Unicode 字母与数字序列用于全文检索；连续 CJK 文本保留为词元。 */
export function tokenize(text: string): string[] {
  return text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
}

export function clipText(text: string, limit: number): string {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n…（已截断）`
}
