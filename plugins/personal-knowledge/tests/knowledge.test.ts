import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CredentialStore, Kernel, createLogger, type ToolDefinition } from '@sigma-plus/core'
import { EmbeddingClient } from '../src/embeddings.ts'
import { KnowledgeService } from '../src/service.ts'
import { KnowledgeStore } from '../src/store.ts'
import { parseTextDocument } from '../src/text.ts'

const logger = createLogger('test', { minLevel: 'error', sink: () => undefined })

/** 特征哈希词袋向量：通用实现，不针对任何业务关键词。 */
function vectorOf(text: string, dimension = 8): number[] {
  const values = new Array<number>(dimension).fill(0)
  for (const token of text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    let hash = 0
    for (const char of token) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 1000003
    values[hash % dimension] = (values[hash % dimension] ?? 0) + 1
  }
  const norm = Math.hypot(...values) || 1
  return values.map(value => value / norm)
}

interface FakeEmbedding {
  server: Server
  baseUrl: string
  calls: number
}

async function startEmbedding(dimension = 8): Promise<FakeEmbedding> {
  const state: FakeEmbedding = { server: createServer(), baseUrl: '', calls: 0 }
  state.server.on('request', (request, response) => {
    let body = ''
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      state.calls += 1
      const payload = JSON.parse(body) as { input?: unknown }
      const inputs = Array.isArray(payload.input) ? payload.input.map(String) : []
      response.setHeader('Content-Type', 'application/json')
      response.end(JSON.stringify({
        data: inputs.map((text, index) => ({ index, embedding: vectorOf(text, dimension) })),
      }))
    })
  })
  await new Promise<void>(resolve => state.server.listen(0, '127.0.0.1', resolve))
  const address = state.server.address()
  assert.ok(address && typeof address === 'object')
  state.baseUrl = `http://127.0.0.1:${address.port}/v1`
  return state
}

async function setup(options: { model?: string; rpc?: unknown } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'sigma-knowledge-home-'))
  const embedding = await startEmbedding()
  const credentials = new CredentialStore({ file: join(home, 'credentials.json'), env: {} })
  await credentials.load()
  const store = new KnowledgeStore(home)
  const service = new KnowledgeService({
    store,
    embeddings: new EmbeddingClient({
      baseUrl: embedding.baseUrl,
      model: options.model ?? 'fake-embedding',
      batchSize: 2,
    }, credentials),
    ...(options.rpc ? { rpc: options.rpc as never } : {}),
    ...(options.rpc ? { parseCaller: {} as never } : {}),
  })
  return { home, store, service, embedding, cleanup: async () => {
    await new Promise<void>(resolve => embedding.server.close(() => resolve()))
    await rm(home, { recursive: true, force: true })
  } }
}

async function writeSource(name: string, content: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'sigma-knowledge-src-'))
  const path = join(directory, name)
  await writeFile(path, content, 'utf8')
  return path
}

test('段落与标题分块，超长段落再切分并保留来源标题', () => {
  const parsed = parseTextDocument('# 写作偏好\n\n先给结论。\n\n## 排版\n\n少用大段文字。', 'markdown', { maxChars: 400 })
  assert.equal(parsed.format, 'markdown')
  assert.equal(parsed.blocks.length, 2)
  assert.equal(parsed.blocks[0]?.location.heading, '写作偏好')
  assert.equal(parsed.blocks[1]?.location.heading, '排版')
  assert.equal(parsed.blocks[1]?.text, '少用大段文字。')
})

test('全局目录保存资料，导入幂等，检索返回片段与来源', async () => {
  const context = await setup()
  try {
    const path = await writeSource('preferences.md', '# 工作习惯\n\n方案阶段先讨论，确认后再修改代码。\n\n# 排版\n\nPPT 标题左对齐，留白充足。')
    const imported = await context.service.import([path])
    assert.equal(imported.length, 1)
    assert.equal(imported[0]?.chunkCount, 2)
    assert.ok(existsSync(join(context.home, 'personal-knowledge', 'documents.json')), '必须写入全局目录')
    assert.ok(existsSync(imported[0]?.storedSource ?? ''), '应保留原文副本')

    const again = await context.service.import([path])
    assert.equal(again[0]?.id, imported[0]?.id)
    const status = await context.service.status() as { chunkCount: number }
    assert.equal(status.chunkCount, 2, '重复导入不应重复索引')

    const result = await context.service.search('排版 留白', 5)
    assert.equal(result.hits[0]?.documentTitle, 'preferences.md')
    assert.equal(result.hits[0]?.location.heading, '排版')
    assert.match(result.hits[0]?.text ?? '', /留白/u)
  } finally {
    await context.cleanup()
  }
})

