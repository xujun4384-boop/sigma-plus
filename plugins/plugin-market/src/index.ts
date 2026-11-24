import { existsSync } from 'node:fs'
import { isAbsolute, join, resolve } from 'node:path'
import {
  type Context,
  type EventBus,
  type JsonSchema,
  type KernelPaths,
  type PluginConfigService,
  type PluginRpcRegistry,
} from '@sigma-plus/core'
import { loadCatalogs, type MarketCatalogConfig, type MarketEntry } from './catalog.ts'
import { InstalledStore, type InstalledBundle } from './installed.ts'
import { installBundle, uninstallBundle, uninstallEntry } from './installer.ts'

export interface MarketConfig extends MarketCatalogConfig {
  /** 插件安装目录：绝对路径，或相对 home 的路径；默认 <home>/plugins。 */
  dir?: string
  /** 技能安装目录：绝对路径，或相对 home 的路径；默认 <home>/skills。 */
  skillDir?: string
}

export interface MarketEntryView extends MarketEntry {
  installed: InstalledBundle | null
  /** 市场条目与已安装版本是否一致，界面用来显示「可更新」。 */
  updateAvailable: boolean
  /** 已安装包的实时启停状态；未安装为 null。 */
  state: PackageState | null
}

/** 包级启停：单个组件的运行时状态。 */
export interface ComponentState {
  type: 'plugin' | 'skill' | 'mcp'
  id: string
  /** plugin 暂不支持运行时启停，按 true 处理。 */
  enabled: boolean
}

export interface PackageState {
  id: string
  /** 聚合状态：所有可启停的组件都启用才算 true。 */
  enabled: boolean
  components: ComponentState[]
}

export interface MarketService {
  catalog(): Promise<MarketEntryView[]>
  installed(): Promise<InstalledBundle[]>
  install(id: string): Promise<InstalledBundle>
  uninstall(id: string): Promise<void>
  /** 实时聚合包状态：直接读 mcp-client / skill-filesystem 当前配置。 */
  packageState(id: string): Promise<PackageState>
  /** 包级启停：把状态写到各组件所属的插件配置里。 */
  setEnabled(id: string, enabled: boolean): Promise<PackageState>
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    sources: {
      type: 'array',
      items: { type: 'string' },
      default: [],
      description: '市场清单地址：本地文件路径或 http(s) URL',
    },
    dir: {
      type: 'string',
      description: '插件安装目录；默认是 <home>/plugins',
    },
    skillDir: {
      type: 'string',
      description: '技能安装目录；默认是 <home>/skills',
    },
    timeoutMs: { type: 'integer', minimum: 1000, default: 15000 },
  },
}

export const inject = ['rpc', 'paths', 'events', 'configs']

/**
 * 插件市场：读清单、按「能力包」安装/卸载组件。
 * 安装完发出 market/changed 事件，由宿主决定何时重建内核；
 * 插件自己不认识桌面端，也不直接操作别的插件。
 */
