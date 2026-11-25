import type { CredentialStore } from '@sigma-plus/core'

/**
 * 配置里的字面值优先；留空时按「托管凭据 → 环境变量 → .env」解析引用。
 * 让同一份插件配置可以跑在任何机器上：密钥不进配置文件，新环境只需注入一次凭据。
 */
export function resolveSetting(
  literal: string | undefined,
  ref: { key?: string; env?: string },
  credentials: CredentialStore,
): string {
  const value = literal?.trim()
  if (value) return value
  const resolved = credentials.get({
    ...(ref.key ? { key: ref.key } : {}),
    ...(ref.env ? { env: ref.env } : {}),
  })
  return resolved?.trim() ?? ''
}
