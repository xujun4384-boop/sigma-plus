#!/usr/bin/env node
/**
 * Sigma Plus 插件作者 MCP：帮助 LLM 在市场目录里创建 Skill / MCP 并登记。
 *
 * 权限边界：
 *   - 只允许写 <projectRoot>/market/skills/<id>/ 与 <projectRoot>/mcp/<id>/
 *   - 只允许改 <projectRoot>/market/catalog.json
 *   - 不提供任意 shell；校验只跑 node --check / python ast.parse
 *   - 不自动安装，用户仍需在 MCP/市场页面手动安装
 *
 * 环境变量：
 *   AUTHOR_PROJECT_ROOT  可选，默认当前工作目录
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SERVER_INFO = { name: 'sigma-plugin-author', version: '0.1.0' }
const DEFAULT_PROTOCOL = '2024-11-05'
const ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const TOOL_NAME_PATTERN = /^[a-z][a-z0-9_]*$/u
const MAX_FILE_BYTES = 2 * 1024 * 1024

const projectRoot = resolve(String(process.env.AUTHOR_PROJECT_ROOT || process.cwd()).trim() || process.cwd())
const skillsDir = join(projectRoot, 'market', 'skills')
const mcpDir = join(projectRoot, 'mcp')
const catalogPath = join(projectRoot, 'market', 'catalog.json')

const TOOLS = [
  {
    name: 'author_skill_create',
    description:
      '在市场目录创建一个 Skill（market/skills/<id>/SKILL.md）。适合写提示词/流程/工具使用说明。'
      + '创建后还要用 author_catalog_register 登记到市场，用户才能安装。',
    inputSchema: {
      type: 'object',
      required: ['id', 'description', 'whenToUse', 'body'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'kebab-case 技能 id，如 my-email-helper' },
        description: { type: 'string', description: '一句话描述，会写入 frontmatter' },
        whenToUse: { type: 'string', description: '什么时候使用这个技能，会写入 frontmatter' },
        body: { type: 'string', description: 'SKILL.md 正文（不含 frontmatter）' },
        overwrite: { type: 'boolean', default: false, description: '已存在时是否覆盖' },
      },
    },
  },
  {
    name: 'author_mcp_create',
    description:
      '创建一个可运行的 MCP stdio 脚手架（mcp/<id>/index.mjs），内置 initialize/tools/list/tools/call 和一个 ping 工具。'
      + '之后用 author_mcp_write_file 写入真实实现。',
    inputSchema: {
      type: 'object',
      required: ['id', 'description'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'kebab-case MCP id，如 my-image-tool' },
        name: { type: 'string', description: '展示名，默认与 id 相同' },
        description: { type: 'string', description: 'MCP 工具用途描述，会写进 ping 工具说明和目录' },
        tool_name: { type: 'string', description: '脚手架里的示例工具名，默认 <id>_ping' },
        overwrite: { type: 'boolean', default: false, description: '已存在时是否覆盖' },
      },
    },
  },
  {
    name: 'author_mcp_write_file',
    description:
      '在已创建的 MCP 包目录 mcp/<id>/ 内写文件（可写多文件实现）。只允许包内相对路径，不能越界。',
    inputSchema: {
      type: 'object',
      required: ['id', 'file', 'content'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'MCP id' },
        file: { type: 'string', description: '包内相对路径，如 index.mjs、lib/core.mjs、README.md' },
        content: { type: 'string', description: '完整文件内容；会覆盖同名文件' },
      },
    },
  },
  {
    name: 'author_catalog_register',
    description:
      '把已创建的 MCP / Skill 登记到 market/catalog.json。会校验对应文件存在，并写入组件、权限、env 与 settingsSchema。'
      + '不会自动安装；登记后用户在 MCP/市场页面手动安装。',
    inputSchema: {
      type: 'object',
      required: ['id', 'name', 'description'],
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '与 MCP/Skill 目录一致的 id' },
        name: { type: 'string', description: '市场展示名' },
        description: { type: 'string', description: '市场描述' },
        version: { type: 'string', default: '0.1.0' },
        permissions: {
          type: 'array',
          items: { type: 'string' },
          description: '权限标签，如 network:api.example.com；没有就留空',
        },
        env: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'MCP 环境变量；密钥用 ${credential:NAME?}，路径可用 ${projectRoot}',
        },
        settings_schema: {
          type: 'array',
          description: '可选：MCP 配置面板字段（非敏感配置，值走凭据库）',
          items: { type: 'object' },
        },
        include_mcp: { type: 'boolean', description: '是否包含 MCP 组件；默认按目录自动判断' },
        include_skill: { type: 'boolean', description: '是否包含 Skill 组件；默认按目录自动判断' },
        runtime: { type: 'string', enum: ['node', 'python'], default: 'node', description: 'MCP 运行时' },
        tool_prefix: { type: 'string', description: 'MCP 工具前缀；留空表示工具名自带前缀' },
        timeout_ms: { type: 'integer', minimum: 0, description: '单个工具调用超时；0 表示不设超时' },
      },
    },
  },
  {
    name: 'author_validate',
    description:
      '校验已创建的 MCP / Skill 与市场登记：id、文件存在、Skill frontmatter、MCP 语法、catalog JSON。'
      + '不执行任意命令，只用 node --check / python ast.parse 做语法检查。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: '要校验的包 id；留空只校验 catalog.json' },
      },
    },
  },
  {
    name: 'author_status',
    description: '查看作者 MCP 的工作目录、catalog 路径和可用工具。',
    inputSchema: { type: 'object', additionalProperties: false, properties: {} },
  },
]

function status() {
  return {
    provider: 'sigma-plugin-author',
    project_root: projectRoot,
    skills_dir: skillsDir,
    mcp_dir: mcpDir,
    catalog_path: catalogPath,
    catalog_exists: existsSync(catalogPath),
    tools: TOOLS.map((tool) => tool.name),
  }
}

function assertId(value, label = 'id') {
  const id = String(value ?? '').trim()
  if (!ID_PATTERN.test(id)) {
    throw new Error(`${label} 必须是 kebab-case（小写字母/数字/连字符），当前: ${id || '(空)'}`)
  }
  return id
}

function oneLine(value, label) {
  const text = String(value ?? '').trim()
  if (!text) throw new Error(`${label} 不能为空`)
  if (/[\r\n]/u.test(text)) throw new Error(`${label} 不能包含换行`)
  return text
}

function inside(base, target) {
  const rel = relative(resolve(base), resolve(target))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`路径越界: ${target}`)
  }
  return resolve(target)
}

async function readCatalog() {
  try {
    const parsed = JSON.parse(await readFile(catalogPath, 'utf8'))
    if (!Array.isArray(parsed.plugins)) parsed.plugins = []
    return parsed
  } catch (error) {
    if (error && error.code === 'ENOENT') return { version: 1, plugins: [] }
    throw new Error(`读取 market/catalog.json 失败: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function createSkill(args) {
  const id = assertId(args.id, '技能 id')
  const description = oneLine(args.description, 'description')
  const whenToUse = oneLine(args.whenToUse, 'whenToUse')
  const body = String(args.body ?? '').trim()
  if (!body) throw new Error('body 不能为空')
  const dir = inside(skillsDir, join(skillsDir, id))
  const file = join(dir, 'SKILL.md')
  if (existsSync(file) && args.overwrite !== true) {
    throw new Error(`技能已存在: ${id}（传 overwrite=true 才能覆盖）`)
  }
  await mkdir(dir, { recursive: true })
  const content = [
    '---',
    `name: ${id}`,
    `description: ${description}`,
    `whenToUse: ${whenToUse}`,
    '---',
    '',
    body,
    '',
  ].join('\n')
  await writeFile(file, content, 'utf8')
  return { id, path: file, next: '用 author_catalog_register 登记（include_skill=true）' }
}

function mcpTemplate({ id, name, description, toolName }) {
  const info = JSON.stringify({ name: `sigma-${id}`, version: '0.1.0' })
  return `#!/usr/bin/env node
/**
 * ${name} MCP server（stdio，一行一条 JSON-RPC）。
 *
 * 说明：${description}
 *
 * 约定：
 *   - stdout 只输出协议 JSON；日志写 stderr
 *   - 密钥从 process.env 读取，不写死
 *   - 错误用 isError:true 返回，不让进程崩溃
 */

