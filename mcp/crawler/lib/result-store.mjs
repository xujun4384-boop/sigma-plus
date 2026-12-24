/** 大结果落盘与面向 LLM 的小摘要：完整数据永远走文件，不走工具消息。 */
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const PREVIEW_LIMIT = 3
const PREVIEW_TEXT_LENGTH = 120
const RESPONSE_CHAR_LIMIT = 10000

export async function saveResult(result, { pipelinePath, outputDir }) {
  await mkdir(outputDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const base = path.basename(pipelinePath, path.extname(pipelinePath))
  const target = path.join(outputDir, `${base}-${stamp}.json`)
  const payload = JSON.stringify(result, null, 2)
  await writeFile(target, payload, 'utf8')
  await writeFile(path.join(outputDir, `${base}-latest.json`), payload, 'utf8')
  return target
}

function previewItem(item) {
  return Object.fromEntries(Object.entries(item).map(([key, value]) => [
    key,
    typeof value === 'string' && value.length > PREVIEW_TEXT_LENGTH
      ? `${value.slice(0, PREVIEW_TEXT_LENGTH)}…`
      : value,
  ]))
}

/** 默认响应不包含 items；只给定位文件所需的元数据与短预览。 */
export function summarizeResult(result, { resultPath, pipelinePath, previewLimit = PREVIEW_LIMIT }) {
  const limit = Math.max(0, Math.min(Number(previewLimit) || 0, 10))
  return {
    ok: result.ok,
    pipeline: result.pipeline,
    started_at: result.started_at,
    duration_ms: result.duration_ms,
    result_path: resultPath,
    pipeline_path: pipelinePath,
    steps: (result.steps || []).map(({ index, action, success, error }) => ({
      index, action, success, ...(error ? { error } : {}),
    })),
    extracts: Object.fromEntries(Object.entries(result.extracts || {}).map(([name, extract]) => [name, {
      count: extract.count,
      fields: extract.items?.[0] ? Object.keys(extract.items[0]) : [],
      preview: (extract.items || []).slice(0, limit).map(previewItem),
      truncated: (extract.items?.length || 0) > limit,
    }])),
    ...(result.cleanup ? { cleanup: result.cleanup } : {}),
    ...(result.error ? { error: result.error } : {}),
    read_hint: '完整数据已落盘；需要更多条目时用 crawler_read_result 按 extract/offset/limit/fields 分页读取。',
  }
}

export function readResultSlice(result, { extract, offset = 0, limit = 20, fields }) {
  const name = extract || Object.keys(result.extracts || {})[0]
  const source = result.extracts?.[name]
  if (!source) throw new Error(`找不到提取结果: ${name}`)
  const start = Math.max(0, Number(offset) || 0)
  const size = Math.max(1, Math.min(Number(limit) || 20, 50))
  const selected = Array.isArray(fields) && fields.length ? new Set(fields) : null
  const items = (source.items || []).slice(start, start + size).map((item) => (
    selected ? Object.fromEntries(Object.entries(item).filter(([key]) => selected.has(key))) : item
  ))
  return {
    ok: result.ok,
    pipeline: result.pipeline,
    extract: name,
    total: source.count,
    offset: start,
    count: items.length,
    next_offset: start + items.length < source.count ? start + items.length : null,
    items,
  }
}

export function compactText(value) {
  let text = JSON.stringify(value, null, 2)
  if (text.length > RESPONSE_CHAR_LIMIT) {
    text = `${text.slice(0, RESPONSE_CHAR_LIMIT)}\n…（响应已达字符上限，请减少 limit/fields）`
  }
  return text
}
