import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { assertValidConfig, type JsonSchema } from './config.ts'
import { PluginError } from './errors.ts'

export type PluginKind = 'tool' | 'agent' | 'ui' | 'asset' | 'provider'
export type PluginRuntimeKind = 'node' | 'python' | 'browser'

/** 声明式界面视图：宿主负责渲染，插件只提交数据。 */
export type PluginUiView = 'list' | 'table' | 'keyvalue' | 'json' | 'log'

/** 面板数据源：绑定本插件已声明的 RPC 操作。 */
export interface PluginUiSource {
  operation: string
  /** 参数值里的 `${sessionId}` 等占位符由宿主替换。 */
  params?: Record<string, unknown>
  /** 大于 0 时按此间隔自动刷新（毫秒）。 */
  pollMs?: number
}

export interface PluginUiPanel {
  id: string
  title: string
  /** 默认 json。 */
  view?: PluginUiView
  source: PluginUiSource
  /** 展示/提取的字段（list、table、keyvalue 使用）。 */
  fields?: string[]
  emptyText?: string
}

/** 面板上的按钮：调用本插件的 RPC 操作，参数同样支持占位符。 */
export interface PluginUiAction {
  label: string
  operation: string
  params?: Record<string, unknown>
  confirm?: boolean
}

/**
 * 插件向宿主提交的界面声明。市场插件不带前端代码也能获得界面，
 * 同时宿主可以据此推导“哪些操作为界面开放”。
 */
export interface PluginUiSpec {
  slot?: string
  title?: string
  order?: number
  panels: PluginUiPanel[]
  actions?: PluginUiAction[]
}

const UI_VIEWS: PluginUiView[] = ['list', 'table', 'keyvalue', 'json', 'log']

const UI_SOURCE_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['operation'],
  properties: {
    operation: { type: 'string' },
    params: { type: 'object', additionalProperties: true },
    pollMs: { type: 'integer', minimum: 0 },
  },
}

const UI_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    slot: { type: 'string' },
    title: { type: 'string' },
    order: { type: 'integer' },
    panels: {
      type: 'array',
      minItems: 1,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'title', 'source'],
        properties: {
          id: { type: 'string' },
          title: { type: 'string' },
          view: { type: 'string', enum: UI_VIEWS },
          source: UI_SOURCE_SCHEMA,
          fields: { type: 'array', items: { type: 'string' } },
          emptyText: { type: 'string' },
        },
      },
    },
    actions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['label', 'operation'],
        properties: {
          label: { type: 'string' },
          operation: { type: 'string' },
          params: { type: 'object', additionalProperties: true },
          confirm: { type: 'boolean' },
        },
      },
    },
  },
  required: ['panels'],
}

/** plugin.json：内核在导入插件代码之前唯一需要读懂的东西。 */
export interface PluginManifest {
  id: string
  name: string
  version: string
  kind: PluginKind
  description?: string
  runtime?: PluginRuntimeKind
  entry?: string
  inject?: string[]
  configSchema?: JsonSchema
  permissions?: string[]
  dependencies?: string[]
  /** 声明式界面：由宿主通用渲染，插件不需要自带前端代码。 */
  ui?: PluginUiSpec
  /** UI 插件为 true 时禁止用户禁用，用于插件管理器等自举入口。 */
  locked?: boolean
  /** 当前工作区带自身目录标签时隐藏并锁定该插件（不可启用/修改配置）。 */
  selfWorkspaceLock?: boolean
}

const KINDS: PluginKind[] = ['tool', 'agent', 'ui', 'asset', 'provider']
const RUNTIMES: PluginRuntimeKind[] = ['node', 'python', 'browser']

const MANIFEST_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'version', 'kind'],
  properties: {
    id: { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' },
    name: { type: 'string' },
    version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+(?:[-+].*)?$' },
    kind: { type: 'string', enum: KINDS },
    description: { type: 'string' },
    runtime: { type: 'string', enum: RUNTIMES },
    entry: { type: 'string' },
    inject: { type: 'array', items: { type: 'string' } },
    configSchema: { type: 'object', additionalProperties: true },
    permissions: { type: 'array', items: { type: 'string' } },
    dependencies: { type: 'array', items: { type: 'string' } },
    ui: UI_SCHEMA,
    locked: { type: 'boolean' },
    selfWorkspaceLock: { type: 'boolean' },
  },
}

export function validateManifest(value: unknown, source: string): PluginManifest {
  assertValidConfig(MANIFEST_SCHEMA, value, `插件清单 ${source}`)
  return value as PluginManifest
}

export async function readManifest(pluginDir: string): Promise<PluginManifest> {
  const path = join(pluginDir, 'plugin.json')
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    throw new PluginError(`读取插件清单失败: ${path}`, { cause: error })
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    throw new PluginError(`插件清单不是合法 JSON: ${path}`, { cause: error })
  }
  return validateManifest(parsed, path)
}

export function manifestEntry(manifest: PluginManifest): string {
  if (manifest.entry) return manifest.entry
  return (manifest.runtime ?? 'node') === 'python' ? './plugin.py' : './src/index.ts'
}

/**
 * 声明式界面引用了哪些 RPC 操作。宿主据此给界面会话授予最小权限，
 * 而不是让界面拥有一张写死的权限表。
 */
export function uiRpcPermissions(pluginId: string, ui: PluginUiSpec | undefined): string[] {
  if (!ui) return []
  const operations = [
    ...ui.panels.map((panel) => panel.source.operation),
    ...(ui.actions ?? []).map((action) => action.operation),
  ]
  return [...new Set(operations)].map((operation) => `rpc:${pluginId}:${operation}`)
}
