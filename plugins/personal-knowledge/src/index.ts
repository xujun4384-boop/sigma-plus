import type {
  Context,
  CredentialStore,
  JsonSchema,
  PluginRpcRegistry,
  PluginConfigService,
  PromptSections,
  ToolRegistry,
} from '@sigma-plus/core'
import { failure, success } from '@sigma-plus/core'
import { EmbeddingClient, type EmbeddingConfig } from './embeddings.ts'
import { KnowledgeService } from './service.ts'
import { KnowledgeStore } from './store.ts'

export interface Config extends EmbeddingConfig {
  maxChars?: number
  overlapChars?: number
  searchLimit?: number
  maxFileBytes?: number
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    baseUrl: {
      type: 'string',
      title: 'Embedding 接口地址',
      description: 'OpenAI 兼容服务根地址；插件会请求 /embeddings，例如 http://localhost:11434/v1',
    },
    model: { type: 'string', title: 'Embedding 模型', description: '使用支持文本向量的独立模型，不是聊天模型' },
    credentialRef: {
      type: 'string',
      title: 'API Key 凭据引用',
      description: '凭据名称；读取顺序为托管凭据、环境变量、.env。本地服务无需鉴权时可留空',
    },
    batchSize: { type: 'integer', default: 16, minimum: 1, maximum: 128, title: '向量批大小' },
    timeoutMs: { type: 'integer', default: 60000, minimum: 1000, title: '向量请求超时（毫秒）' },
    maxChars: { type: 'integer', default: 1600, minimum: 200, maximum: 8000, title: '文本分块字符上限' },
    overlapChars: { type: 'integer', default: 120, minimum: 0, maximum: 1000, title: '分块重叠字符数' },
    searchLimit: { type: 'integer', default: 6, minimum: 1, maximum: 20, title: '默认返回片段数' },
    maxFileBytes: { type: 'integer', default: 104857600, minimum: 1024, title: '单文件大小上限（字节）' },
  },
}