test('同一来源更新内容后替换片段，删除时清理派生文件', async () => {
  const context = await setup()
  try {
    const path = await writeSource('notes.md', '# 第一版\n\n旧的结论。')
    const first = await context.service.import([path])
    await writeFile(path, '# 第二版\n\n新的结论。', 'utf8')
    const second = await context.service.import([path])
    assert.equal(second[0]?.id, first[0]?.id)
    const read = await context.service.read(first[0]?.id ?? '')
    assert.match(read.text, /新的结论/u)
    assert.doesNotMatch(read.text, /旧的结论/u)

    await context.service.remove(first[0]?.id ?? '')
    const status = await context.service.status() as { documentCount: number; index?: { vectors: number } }
    assert.equal(status.documentCount, 0)
    assert.equal(status.index?.vectors, 0)
    assert.equal(existsSync(first[0]?.storedSource ?? ''), false, '应删除原文副本')
  } finally {
    await context.cleanup()
  }
})

test('Embedding 模型变化时拒绝混用旧向量，要求显式重建', async () => {
  const context = await setup()
  try {
    const path = await writeSource('plan.md', '# 计划\n\n先做雏形再扩展。')
    await context.service.import([path])
    const other = new KnowledgeService({
      store: context.store,
      embeddings: new EmbeddingClient({ baseUrl: context.embedding.baseUrl, model: 'another-model' }, new CredentialStore({ file: join(context.home, 'unused.json'), env: {} })),
    })
    await assert.rejects(() => other.search('计划', 3), /knowledge_rebuild/u)
    const rebuilt = await context.service.rebuild()
    assert.equal(rebuilt.documents, 1)
    const hits = await context.service.search('雏形', 3)
    assert.equal(hits.hits.length > 0, true)
  } finally {
    await context.cleanup()
  }
})

