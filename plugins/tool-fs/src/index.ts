import {
  type Context,
  type JsonSchema,
  type KernelPaths,
  type SessionStore,
  type ToolRegistry,
} from '@sigma-plus/core'
import { DEFAULT_IGNORED } from './paths.ts'
import { FS_DEFAULTS, createFsTools, type FsSettings } from './tools.ts'
import { FsSnapshotStore, registerSnapshotRpc } from './snapshots.ts'

export interface FsConfig {
  maxReadBytes?: number
  maxImageBytes?: number
  maxReadLines?: number
  maxSearchResults?: number
  allowedRoots?: string[]
  ignored?: string[]
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    maxReadBytes: {
      type: 'integer',
      minimum: 1024,
      default: FS_DEFAULTS.maxReadBytes,
      description: '单次读取/搜索的单文件字节上限',
    },
    maxImageBytes: {
      type: 'integer',
      minimum: 65536,
      default: FS_DEFAULTS.maxImageBytes,
      description: 'read 读取图片时的字节上限；超过会提示压缩或裁剪',
    },
    maxReadLines: {
      type: 'integer',
      minimum: 1,
      default: FS_DEFAULTS.maxReadLines,
      description: 'read 单次返回的最大行数',
    },
    maxSearchResults: {
      type: 'integer',
      minimum: 1,
      default: FS_DEFAULTS.maxSearchResults,
      description: 'glob / grep 单次返回的最大条数',
    },
    allowedRoots: {
      type: 'array',
      items: { type: 'string' },
      description: '会话工作目录之外额外允许访问的根目录',
    },
    ignored: {
      type: 'array',
      items: { type: 'string' },
      description: '额外跳过的目录名（默认已跳过 node_modules、.git、dist 等）',
    },
  },
}

export const inject = ['tools', 'session', 'rpc', 'paths']

interface WorkspaceRuntime {
  extras(): string[]
}

/**
 * 基础文件能力：read / write / edit / glob / grep。
 * 全部走 tools 注册表，内核与 loop 都不认识 fs —— 这里的 "locked" 由清单声明，
 * 只表达"不可被用户禁用"，不表达"写死在内核里"。
 */
export function apply(ctx: Context, config: FsConfig): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const sessions = ctx.require<SessionStore>('session')
  const paths = ctx.require<KernelPaths>('paths')
  const snapshots = new FsSnapshotStore(sessions, paths)
  registerSnapshotRpc(ctx, snapshots)
  const settings: FsSettings = {
    maxReadBytes: config.maxReadBytes ?? FS_DEFAULTS.maxReadBytes,
    maxImageBytes: config.maxImageBytes ?? FS_DEFAULTS.maxImageBytes,
    maxReadLines: config.maxReadLines ?? FS_DEFAULTS.maxReadLines,
    maxSearchResults: config.maxSearchResults ?? FS_DEFAULTS.maxSearchResults,
    allowedRoots: config.allowedRoots ?? [],
    extraRoots: () => ctx.get<WorkspaceRuntime>('workspace')?.extras() ?? [],
    ignored: new Set([...DEFAULT_IGNORED, ...(config.ignored ?? [])]),
  }

  for (const tool of createFsTools(settings, snapshots)) {
    ctx.effect(() => tools.register(tool))
  }
}
