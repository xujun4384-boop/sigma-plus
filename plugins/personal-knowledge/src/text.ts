import { CHUNKER_VERSION, PARSED_SCHEMA_VERSION, type KnowledgeBlock, type KnowledgeFormat, type ParsedDocument, type SourceLocation } from './types.ts'

export interface TextChunkOptions {
  maxChars?: number
  overlapChars?: number
}

/** 按标题与段落保留语义边界，超长段落再按长度切分并保留有限重叠。 */
export function parseTextDocument(
  text: string,
  format: Extract<KnowledgeFormat, 'markdown' | 'text'>,
  options: TextChunkOptions = {},
): ParsedDocument {
  const maxChars = Math.max(200, options.maxChars ?? 1600)
  const overlapChars = Math.min(Math.floor(maxChars / 3), Math.max(0, options.overlapChars ?? 120))
  const lines = text.replace(/\r\n?/gu, '\n').split('\n')
  const blocks: KnowledgeBlock[] = []
  let heading = ''
  let paragraph: string[] = []
  let paragraphHeading = ''

  const flush = (): void => {
    const value = paragraph.join('\n').trim()
    paragraph = []
    if (!value) return
    for (const part of splitLongText(value, maxChars, overlapChars)) {
      const location: SourceLocation = paragraphHeading ? { heading: paragraphHeading } : {}
      blocks.push({ id: `block-${blocks.length + 1}`, text: part, location })
    }
  }

  for (const line of lines) {
    const title = format === 'markdown' ? /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/u.exec(line)?.[1]?.trim() : undefined
    if (title) {
      flush()
      heading = title
      paragraphHeading = heading
      continue
    }
    if (!line.trim()) {
      flush()
      paragraphHeading = heading
    } else {
      if (paragraph.length === 0) paragraphHeading = heading
      paragraph.push(line)
    }
  }
  flush()
  return {
    schemaVersion: PARSED_SCHEMA_VERSION,
    parserVersion: CHUNKER_VERSION,
    format,
    blocks,
    assets: [],
    warnings: [],
  }
}

function splitLongText(text: string, maxChars: number, overlapChars: number): string[] {
  if (text.length <= maxChars) return [text]
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    let end = Math.min(text.length, start + maxChars)
    if (end < text.length) {
      const boundary = Math.max(text.lastIndexOf('\n', end), text.lastIndexOf('。', end), text.lastIndexOf(' ', end))
      if (boundary > start + Math.floor(maxChars / 2)) end = boundary + 1
    }
    parts.push(text.slice(start, end).trim())
    if (end >= text.length) break
    start = Math.max(start + 1, end - overlapChars)
  }
  return parts.filter(Boolean)
}
