import type { Context, JsonSchema, PluginRpcRegistry } from '@sigma-plus/core'
import {
  createCatalogService,
  type McpCatalogConfig,
  type McpCatalogService,
} from './catalog.ts'

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    builtin: { type: 'boolean', default: true },
    sources: {
      type: 'array',
      default: [],
      items: { type: 'string' },
      description: 'mcpServers JSON 来源：本地文件绝对路径或 http(s) 地址',
    },
    officialRegistry: {
      type: 'boolean',
      default: true,
      title: '官方 MCP Registry',
      description: '从 registry.modelcontextprotocol.io 拉取公开的 MCP server',
    },
    registries: {
      type: 'array',
      default: [],
      items: { type: 'string' },
      description: '额外的 registry 端点（结构同官方 /v0/servers）',
    },
    timeoutMs: { type: 'integer', minimum: 1000 },
  },
}

export const inject = ['rpc']

/**
 * MCP 目录插件：内置模板 + 任意 mcpServers JSON 来源。
 * 它提供目录服务和 UI 可调用操作，具体安装由调用方写入 mcp-client 配置。
 */
export async function apply(ctx: Context, config: McpCatalogConfig): Promise<void> {
  const catalog = createCatalogService(config, ctx.logger)
  ctx.provide<McpCatalogService>('mcp-catalog', catalog)
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  ctx.effect(() => rpc.register(ctx, 'parse', {
    inputSchema: {
      type: 'object',
      required: ['text'],
      properties: { text: { type: 'string' } },
      additionalProperties: false,
    },
    execute: ({ text }: { text: string }) => {
      if (!text.trim()) throw new Error('缺少 MCP 配置内容')
      return catalog.parse(text)
    },
  }))
}
