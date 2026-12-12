import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { formatIssues, validateConfig, type JsonSchema } from '@sigma-plus/core'
import type { AppManifest } from './types.ts'

const COMMAND_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    description: { type: 'string' },
    inputSchema: { type: 'object', additionalProperties: true },
    requiresConfirmation: { type: 'boolean' },
    async: { type: 'boolean' },
  },
}

export const APP_MANIFEST_SCHEMA: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'name', 'version', 'entry'],
  properties: {
    id: { type: 'string', pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' },
    name: { type: 'string' },
    version: { type: 'string' },
    description: { type: 'string' },
    runtime: { type: 'string', enum: ['node'] },
    entry: { type: 'string' },
    autostart: { type: 'boolean' },
    restart: { type: 'string', enum: ['always', 'on-failure', 'never'] },
    permissions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        tools: { type: 'array', items: { type: 'string' } },
      },
    },
    commands: { type: 'object', additionalProperties: COMMAND_SCHEMA },
    state: {
      type: 'object',
      additionalProperties: false,
      properties: {
        snapshotCommand: { type: 'string' },
      },
    },
    events: {
      type: 'object',
      additionalProperties: false,
      properties: {
        types: { type: 'array', items: { type: 'string' } },
      },
    },
    session: {
      type: 'object',
      additionalProperties: false,
      properties: {
        systemFile: { type: 'string' },
        system: { type: 'string' },
        tools: { type: 'array', items: { type: 'string' } },
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoning: { type: 'string' },
        maxIterations: { type: 'integer', minimum: 1 },
      },
    },
    ui: {
      type: 'object',
      additionalProperties: false,
      properties: {
        entry: { type: 'string' },
      },
    },
  },
}

export function validateAppManifest(value: unknown): { manifest?: AppManifest; issues: string[] } {
  const issues = validateConfig(APP_MANIFEST_SCHEMA, value)
  if (issues.length > 0) {
    return { issues: [formatIssues(issues)] }
  }
  return { manifest: value as AppManifest, issues: [] }
}

export async function readAppManifest(dir: string): Promise<AppManifest> {
  const path = join(dir, 'app.json')
  const text = await readFile(path, 'utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`app.json 不是合法 JSON: ${path}`)
  }
  const result = validateAppManifest(parsed)
  if (!result.manifest) {
    throw new Error(`app.json 不合法: ${path}（${result.issues.join('; ')}）`)
  }
  return result.manifest
}

export function assertAppId(id: string): void {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) {
    throw new Error('App id 只能包含小写字母、数字和连字符，且不能以连字符开头或结尾')
  }
}

/** App 默认放在用户文档目录下，不跟项目仓库绑定，避免项目无限增长或被误提交。 */
export function appRoot(): string {
  const override = process.env.SIGMA_APPS_DIR
  if (override && override.trim() !== '') return resolve(override)
  return join(documentsDirectory(), 'SigmaPlus', 'Apps')
}

export function appDirectory(id: string): string {
  return join(appRoot(), id)
}

function documentsDirectory(): string {
  if (process.platform === 'win32') {
    const standard = join(homedir(), 'Documents')
    // Windows 可能把 Documents 重定向到 OneDrive；优先使用真实存在的位置。
    const oneDrive = process.env.OneDrive || process.env.OneDriveCommercial
    if (oneDrive) {
      const redirected = join(oneDrive, 'Documents')
      if (!existsSync(standard) && existsSync(redirected)) return redirected
    }
    return standard
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Documents')
  }
  const xdg = process.env.XDG_DOCUMENTS_DIR
  if (xdg && xdg.trim() !== '') return xdg
  return join(homedir(), 'Documents')
}

/** 只允许读写 App 目录内的相对路径，挡住 ../、绝对路径和盘符逃逸。 */
export function resolveInside(root: string, relativePath: string): string {
  const cleaned = relativePath.replace(/\\/g, '/').trim()
  if (!cleaned) throw new Error('路径不能为空')
  if (isAbsolute(cleaned) || cleaned.startsWith('/')) throw new Error('路径必须是 App 目录内的相对路径')
  if (cleaned.split('/').some((part) => part === '..')) throw new Error('路径不能越界')
  const target = resolve(root, cleaned)
  const rel = relative(root, target)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('路径不能越界')
  return target
}