const SERVER_INFO = ${info}
const DEFAULT_PROTOCOL = '2024-11-05'

const TOOLS = [
  {
    name: ${JSON.stringify(toolName)},
    description: ${JSON.stringify(description)},
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
  },
]

function send(message) {
  process.stdout.write(JSON.stringify(message) + '\\n')
}
function respond(id, result) {
  send({ jsonrpc: '2.0', id, result })
}
function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') {
    respond(id, {
      protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
    return
  }
  if (method === 'notifications/initialized') return
  if (method === 'ping') {
    respond(id, {})
    return
  }
  if (method === 'tools/list') {
    respond(id, { tools: TOOLS })
    return
  }
  if (method === 'tools/call') {
    try {
      if (params?.name === ${JSON.stringify(toolName)}) {
        // TODO: 在这里实现真实逻辑。
        respond(id, { content: [{ type: 'text', text: JSON.stringify({ ok: true, message: 'pong' }) }] })
        return
      }
      respond(id, { content: [{ type: 'text', text: '未知工具: ' + String(params?.name) }], isError: true })
    } catch (error) {
      respond(id, {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })
    }
    return
  }
  if (id !== undefined) respondError(id, -32601, '不支持的方法: ' + String(method))
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\\n')
    if (newline < 0) break
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      respondError(null, -32700, 'JSON 解析失败')
      continue
    }
    void handle(message).catch((error) => {
      if (message?.id !== undefined) {
        respondError(message.id, -32603, error instanceof Error ? error.message : String(error))
      }
    })
  }
})
process.stdin.on('end', () => process.exit(0))
`
}

async function createMcp(args) {
  const id = assertId(args.id, 'MCP id')
  const name = String(args.name ?? '').trim() || id
  const description = oneLine(args.description, 'description')
  const toolName = String(args.tool_name ?? '').trim() || `${id.replaceAll('-', '_')}_ping`
  if (!TOOL_NAME_PATTERN.test(toolName)) {
    throw new Error(`tool_name 必须是 snake_case，当前: ${toolName}`)
  }
  const dir = inside(mcpDir, join(mcpDir, id))
  const file = join(dir, 'index.mjs')
  if (existsSync(file) && args.overwrite !== true) {
    throw new Error(`MCP 已存在: ${id}（传 overwrite=true 才能覆盖）`)
  }
  await mkdir(dir, { recursive: true })
  await writeFile(file, mcpTemplate({ id, name, description, toolName }), 'utf8')
  return {
    id,
    path: file,
    next: '用 author_mcp_write_file 写实现，然后 author_catalog_register（include_mcp=true）',
  }
}

async function writeMcpFile(args) {
  const id = assertId(args.id, 'MCP id')
  const file = String(args.file ?? '').trim()
  if (!file || isAbsolute(file) || file.split(/[\\/]/u).includes('..')) {
    throw new Error('file 必须是包内相对路径，不能是绝对路径或包含 ..')
  }
  const packageDir = inside(mcpDir, join(mcpDir, id))
  if (!existsSync(packageDir)) throw new Error(`MCP 目录不存在: ${id}，先调用 author_mcp_create`)
  const target = inside(packageDir, join(packageDir, file))
  const content = String(args.content ?? '')
  if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
    throw new Error(`文件超过 ${MAX_FILE_BYTES} 字节，拒绝写入`)
  }
  await mkdir(resolve(target, '..'), { recursive: true })
  await writeFile(target, content, 'utf8')
  return { id, path: target, bytes: Buffer.byteLength(content, 'utf8') }
}

function normalizeSettingsSchema(raw) {
  if (raw === undefined) return undefined
  if (!Array.isArray(raw)) throw new Error('settings_schema 必须是数组')
  // 只保留 mcp-client 配置面板认识的字段；required 等未知字段会让 mcp-client 配置校验失败。
  const allowed = ['allowCustom', 'customPlaceholder', 'placeholder', 'help', 'options']
  return raw.map((field, index) => {
    if (!field || typeof field !== 'object' || Array.isArray(field)) {
      throw new Error(`settings_schema[${index}] 必须是对象`)
    }
    const credential = String(field.credential ?? '').trim()
    const label = String(field.label ?? '').trim()
    const type = field.type === 'select' ? 'select' : 'text'
    if (!credential || !label) throw new Error(`settings_schema[${index}] 需要 credential 和 label`)
    const next = { credential, label, type }
    for (const key of allowed) {
      if (field[key] !== undefined) next[key] = field[key]
    }
    if (next.options !== undefined) {
      if (!Array.isArray(next.options)) throw new Error(`settings_schema[${index}].options 必须是数组`)
      next.options = next.options.map((option) => ({
        value: String(option?.value ?? ''),
        label: String(option?.label ?? ''),
      }))
    }
    return next
  })
}

async function registerCatalog(args) {
  const id = assertId(args.id)
  const name = oneLine(args.name, 'name')
  const description = oneLine(args.description, 'description')
  const version = String(args.version ?? '').trim() || '0.1.0'
  const runtime = args.runtime === 'python' ? 'python' : 'node'
  const mcpFile = join(mcpDir, id, runtime === 'python' ? 'server.py' : 'index.mjs')
  const skillFile = join(skillsDir, id, 'SKILL.md')
  const hasMcp = existsSync(mcpFile)
  const hasSkill = existsSync(skillFile)
  const includeMcp = args.include_mcp === undefined ? hasMcp : args.include_mcp === true
  const includeSkill = args.include_skill === undefined ? hasSkill : args.include_skill === true
  if (!includeMcp && !includeSkill) throw new Error('include_mcp 与 include_skill 至少一个为 true')
  if (includeMcp && !hasMcp) throw new Error(`MCP 入口不存在: ${mcpFile}`)
  if (includeSkill && !hasSkill) throw new Error(`Skill 文件不存在: ${skillFile}`)

  const env = args.env && typeof args.env === 'object' && !Array.isArray(args.env) ? args.env : {}
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== 'string') throw new Error(`env.${key} 必须是字符串`)
  }
  const settingsSchema = normalizeSettingsSchema(args.settings_schema)
  const components = []
  if (includeMcp) {
    components.push({
      type: 'mcp',
      id,
      config: {
        id,
        transport: 'stdio',
        toolPrefix: typeof args.tool_prefix === 'string' ? args.tool_prefix : '',
        ...(Number.isInteger(args.timeout_ms) ? { timeoutMs: args.timeout_ms } : {}),
        command: runtime === 'python' ? 'python' : 'node',
        args: [`\${projectRoot}/mcp/${id}/${runtime === 'python' ? 'server.py' : 'index.mjs'}`],
        ...(Object.keys(env).length > 0 ? { env } : {}),
        ...(settingsSchema ? { settingsSchema } : {}),
      },
    })
  }
  if (includeSkill) {
    components.push({ type: 'skill', id, source: { dir: `skills/${id}` } })
  }
  const entry = {
    id,
    name,
    version,
    kind: includeMcp ? 'mcp' : 'skill',
    description,
    ...(Array.isArray(args.permissions) && args.permissions.length > 0
      ? { permissions: args.permissions.map((item) => String(item)) }
      : {}),
    components,
  }

  const catalog = await readCatalog()
  const index = catalog.plugins.findIndex((plugin) => plugin && plugin.id === id)
  if (index >= 0) catalog.plugins[index] = entry
  else catalog.plugins.push(entry)
  await mkdir(resolve(catalogPath, '..'), { recursive: true })
  await writeFile(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8')
  return { id, entry, catalog_path: catalogPath, note: '已登记，用户需要在 MCP/市场页面手动安装' }
}

async function checkSyntax(file) {
  if (file.endsWith('.mjs') || file.endsWith('.js')) {
    await execFileAsync(process.execPath, ['--check', file], { windowsHide: true })
    return
  }
  if (file.endsWith('.py')) {
    await execFileAsync('python', ['-c', `import ast, pathlib; ast.parse(pathlib.Path(${JSON.stringify(file)}).read_text(encoding='utf-8'))`], { windowsHide: true })
  }
}

async function validate(args) {
  const issues = []
  const catalog = await readCatalog().catch((error) => {
    issues.push(error instanceof Error ? error.message : String(error))
    return { plugins: [] }
  })
  if (!Array.isArray(catalog.plugins)) issues.push('catalog.plugins 不是数组')

  const rawId = String(args.id ?? '').trim()
  if (rawId) {
    if (!ID_PATTERN.test(rawId)) issues.push(`id 不合法: ${rawId}`)
    const skillFile = join(skillsDir, rawId, 'SKILL.md')
    const mcpFile = join(mcpDir, rawId, 'index.mjs')
    const pyFile = join(mcpDir, rawId, 'server.py')
    const entry = Array.isArray(catalog.plugins)
      ? catalog.plugins.find((plugin) => plugin && plugin.id === rawId)
      : undefined
    if (!entry) issues.push(`catalog 里没有 ${rawId}`)
    if (existsSync(skillFile)) {
      const text = await readFile(skillFile, 'utf8')
      if (!text.startsWith('---\n')) issues.push('SKILL.md 缺少 frontmatter')
      for (const key of ['name:', 'description:', 'whenToUse:']) {
        if (!text.includes(key)) issues.push(`SKILL.md frontmatter 缺少 ${key}`)
      }
    } else if (!existsSync(mcpFile) && !existsSync(pyFile)) {
      issues.push(`既没有 Skill 也没有 MCP 入口: ${rawId}`)
    }
    if (existsSync(mcpFile)) {
      try {
        await checkSyntax(mcpFile)
      } catch (error) {
        issues.push(`MCP 语法检查失败: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (existsSync(pyFile)) {
      try {
        await checkSyntax(pyFile)
      } catch (error) {
        issues.push(`Python MCP 语法检查失败: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (entry) {
      const components = Array.isArray(entry.components) ? entry.components : []
      if (components.length === 0) issues.push('catalog 条目没有 components')
      for (const component of components) {
        if (component?.type === 'mcp') {
          const config = component.config ?? {}
          if (!config.id) issues.push('MCP 组件缺少 config.id')
          if (!config.command) issues.push('MCP 组件缺少 command')
          const env = config.env ?? {}
          for (const [key, value] of Object.entries(env)) {
            if (typeof value !== 'string') issues.push(`env.${key} 不是字符串`)
            if (/\$\{credential:([^}]+)\}/u.test(value)) continue
            if (typeof value === 'string' && (value.includes('${projectRoot}') || !value.includes('${'))) continue
            issues.push(`env.${key} 占位符格式可疑: ${value}`)
          }
        }
      }
    }
  }

  return { ok: issues.length === 0, issues, checked: rawId || '(catalog only)' }
}

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`)
}

function respond(id, result) {
  send({ jsonrpc: '2.0', id, result })
}

function respondError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } })
}