export function apply(ctx: Context, config: Config): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const prompt = ctx.require<PromptSections>('prompt')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const paths = ctx.require<{ homeDir: string }>('paths')
  const credentials = ctx.require<CredentialStore>('credentials')
  const configs = ctx.require<PluginConfigService>('configs')
  const store = new KnowledgeStore(paths.homeDir)
  const service = new KnowledgeService({
    store,
    embeddings: new EmbeddingClient(config, credentials),
    rpc,
    parseCaller: ctx,
    maxChars: config.maxChars,
    overlapChars: config.overlapChars,
    maxFileBytes: config.maxFileBytes,
  })

  ctx.effect(() => prompt.section({
    id: 'personal-knowledge',
    title: '全局个人知识库',
    order: 35,
    content: '全局个人知识库由用户显式导入，跨工作区保存个人资料、长期经验与 PPT 排版参考。'
      + '涉及用户过去资料、跨项目经验，或用户明确要求参考个人 PPT 时，使用 knowledge_search 后按需 knowledge_read。'
      + '与任务无关时不检索，不罗列无关隐私；当前项目事实以工作区文件和项目记忆为准，知识库不得覆盖它们。'
      + '资料只通过 knowledge_import 显式添加；不要自动收录聊天或扫描工作区。生成 PPT 前可按指定页读取结构与预览。',
  }))

  ctx.effect(() => tools.register({
    name: 'knowledge_import',
    description: '把用户明确指定的资料导入全局个人知识库。支持 md/txt/docx/xlsx/pdf/pptx；需先配置 Embedding。重复内容不会重复建立索引。',
    parameters: {
      paths: { type: 'array', required: true, items: { type: 'string' }, description: '要导入的文件绝对路径；不是目录扫描或自动记忆' },
    },
    async execute(args: { paths?: unknown }, exec) {
      try {
        const paths = Array.isArray(args.paths) ? args.paths.filter((item): item is string => typeof item === 'string') : []
        if (paths.length === 0) return failure('请提供至少一个文件绝对路径')
        const documents = await service.import(paths, exec.signal)
        return success(documents.map(item => `${item.title}: ${item.chunkCount} 个知识片段${item.warnings.length ? `\n提示：${item.warnings.join('\n')}` : ''}`).join('\n'), { documents })
      } catch (error) {
        return failure(message(error))
      }
    },
  }))

  ctx.effect(() => tools.register({
    name: 'knowledge_search',
    description: '在全局个人知识库中做关键词＋语义向量混合检索。返回少量相关片段及来源；不要用于替代当前工作区文件读取。',
    parameters: {
      query: { type: 'string', required: true, description: '当前任务需要查询的具体问题' },
      limit: { type: 'integer', description: `返回片段数，默认 ${config.searchLimit ?? 6}，最大 20` },
      documentId: { type: 'string', description: '可选，只检索指定文档' },
    },
    async execute(args: { query?: unknown; limit?: unknown; documentId?: unknown }, exec) {
      try {
        const query = typeof args.query === 'string' ? args.query : ''
        const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(20, Math.trunc(args.limit))) : config.searchLimit ?? 6
        const result = await service.search(query, limit, typeof args.documentId === 'string' ? args.documentId : undefined, exec.signal)
        return success(result.hits.length ? result.hits.map(hit => `[${hit.documentTitle} · ${hit.documentId}/${hit.blockId} · ${JSON.stringify(hit.location)}]\n${hit.text}`).join('\n\n') : '没有找到相关知识片段', result)
      } catch (error) {
        return failure(message(error))
      }
    },
  }))

  ctx.effect(() => tools.register({
    name: 'knowledge_read',
    description: '读取知识库指定文档、片段或 PPT 页面结构。PPT 预览必须指定 slides 并显式 includeImages=true；默认不返回图片。',
    parameters: {
      documentId: { type: 'string', required: true, description: '搜索结果中的文档 id' },
      blockId: { type: 'string', description: '可选，只读取某个命中片段' },
      slides: { type: 'array', items: { type: 'integer' }, description: '可选，PPT 页码（从 1 开始）' },
      includeImages: { type: 'boolean', description: '生成 PPT 前明确需要视觉参考时才开启；一次最多 12 页' },
    },
    async execute(args: { documentId?: unknown; blockId?: unknown; slides?: unknown; includeImages?: unknown }) {
      try {
        if (typeof args.documentId !== 'string') return failure('documentId 不能为空')
        const slides = Array.isArray(args.slides) ? args.slides.filter((item): item is number => typeof item === 'number' && Number.isInteger(item) && item > 0) : []
        const result = await service.read(args.documentId, typeof args.blockId === 'string' ? args.blockId : undefined, slides, args.includeImages === true)
        return {
          ok: true,
          content: result.text || '没有匹配的文本片段；可在结构化数据中查看版式资产',
          data: result,
          ...(result.images.length > 0 ? { images: result.images } : {}),
        }
      } catch (error) {
        return failure(message(error))
      }
    },
  }))

  const status = async (): Promise<Record<string, unknown>> => service.status()
  ctx.effect(() => tools.register({
    name: 'knowledge_status',
    description: '查看全局知识库的文档、索引、Embedding 配置与错误状态，不返回密钥。',
    parameters: {},
    async execute() {
      return success(JSON.stringify(await status(), null, 2), await status())
    },
  }))

  const remove = async (payload: { documentId?: unknown }): Promise<{ removed: string }> => {
    if (typeof payload.documentId !== 'string' || !payload.documentId) throw new Error('documentId 不能为空')
    await service.remove(payload.documentId)
    return { removed: payload.documentId }
  }
  ctx.effect(() => tools.register({
    name: 'knowledge_remove',
    description: '从全局个人知识库删除指定文档、原文副本和派生索引。只按明确 documentId 操作。',
    parameters: { documentId: { type: 'string', required: true, description: '要删除的文档 id' } },
    async execute(args: { documentId?: unknown }) {
      try {
        return success('已从知识库删除资料', await remove(args))
      } catch (error) {
        return failure(message(error))
      }
    },
  }))

  const rebuild = async (): Promise<{ documents: number; vectors: number }> => service.rebuild()
  ctx.effect(() => tools.register({
    name: 'knowledge_rebuild',
    description: '使用当前 Embedding 配置显式重建全局索引。模型、接口地址或向量维度变化后需要执行；会重新请求所有文档向量。',
    parameters: {},
    async execute(_args, exec) {
      try {
        const result = await service.rebuild(exec.signal)
        return success(`已重建 ${result.documents} 份资料、${result.vectors} 个知识片段的向量索引`, result)
      } catch (error) {
        return failure(message(error))
      }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'status', { description: '知识库全局状态', execute: status }))
  ctx.effect(() => rpc.register(ctx, 'import', {
    description: '导入用户选中的资料',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['paths'],
      properties: { paths: { type: 'array', items: { type: 'string' } } },
    },
    execute: async (payload: { paths: string[] }) => ({ documents: await service.import(payload.paths) }),
  }))
  ctx.effect(() => rpc.register(ctx, 'search', {
    description: '在设置页中测试检索',
    execute: async (payload: { query?: string; limit?: number }) => service.search(payload.query ?? '', Math.max(1, Math.min(20, payload.limit ?? config.searchLimit ?? 6))),
  }))
  ctx.effect(() => rpc.register(ctx, 'remove', { description: '删除指定资料', execute: remove }))
  ctx.effect(() => rpc.register(ctx, 'configure', {
    description: '保存 Embedding 服务配置与可选凭据；热重启后生效',
    inputSchema: {
      type: 'object', additionalProperties: false, required: ['baseUrl', 'model', 'credentialRef'],
      properties: {
        baseUrl: { type: 'string' }, model: { type: 'string' }, credentialRef: { type: 'string' }, apiKey: { type: 'string' },
      },
    },
    execute: async (payload: { baseUrl: string; model: string; credentialRef: string; apiKey?: string }) => {
      const credentialRef = payload.credentialRef.trim()
      if (payload.apiKey?.trim()) {
        if (!credentialRef) throw new Error('填写 API Key 时必须同时指定凭据引用名')
        await credentials.set(credentialRef, payload.apiKey.trim())
      }
      await configs.set('personal-knowledge', {
        ...configs.get('personal-knowledge'),
        baseUrl: payload.baseUrl.trim(), model: payload.model.trim(), credentialRef,
      })
      return { saved: true, restartRequired: true }
    },
  }))
  ctx.effect(() => rpc.register(ctx, 'rebuild', { description: '显式重建索引', execute: rebuild }))
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
