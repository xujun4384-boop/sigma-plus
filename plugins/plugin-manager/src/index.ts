import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type {
  ApprovalBroker,
  Context,
  JsonSchema,
  KernelPaths,
  ToolRegistry,
} from '@sigma-plus/core'

/**
 * 插件管理工具：让模型通过工具调用来扩展当前 profile。
 *
 * 与 DSH 的 plugin_manager 对应，但简化为一层：
 * - list    列出当前 profile 的插件条目（含 path、enabled）
 * - install 把本地目录复制到 homeDir/plugins/ 下，并写入 profile
 * - enable / disable  切换条目的 enabled 状态
 * - remove  从 profile 删除条目（不删磁盘文件）
 *
 * 所有写操作都需要用户审批；安装后由宿主负责 reload 内核。
 */

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    /** 允许安装的插件根目录；默认 homeDir/plugins */
    installRoot: { type: 'string', description: '插件安装到的目录；默认 <homeDir>/plugins' },
  },
}

export const inject = ['tools', 'approval', 'paths']

interface PluginEntry {
  id: string
  path?: string
  enabled?: boolean
  config?: Record<string, unknown>
}

interface Profile {
  plugins: PluginEntry[]
}

async function readProfile(file: string): Promise<Profile> {
  try {
    const text = await readFile(file, 'utf8')
    const parsed = JSON.parse(text) as Profile
    if (!Array.isArray(parsed.plugins)) return { plugins: [] }
    return parsed
  } catch {
    return { plugins: [] }
  }
}

async function writeProfile(file: string, profile: Profile): Promise<void> {
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(profile, null, 2)}\n`, 'utf8')
}

/** 从 bundle 目录读 plugin.json，取 id 和入口信息。 */
async function readBundleManifest(dir: string): Promise<{ id: string; entry: string }> {
  const manifestPath = join(dir, 'plugin.json')
  const text = await readFile(manifestPath, 'utf8')
  const manifest = JSON.parse(text) as { id?: string; entry?: string }
  if (typeof manifest.id !== 'string' || manifest.id.trim() === '') {
    throw new Error('plugin.json 缺少 id')
  }
  if (typeof manifest.entry !== 'string' || manifest.entry.trim() === '') {
    throw new Error('plugin.json 缺少 entry')
  }
  return { id: manifest.id.trim(), entry: manifest.entry.trim() }
}

export function apply(ctx: Context, config: { installRoot?: string }): void {
  const tools = ctx.require<ToolRegistry>('tools')
  const approval = ctx.require<ApprovalBroker>('approval')
  const paths = ctx.require<KernelPaths>('paths')

  const installRoot = config.installRoot ?? join(paths.homeDir, 'plugins')
  const profilePath = join(paths.homeDir, 'profile.json')

  const requireApproval = async (action: string, detail: string, sessionId?: string): Promise<boolean> => {
    const answer = await approval.request({
      title: `插件管理: ${action}`,
      detail,
      reason: '修改 profile 会影响所有会话，请确认',
      ...(sessionId ? { sessionId } : {}),
    })
    return answer === 'allowed-once'
  }

  tools.register({
    name: 'plugin_manager',
    description: '管理当前 profile 的插件：列出、安装、启用、禁用、移除。'
      + '安装会把本地目录复制到插件目录并写入 profile；启用/禁用会切换条目状态。'
      + '所有写操作都需要用户批准，安装后新插件在下次会话生效。',
    parameters: {
      action: {
        type: 'string',
        required: true,
        enum: ['list', 'install', 'enable', 'disable', 'remove'],
        description: '要执行的操作',
      },
      target: {
        type: 'string',
        description: 'install 时是本地 bundle 目录的绝对路径；enable/disable/remove 时是插件 id',
      },
    },
    async execute(args: Record<string, unknown>, exec) {
      const action = args.action as string
      const target = args.target as string | undefined

      // list 不需要审批
      if (action === 'list') {
        const profile = await readProfile(profilePath)
        const entries = profile.plugins.map((entry) => ({
          id: entry.id,
          path: entry.path,
          enabled: entry.enabled !== false,
          hasConfig: entry.config !== undefined,
        }))
        return {
          ok: true,
          content: JSON.stringify(entries, null, 2),
          data: { entries },
        }
      }

      if (target === undefined || target.trim() === '') {
        return { ok: false, content: `${action} 操作需要 target 参数` }
      }

      // 写操作需要审批
      const approved = await requireApproval(action, target, exec.sessionId)
      if (!approved) return { ok: false, content: '用户拒绝了这次插件管理操作' }

      const profile = await readProfile(profilePath)

      switch (action) {
        case 'install': {
          const sourceDir = resolve(target)
          const manifest = await readBundleManifest(sourceDir)
          const pluginId = manifest.id

          // 目标目录：homeDir/plugins/<id>
          const destDir = join(installRoot, pluginId)
          await mkdir(destDir, { recursive: true })
          await cp(sourceDir, destDir, { recursive: true })

          // 写入 profile（用户覆盖层）
          const entry: PluginEntry = {
            id: pluginId,
            path: destDir,
            enabled: true,
          }
          const existingIndex = profile.plugins.findIndex((item) => item.id === pluginId)
          if (existingIndex >= 0) {
            profile.plugins[existingIndex] = { ...profile.plugins[existingIndex], ...entry }
          } else {
            profile.plugins.push(entry)
          }
          await writeProfile(profilePath, profile)

          return {
            ok: true,
            content: `插件 ${pluginId} 已安装到 ${destDir}，并写入 profile。`
              + '新插件在下次会话生效；当前会话仍使用旧工具集。',
            data: { id: pluginId, path: destDir, action: 'installed' },
          }
        }

        case 'enable':
        case 'disable': {
          const enabled = action === 'enable'
          const entry = profile.plugins.find((item) => item.id === target)
          if (!entry) return { ok: false, content: `profile 中找不到插件: ${target}` }
          entry.enabled = enabled
          await writeProfile(profilePath, profile)
          return {
            ok: true,
            content: `插件 ${target} 已${enabled ? '启用' : '禁用'}，下次会话生效。`,
            data: { id: target, enabled, action },
          }
        }

        case 'remove': {
          const index = profile.plugins.findIndex((item) => item.id === target)
          if (index < 0) return { ok: false, content: `profile 中找不到插件: ${target}` }
          profile.plugins.splice(index, 1)
          await writeProfile(profilePath, profile)
          return {
            ok: true,
            content: `插件 ${target} 已从 profile 移除，磁盘文件保留在 ${installRoot}/${target}（可手动删除）。`,
            data: { id: target, action: 'removed' },
          }
        }

        default:
          return { ok: false, content: `未知操作: ${action}` }
      }
    },
  })
}
