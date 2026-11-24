import type { CredentialStore, KernelPaths } from '@sigma-plus/core'
import { McpError } from './errors.ts'

/**
 * MCP 配置里的凭据占位符：`${credential:NAME}`；末尾加 `?` 表示可选，
 * 缺失时解析为空串，让 server 自己决定哪个 provider 可用。
 * 解析顺序由凭据仓库决定（托管存储 > 进程环境 > 本地 .env）。
 */
const PLACEHOLDER = /\$\{credential:([^}]+)\}/gu

export function resolveCredentials<T>(value: T, store: CredentialStore): T {
  if (typeof value === 'string') return resolveString(value, store) as T
  if (Array.isArray(value)) return value.map((item) => resolveCredentials(item, store)) as T
  if (value !== null && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = resolveCredentials(item, store)
    }
    return output as T
  }
  return value
}

function resolveString(value: string, store: CredentialStore): string {
  return value.replace(PLACEHOLDER, (_match, rawName: string) => {
    const raw = rawName.trim()
    const optional = raw.endsWith('?')
    const name = optional ? raw.slice(0, -1).trim() : raw
    if (!name) {
      throw new McpError('CREDENTIAL_MISSING', '凭据占位符缺少名称：${credential:?}')
    }
    const resolved = store.get({ key: name, env: name })
    if (resolved === undefined) {
      if (optional) return ''
      throw new McpError(
        'CREDENTIAL_MISSING',
        `缺少凭据 ${name}：MCP 配置引用了 \${credential:${name}}，但凭据仓库、环境变量与 .env 中都没有该值`,
      )
    }
    return resolved
  })
}

/** 路径占位符：让市场里的 MCP 配置可以引用应用目录，而不是写死绝对路径。 */
export function resolvePaths<T>(value: T, paths: KernelPaths): T {
  if (typeof value === 'string') {
    return value
      .replaceAll('${projectRoot}', paths.projectRoot)
      .replaceAll('${homeDir}', paths.homeDir) as T
  }
  if (Array.isArray(value)) return value.map((item) => resolvePaths(item, paths)) as T
  if (value !== null && typeof value === 'object') {
    const output: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = resolvePaths(item, paths)
    }
    return output as T
  }
  return value
}
