/**
 * 极简 frontmatter 解析：只认 `key: value` 形式的顶层字段。
 * 技能文件的价值在正文，声明部分刻意保持最小——不引入 YAML 依赖，
 * 也就不支持嵌套结构；需要嵌套时应当换用完整的解析器，而不是在这里加语法。
 */
export interface ParsedSkillFile {
  data: Record<string, string>
  body: string
}

export function parseSkillFile(text: string): ParsedSkillFile {
  const normalized = text.replace(/^\uFEFF/, '')
  const lines = normalized.split('\n')
  if ((lines[0] ?? '').trim() !== '---') return { data: {}, body: normalized.trim() }

  const data: Record<string, string> = {}
  let index = 1
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim() === '---') {
      index += 1
      break
    }
    const trimmed = line.trim()
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const separator = line.indexOf(':')
    if (separator === -1) continue
    const key = line.slice(0, separator).trim()
    if (!key) continue
    const rawValue = line.slice(separator + 1).trim()
    if (BLOCK_SCALAR.test(rawValue)) {
      const block = readBlockScalar(lines, index + 1, rawValue.startsWith('>'))
      data[key] = block.value
      index = block.next - 1
      continue
    }
    data[key] = unquote(rawValue)
  }

  return { data, body: lines.slice(index).join('\n').trim() }
}

/** 技能市场里常见的 YAML 块状写法：`description: |` + 缩进多行。 */
const BLOCK_SCALAR = /^[|>][+-]?$/u

function readBlockScalar(
  lines: string[],
  start: number,
  folded: boolean,
): { value: string; next: number } {
  const collected: string[] = []
  let index = start
  for (; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim() === '---') break
    if (line.trim() !== '' && !/^\s/u.test(line)) break
    collected.push(line)
  }

  const indents = collected
    .filter((line) => line.trim() !== '')
    .map((line) => line.match(/^\s*/u)?.[0].length ?? 0)
  const indent = indents.length > 0 ? Math.min(...indents) : 0
  const stripped = collected.map((line) => (line.trim() === '' ? '' : line.slice(indent)))
  while (stripped.length > 0 && stripped[stripped.length - 1] === '') stripped.pop()

  const value = folded
    ? stripped.join(' ').replace(/\s+/gu, ' ').trim()
    : stripped.join('\n').trim()
  return { value, next: index }
}

function unquote(value: string): string {
  if (value.length < 2) return value
  const quote = value[0]
  if ((quote === '"' || quote === "'") && value.endsWith(quote)) return value.slice(1, -1)
  return value
}