async function handle(message) {
  const { id, method, params } = message
  if (method === 'initialize') {
    respond(id, {
      protocolVersion: params?.protocolVersion || DEFAULT_PROTOCOL,
      capabilities: { tools: {} },
      serverInfo: SERVER_INFO,
    })
    return
  }
  if (method === 'notifications/initialized') return
  if (method === 'ping') {
    respond(id, {})
    return
  }
  if (method === 'tools/list') {
    respond(id, { tools: TOOLS })
    return
  }
  if (method === 'tools/call') {
    const name = params?.name
    const args = params?.arguments ?? {}
    try {
      if (name === 'author_status') {
        respond(id, { content: [{ type: 'text', text: JSON.stringify(status(), null, 2) }] })
        return
      }
      const handlers = {
        author_skill_create: createSkill,
        author_mcp_create: createMcp,
        author_mcp_write_file: writeMcpFile,
        author_catalog_register: registerCatalog,
        author_validate: validate,
      }
      const handler = handlers[name]
      if (!handler) {
        respond(id, { content: [{ type: 'text', text: `未知工具: ${String(name)}` }], isError: true })
        return
      }
      const result = await handler(args)
      respond(id, { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] })
    } catch (error) {
      respond(id, {
        content: [{ type: 'text', text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      })
    }
    return
  }
  if (id !== undefined) respondError(id, -32601, `不支持的方法: ${String(method)}`)
}

let buffer = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', (chunk) => {
  buffer += chunk
  for (;;) {
    const newline = buffer.indexOf('\n')
    if (newline < 0) break
    const line = buffer.slice(0, newline).trim()
    buffer = buffer.slice(newline + 1)
    if (!line) continue
    let message
    try {
      message = JSON.parse(line)
    } catch {
      respondError(null, -32700, 'JSON 解析失败')
      continue
    }
    void handle(message).catch((error) => {
      if (message?.id !== undefined) {
        respondError(message.id, -32603, error instanceof Error ? error.message : String(error))
      }
    })
  }
})
process.stdin.on('end', () => process.exit(0))
