import { tokenize } from './formats.ts'
import type { IndexEntry, VectorIndex } from './store.ts'
import type { DocumentRecord, KnowledgeHit, ParsedDocument } from './types.ts'

interface ScoredEntry {
  entry: IndexEntry
  score: number
}

/** BM25 与向量余弦各自排序，再用倒数排名融合；不使用业务关键词或来源权重。 */
export function hybridRank(
  query: string,
  documents: readonly DocumentRecord[],
  parsed: ReadonlyMap<string, ParsedDocument>,
  index: VectorIndex,
  queryVector: readonly number[],
  limit = 6,
  documentId?: string,
): KnowledgeHit[] {
  const records = new Map(documents.map(document => [document.id, document]))
  const entries = index.entries.filter(entry => records.has(entry.documentId) && (!documentId || entry.documentId === documentId))
  const blocks = new Map<string, { document: DocumentRecord; parsed: ParsedDocument; text: string; location: KnowledgeHit['location'] }>()
  for (const entry of entries) {
    const document = records.get(entry.documentId)
    const value = parsed.get(entry.documentId)
    const block = value?.blocks.find(item => item.id === entry.blockId)
    if (document && value && block) blocks.set(`${entry.documentId}:${entry.blockId}`, { document, parsed: value, text: block.text, location: block.location })
  }

  const queryTokens = tokenize(query)
  const documentFrequency = new Map<string, number>()
  const lengths = new Map<string, number>()
  const tokensByEntry = new Map<string, string[]>()
  let totalLength = 0
  for (const [key, block] of blocks) {
    // 章节/页码/工作表等溯源字段同样参与全文匹配，让按标题查找也能命中。
    const tokens = tokenize(`${Object.values(block.location).filter(value => value !== undefined).join(' ')} ${block.text}`)
    tokensByEntry.set(key, tokens)
    lengths.set(key, tokens.length)
    totalLength += tokens.length
    for (const token of new Set(tokens)) documentFrequency.set(token, (documentFrequency.get(token) ?? 0) + 1)
  }
  const averageLength = Math.max(1, totalLength / Math.max(1, blocks.size))
  const lexical: ScoredEntry[] = []
  const semantic: ScoredEntry[] = []
  for (const entry of entries) {
    const key = `${entry.documentId}:${entry.blockId}`
    const tokens = tokensByEntry.get(key) ?? []
    const counts = new Map<string, number>()
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
    let lexicalScore = 0
    for (const token of queryTokens) {
      const frequency = counts.get(token) ?? 0
      const df = documentFrequency.get(token) ?? 0
      if (frequency === 0) continue
      const inverse = Math.log(1 + (blocks.size - df + 0.5) / (df + 0.5))
      lexicalScore += inverse * (frequency * 2.2) / (frequency + 1.2 * (0.25 + 0.75 * (lengths.get(key) ?? 0) / averageLength))
    }
    if (lexicalScore > 0) lexical.push({ entry, score: lexicalScore })
    if (entry.vector.length === queryVector.length) {
      const score = entry.vector.reduce((sum, value, position) => sum + value * (queryVector[position] ?? 0), 0)
      semantic.push({ entry, score })
    }
  }
  lexical.sort((left, right) => right.score - left.score)
  semantic.sort((left, right) => right.score - left.score)
  const scores = new Map<string, number>()
  const addRrf = (items: ScoredEntry[]): void => {
    items.slice(0, Math.max(limit * 4, 30)).forEach((item, rank) => {
      const key = `${item.entry.documentId}:${item.entry.blockId}`
      scores.set(key, (scores.get(key) ?? 0) + 1 / (60 + rank + 1))
    })
  }
  addRrf(lexical)
  addRrf(semantic)
  return [...scores.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, limit)
    .flatMap(([key, score]) => {
      const block = blocks.get(key)
      const entry = entries.find(item => `${item.documentId}:${item.blockId}` === key)
      return block && entry ? [{
        documentId: block.document.id,
        documentTitle: block.document.title,
        blockId: entry.blockId,
        text: block.text,
        location: block.location,
        score,
      }] : []
    })
}