test('未配置 Embedding 时拒绝导入，不留半成品', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-knowledge-home-'))
  try {
    const store = new KnowledgeStore(home)
    const service = new KnowledgeService({
      store,
      embeddings: new EmbeddingClient({}, new CredentialStore({ file: join(home, 'c.json'), env: {} })),
    })
    const path = await writeSource('a.md', '# A\n\n内容')
    await assert.rejects(() => service.import([path]), /Embedding/u)
    assert.deepEqual(await store.documents(), [])
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('Office 解析结果被保存，PPT 预览复制到知识库并按页返回', async () => {
  const rpc = {
    async invoke(pluginId: string, operation: string, payload: { path: string; renderDir?: string }) {
      if (pluginId !== 'knowledge-office-parser' || operation !== 'parse') throw new Error('未知操作')
      assert.ok(payload.renderDir, 'PPT 应传入临时预览目录')
      await mkdir(payload.renderDir, { recursive: true })
      const preview = join(payload.renderDir, 'slide-1.png')
      await writeFile(preview, Buffer.from('fake-png'))
      return {
        schemaVersion: 1,
        parserVersion: 1,
        format: 'pptx',
        blocks: [
          { id: 'block-1', text: '我的汇报风格：标题左对齐，留白充足。', location: { slide: 1 } },
        ],
        assets: [
          { id: 'slide-1', kind: 'presentation', location: { slide: 1 }, data: { layout: { part: '/ppt/slideLayouts/slideLayout2.xml' }, shapes: [{ bounds: { x: 1, y: 2, width: 3, height: 4 }, zIndex: 0 }] } },
          { id: 'preview-1', kind: 'preview', path: preview, location: { slide: 1 } },
        ],
        warnings: [],
      }
    },
  }
  const context = await setup({ rpc })
  try {
    const path = join(await mkdtemp(join(tmpdir(), 'sigma-knowledge-src-')), 'style.pptx')
    await writeFile(path, Buffer.from('fake-pptx'))
    const [document] = await context.service.import([path])
    assert.equal(document?.format, 'pptx')
    const read = await context.service.read(document?.id ?? '', undefined, [1], false)
    const preview = read.parsed.assets.find(asset => asset.kind === 'preview')
    assert.ok(preview?.path?.startsWith(join(context.home, 'personal-knowledge', 'renders')), '预览必须复制进知识库目录')
    assert.equal(existsSync(preview?.path ?? ''), true)
    assert.equal(read.images.length, 0, '默认不附带图片')

    const withImages = await context.service.read(document?.id ?? '', undefined, [1], true)
    assert.equal(withImages.images[0]?.mediaType, 'image/png')
    await assert.rejects(() => context.service.read(document?.id ?? '', undefined, [], true), /slides/u)
  } finally {
    await context.cleanup()
  }
})

test('内核注册知识库工具与提示，数据落在全局 homeDir', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-knowledge-kernel-'))
  const workspace = await mkdtemp(join(tmpdir(), 'sigma-knowledge-workspace-'))
  await mkdir(join(home), { recursive: true })
  const profilePath = join(home, 'profile.json')
  await writeFile(profilePath, JSON.stringify({
    plugins: [
      { id: 'provider-mock', path: join(process.cwd(), 'plugins', 'provider-mock'), config: { turns: [{ text: 'ok' }] } },
      { id: 'agent-loop', path: join(process.cwd(), 'packages', 'agent-loop') },
      { id: 'personal-knowledge', path: join(process.cwd(), 'plugins', 'personal-knowledge') },
    ],
  }), 'utf8')
  const kernel = await Kernel.create({ projectRoot: process.cwd(), profilePath, homeDir: home, logger })
  try {
    await kernel.load()
    for (const name of ['knowledge_import', 'knowledge_search', 'knowledge_read', 'knowledge_status', 'knowledge_remove', 'knowledge_rebuild']) {
      assert.ok(kernel.tools.get(name), `应注册 ${name}`)
    }
    const prompt = kernel.ctx.require<{ render(): string }>('prompt').render()
    assert.match(prompt, /全局个人知识库/u)
    assert.match(prompt, /与任务无关时不检索/u)
    const statusTool = kernel.tools.get('knowledge_status') as unknown as ToolDefinition<Record<string, unknown>>
    assert.ok(statusTool)
    const result = await statusTool.execute({}, {
      sessionId: 's', cwd: workspace, signal: new AbortController().signal, logger,
      progress: () => undefined, emit: async () => { throw new Error('no') },
    })
    const status = result.data as { root: string; parserAvailable: boolean }
    assert.equal(status.root, join(home, 'personal-knowledge'))
    assert.equal(status.root.startsWith(workspace), false, '不得使用工作区目录')
    assert.equal(status.parserAvailable, false, '未加载 Office 解析插件时应如实报告')
  } finally {
    await kernel.dispose()
    await rm(home, { recursive: true, force: true })
    await rm(workspace, { recursive: true, force: true })
  }
})

test('凭据只用于鉴权请求，不出现在状态输出里', async () => {
  const home = await mkdtemp(join(tmpdir(), 'sigma-knowledge-home-'))
  try {
    const credentials = new CredentialStore({ file: join(home, 'c.json'), env: {} })
    await credentials.load()
    await credentials.set('KNOWLEDGE_KEY', 'secret-value')
    const store = new KnowledgeStore(home)
    const service = new KnowledgeService({
      store,
      embeddings: new EmbeddingClient({ baseUrl: 'http://127.0.0.1:1/v1', model: 'm', credentialRef: 'KNOWLEDGE_KEY' }, credentials),
    })
    const status = await service.status()
    assert.doesNotMatch(JSON.stringify(status), /secret-value/u)
    assert.equal((status.embedding as { credentialConfigured: boolean }).credentialConfigured, true)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