export async function apply(ctx: Context, config: MarketConfig = {}): Promise<void> {
  const paths = ctx.require<KernelPaths>('paths')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const events = ctx.require<EventBus>('events')
  const configs = ctx.require<PluginConfigService>('configs')
  const timeoutMs = config.timeoutMs ?? 15000
  const configured = (config.sources ?? []).filter((source) => source.trim())
  // 第一期官方清单随应用内置；配置了 sources 时以配置为准。
  const localCatalog = join(paths.projectRoot, 'market', 'catalog.json')
  const sources = configured.length > 0
    ? configured
    : (existsSync(localCatalog) ? [localCatalog] : [])

  const resolveHome = (value: string | undefined, fallback: string): string => {
    if (!value) return join(paths.homeDir, fallback)
    return isAbsolute(value) ? value : resolve(paths.homeDir, value)
  }
  const pluginsRoot = resolveHome(config.dir, 'plugins')
  const skillsRoot = resolveHome(config.skillDir, 'skills')

  const store = new InstalledStore(join(paths.homeDir, 'market-installed.json'))
  await store.load()

  /** 包级状态实时聚合：直接读 mcp-client.servers 与 skill-filesystem.disabled。 */
  const packageState = (id: string): PackageState => {
    const bundle = store.get(id)
    if (!bundle) throw new Error(`能力包未安装: ${id}`)
    const mcpConfig = configs.get('mcp-client')
    const mcpServers = Array.isArray(mcpConfig.servers) ? mcpConfig.servers : []
    const skillConfig = configs.get('skill-filesystem')
    const skillDisabled = new Set(
      Array.isArray(skillConfig.disabled)
        ? skillConfig.disabled.filter((item): item is string => typeof item === 'string')
        : [],
    )
    const components: ComponentState[] = bundle.components.map((component) => {
      if (component.type === 'mcp') {
        const server = mcpServers.find((item) => (
          item !== null && typeof item === 'object' && (item as { id?: unknown }).id === component.id
        )) as { enabled?: unknown } | undefined
        // 找不到对应 server（比如配置被手工清掉）视为已停用，便于用户发现。
        return { type: 'mcp', id: component.id, enabled: server ? server.enabled !== false : false }
      }
      if (component.type === 'skill') {
        return { type: 'skill', id: component.id, enabled: !skillDisabled.has(component.id) }
      }
      // plugin 暂不支持运行时启停。
      return { type: 'plugin', id: component.id, enabled: true }
    })
    const enabled = components.every((item) => item.enabled)
    return { id, enabled, components }
  }

  const setEnabled = async (id: string, enabled: boolean): Promise<PackageState> => {
    const bundle = store.get(id)
    if (!bundle) throw new Error(`能力包未安装: ${id}`)
    const mcpIds = bundle.components.filter((c) => c.type === 'mcp').map((c) => c.id)
    const skillIds = bundle.components.filter((c) => c.type === 'skill').map((c) => c.id)

    if (mcpIds.length > 0) {
      const current = configs.get('mcp-client')
      const servers = Array.isArray(current.servers) ? current.servers : []
      const next = servers.map((item) => {
        if (item === null || typeof item !== 'object') return item
        const record = item as Record<string, unknown>
        return mcpIds.includes(String(record.id)) ? { ...record, enabled } : item
      })
      await configs.set('mcp-client', { ...current, servers: next })
    }

    if (skillIds.length > 0) {
      const current = configs.get('skill-filesystem')
      const existing = Array.isArray(current.disabled)
        ? current.disabled.filter((item): item is string => typeof item === 'string')
        : []
      const next = enabled
        ? existing.filter((name) => !skillIds.includes(name))
        : [...new Set([...existing, ...skillIds])]
      await configs.set('skill-filesystem', { ...current, disabled: next })
    }

    return packageState(id)
  }

  const catalog = async (): Promise<MarketEntryView[]> => {
    const entries = await loadCatalogs(sources, timeoutMs, ctx.logger)
    return entries.map((entry) => {
      const current = store.get(entry.id) ?? null
      return {
        ...entry,
        installed: current,
        updateAvailable: current !== null && current.version !== entry.version,
        state: current ? packageState(entry.id) : null,
      }
    })
  }

  const service: MarketService = {
    catalog,
    installed: async () => store.list(),
    packageState: async (id) => packageState(id),
    setEnabled,
    async install(id) {
      const entries = await loadCatalogs(sources, timeoutMs, ctx.logger)
      const entry = entries.find((item) => item.id === id)
      if (!entry) throw new Error(`市场里没有这个能力包: ${id}`)
      const installed = await installBundle(entry, {
        plugins: pluginsRoot,
        skills: skillsRoot,
        timeoutMs,
        store,
        configs,
      })
      events.emit('market/changed', { action: 'installed', id, version: installed.version })
      return installed
    },
    async uninstall(id) {
      const bundle = store.get(id)
      if (bundle) {
        await uninstallBundle(bundle, { plugins: pluginsRoot, skills: skillsRoot }, store, configs)
      } else {
        // 兼容包模型之前的插件安装：没有记录，按插件目录清理。
        await uninstallEntry(id, pluginsRoot)
      }
      events.emit('market/changed', { action: 'uninstalled', id })
    },
  }

  ctx.provide<MarketService>('plugin-market', service)

  ctx.effect(() => rpc.register(ctx, 'catalog', {
    description: '读取所有市场清单，并合并本机安装状态',
    execute: () => service.catalog(),
  }))

  ctx.effect(() => rpc.register(ctx, 'installed', {
    description: '列出已安装的能力包及其组件',
    execute: () => service.installed(),
  }))

  ctx.effect(() => rpc.register(ctx, 'install', {
    description: '安装能力包：插件/技能组件落地，全部成功后写安装记录',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
      additionalProperties: false,
    },
    execute: ({ id }: { id: string }) => service.install(id),
  }))

  ctx.effect(() => rpc.register(ctx, 'uninstall', {
    description: '卸载能力包：按安装记录清理插件与技能组件',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
      additionalProperties: false,
    },
    execute: ({ id }: { id: string }) => service.uninstall(id),
  }))

  ctx.effect(() => rpc.register(ctx, 'package-state', {
    description: '读取能力包当前的聚合启停状态（实时从 mcp-client / skill-filesystem 计算）',
    inputSchema: {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' } },
      additionalProperties: false,
    },
    execute: ({ id }: { id: string }) => service.packageState(id),
  }))

  ctx.effect(() => rpc.register(ctx, 'set-enabled', {
    description: '包级启停：同时切换该包所有 MCP server 与技能的启用状态',
    inputSchema: {
      type: 'object',
      required: ['id', 'enabled'],
      properties: {
        id: { type: 'string' },
        enabled: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    execute: async ({ id, enabled }: { id: string; enabled: boolean }) => {
      const next = await service.setEnabled(id, enabled)
      events.emit('market/changed', { action: enabled ? 'enabled' : 'disabled', id })
      return next
    },
  }))
}
