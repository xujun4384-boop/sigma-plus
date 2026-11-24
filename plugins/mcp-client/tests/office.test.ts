import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  Kernel,
  createLogger,
  type ToolDefinition,
  type ToolExecutionContext,
} from '@sigma-plus/core'

const silent = createLogger('test', { minLevel: 'error', sink: () => undefined })

const OFFICE_TOOLS = [
  'read_docx',
  'write_docx',
  'edit_docx',
  'search_docx',
  'read_xlsx',
  'write_xlsx',
  'edit_xlsx',
  'read_pdf',
  'read_pptx',
  'convert_pptx',
]

function execFor(cwd: string): ToolExecutionContext {
  return {
    sessionId: 'office-test',
    cwd,
    signal: new AbortController().signal,
    logger: silent,
    progress: () => undefined,
    emit: () => Promise.reject(new Error('office 工具不应写会话事件')),
  }
}

function toolOf(kernel: Kernel, name: string): ToolDefinition<Record<string, unknown>> {
  const tool = kernel.tools.get(name)
  assert.ok(tool, `${name} 应已注册`)
  return tool as unknown as ToolDefinition<Record<string, unknown>>
}

test('office MCP server 注册十个工具，并能读写 docx / xlsx', async () => {
  const projectRoot = process.cwd()
  const home = await mkdtemp(join(tmpdir(), 'sigma-office-'))
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [{
      id: 'mcp-client',
      path: join(projectRoot, 'plugins', 'mcp-client'),
      config: {
        servers: [{
          id: 'office',
          toolPrefix: '',
          command: 'python',
          args: [join(projectRoot, 'mcp', 'office', 'server.py')],
          // 模拟中文 Windows 的默认 GBK stdio：server 必须自己切到 UTF-8，
          // 否则中文路径的 tools/call 会在 JSON 解析阶段就被丢掉。
          env: {
            PYTHONDONTWRITEBYTECODE: '1',
            PYTHONIOENCODING: 'gbk',
          },
        }],
      },
    }],
  }), 'utf8')

  const kernel = await Kernel.create({ projectRoot, profilePath, homeDir: home, logger: silent })
  await kernel.load()
  try {
    const state = await kernel.rpc.invoke('mcp-client', 'state') as {
      servers: Array<{ id: string; tools: string[]; error?: string }>
    }
    const server = state.servers.find((item) => item.id === 'office')
    assert.ok(server)
    assert.equal(server.error, undefined)
    assert.deepEqual([...server.tools].sort(), [...OFFICE_TOOLS].sort())
    for (const name of OFFICE_TOOLS) assert.ok(kernel.tools.get(name), `${name} 应已注册`)

    const work = await mkdtemp(join(tmpdir(), 'sigma-office-work-'))
    const relative = await toolOf(kernel, 'read_docx').execute({
      file_path: 'relative.docx',
    }, execFor(work))
    assert.equal(relative.ok, false)
    assert.match(relative.content, /绝对路径/u)

    const docxPath = join(work, '探针文档.docx')
    const written = await toolOf(kernel, 'write_docx').execute({
      output_path: docxPath,
      doc_type: 'general',
      title: '探针文档',
      content: '第一段正文\n第二段正文',
    }, execFor(work))
    assert.equal(written.ok, true, written.content)

    const read = await toolOf(kernel, 'read_docx').execute({
      file_path: docxPath,
      include_metadata: true,
    }, execFor(work))
    assert.equal(read.ok, true, read.content)
    assert.match(read.content, /第一段正文/u)
    assert.match(read.content, /第二段正文/u)

    // 表格必须返回单元格内容，不能只报行列数。
    const tablePath = join(work, '表格文档.docx')
    const tableWritten = await toolOf(kernel, 'write_docx').execute({
      output_path: tablePath,
      title: '表格测试',
      blocks: [{
        type: 'table',
        rows: [['项目', '金额'], ['合计', '1200']],
      }],
    }, execFor(work))
    assert.equal(tableWritten.ok, true, tableWritten.content)
    const tableRead = await toolOf(kernel, 'read_docx').execute({
      file_path: tablePath,
      extract_tables: true,
    }, execFor(work))
    assert.equal(tableRead.ok, true, tableRead.content)
    assert.match(tableRead.content, /1200/u)

    const xlsxPath = join(work, '统计表.xlsx')
    const sheet = await toolOf(kernel, 'write_xlsx').execute({
      file_path: xlsxPath,
      sheets: [{ name: '统计', headers: ['项目', '金额'], data: [['合计', 1200]] }],
    }, execFor(work))
    assert.equal(sheet.ok, true, sheet.content)

    const cells = await toolOf(kernel, 'read_xlsx').execute({ file_path: xlsxPath }, execFor(work))
    assert.equal(cells.ok, true, cells.content)
    assert.match(cells.content, /统计/u)
    assert.match(cells.content, /1200/u)
  } finally {
    await kernel.dispose()
  }
})
