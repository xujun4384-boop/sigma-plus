import { join } from 'node:path'
import type {
  Context,
  CredentialStore,
  JsonSchema,
  KernelPaths,
  PluginConfigService,
  PluginRpcRegistry,
} from '@sigma-plus/core'
import { errorMessage } from '@sigma-plus/core'
import { listInputDevices } from './devices.ts'
import {
  resolveSkydiveModelRoute,
  toSkydiveConfigPayload,
  type SigmaOpenAiRoute,
  type SkydiveModelSelection,
} from './model.ts'
import { SkydiveRuntime, resolveInstall, type SkydiveEnvStatus } from './runtime.ts'

export interface SkydivePluginConfig {
  enabled?: boolean
  installDir?: string
  port?: number
  audioDevice?: string
  model?: SkydiveModelSelection
}

export const Config: JsonSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean', default: true, title: '启用 Skydive' },
    installDir: {
      type: 'string',
      title: 'MiniSkydive 安装目录',
      description: '留空自动探测常见安装位置（例如 %LOCALAPPDATA%\\Programs\\MiniSkydive，或环境变量 MINISKYDIVE_HOME）',
    },
    port: {
      type: 'integer',
      minimum: 1024,
      maximum: 65535,
      default: 8790,
      title: '本地服务端口',
      description: 'MiniSkydive 后台引擎监听的本机端口（仅 127.0.0.1）',
    },
    audioDevice: {
      type: 'string',
      title: '麦克风输入设备',
      description: '留空使用系统默认输入设备；也可填设备索引或名称（在 Skydive 控制页可直接选择）',
    },
    model: {
      type: 'object',
      title: '默认识别模型',
      description: '使用 Sigma「模型」页中已配置的 provider/model 与凭据',
      properties: {
        provider: { type: 'string' },
        model: { type: 'string' },
        reasoning: { type: 'string' },
      },
    },
  },
}

interface LlmSelectionServiceLike {
  get(): { provider: string; model: string; reasoning?: string } | null
}

export const inject = ['paths', 'configs', 'credentials', 'rpc']

function normalizePort(value: unknown): number {
  const port = typeof value === 'number' ? Math.trunc(value) : Number(value)
  if (!Number.isFinite(port) || port < 1024 || port > 65535) return 8790
  return port
}

function normalizeAudioDevice(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function normalizeConfig(raw: SkydivePluginConfig): SkydivePluginConfig {
  const audioDevice = normalizeAudioDevice(raw.audioDevice)
  const model = normalizeModel(raw.model)
  return {
    enabled: raw.enabled !== false,
    ...(typeof raw.installDir === 'string' && raw.installDir.trim() !== ''
      ? { installDir: raw.installDir.trim() }
      : {}),
    port: normalizePort(raw.port),
    ...(audioDevice ? { audioDevice } : {}),
    ...(model ? { model } : {}),
  }
}

function normalizeModel(raw: unknown): SkydiveModelSelection | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const record = raw as Record<string, unknown>
  const provider = typeof record.provider === 'string' ? record.provider.trim() : ''
  const model = typeof record.model === 'string' ? record.model.trim() : ''
  const reasoning = typeof record.reasoning === 'string' ? record.reasoning.trim() : ''
  if (!provider && !model) return undefined
  return {
    ...(provider ? { provider } : {}),
    ...(model ? { model } : {}),
    ...(reasoning ? { reasoning } : {}),
  }
}

export function apply(ctx: Context, rawConfig: SkydivePluginConfig = {}): void {
  const paths = ctx.require<KernelPaths>('paths')
  const configs = ctx.require<PluginConfigService>('configs')
  const credentials = ctx.require<CredentialStore>('credentials')
  const rpc = ctx.require<PluginRpcRegistry>('rpc')
  const logger = ctx.logger

  let config: SkydivePluginConfig = normalizeConfig(rawConfig)
  const runtime = new SkydiveRuntime(logger)
  const isEnabled = (): boolean => config.enabled !== false
  const port = (): number => normalizePort(config.port)
  const logsDir = join(paths.homeDir, 'skydive', 'logs')
  const audioDevice = (): string => normalizeAudioDevice(config.audioDevice)

  const sigmaRoutes = (): SigmaOpenAiRoute[] => {
    const cfg = configs.get('llm-openai') as { routes?: SigmaOpenAiRoute[] } | undefined
    return Array.isArray(cfg?.routes) ? cfg.routes : []
  }

  const modelSelection = (override?: SkydiveModelSelection): SkydiveModelSelection => {
    if (override && (override.provider?.trim() || override.model?.trim())) return override
    if (config.model && (config.model.provider?.trim() || config.model.model?.trim())) return config.model
    const global = ctx.get<LlmSelectionServiceLike>('llm-selection')?.get()
    return global
      ? {
          provider: global.provider,
          model: global.model,
          ...(global.reasoning ? { reasoning: global.reasoning } : {}),
        }
      : {}
  }

  const resolveRuntimePayload = (selection = modelSelection()): Record<string, unknown> => {
    const resolved = resolveSkydiveModelRoute(sigmaRoutes(), selection, (ref) => credentials.get(ref))
    if (!resolved.ok) throw new Error(resolved.error)
    return toSkydiveConfigPayload(resolved.route, { virtualCursor: true })
  }

  const checkEnv = (): SkydiveEnvStatus & { port: number } => ({
    ...resolveInstall(config.installDir, process.platform, process.env),
    port: port(),
  })

  const requireReadyInstall = (): { installDir: string; env: SkydiveEnvStatus } => {
    const env = resolveInstall(config.installDir, process.platform, process.env)
    if (!env.ok || !env.installDir) {
      throw new Error(env.issues.join('；') || '未找到可用的 MiniSkydive 安装')
    }
    return { installDir: env.installDir, env }
  }

  const start = async (): Promise<Record<string, unknown>> => {
    if (!isEnabled()) throw new Error('Skydive 插件已禁用（enabled=false）')
    const { installDir } = requireReadyInstall()
    const payload = resolveRuntimePayload()
    const status = await runtime.start({
      installDir,
      port: port(),
      payload,
      launchUi: true,
      logDir: logsDir,
      ...(audioDevice() ? { audioDevice: audioDevice() } : {}),
    })
    return { ...status, model: modelSelection(), audioDevice: audioDevice() }
  }

  const stop = async (): Promise<Record<string, unknown>> => {
    const status = await runtime.stop()
    return { ...status }
  }

  ctx.effect(() => rpc.register(ctx, 'status', {
    description: '查看 Skydive 运行状态、安装探测结果与当前模型选择',
    async execute(): Promise<Record<string, unknown>> {
      return {
        enabled: isEnabled(),
        ...runtime.status(),
        env: checkEnv(),
        model: modelSelection(),
        audioDevice: audioDevice(),
        logsDir,
      }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'checkEnv', {
    description: '探测 MiniSkydive 安装环境（目录、Python 虚拟环境、悬浮条脚本、配置文件）',
    async execute(): Promise<SkydiveEnvStatus & { port: number }> {
      return checkEnv()
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'start', {
    description: '启动 MiniSkydive 后台引擎与悬浮条（需已安装并配置好视觉模型）',
    async execute(): Promise<Record<string, unknown>> {
      return start()
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'enterMode', {
    description: '进入 Skydive 模式：启动 MiniSkydive 并下发当前模型配置',
    async execute(): Promise<Record<string, unknown>> {
      return start()
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'stop', {
    description: '停止 MiniSkydive 后台引擎与悬浮条',
    async execute(): Promise<Record<string, unknown>> {
      return stop()
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'leaveMode', {
    description: '退出 Skydive 模式：停止 MiniSkydive 进程',
    async execute(): Promise<Record<string, unknown>> {
      return stop()
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'setModel', {
    description: '设置 Skydive 使用的模型（provider/model/reasoning），并热更新到运行中的 MiniSkydive',
    async execute(payload: unknown): Promise<Record<string, unknown>> {
      try {
        const data = (payload ?? {}) as Record<string, unknown>
        const provider = typeof data.provider === 'string' ? data.provider.trim() : ''
        const model = typeof data.model === 'string' ? data.model.trim() : ''
        const reasoning = typeof data.reasoning === 'string' ? data.reasoning.trim() : ''
        if (!provider || !model) throw new Error('需要提供 provider 与 model')
        const selection: SkydiveModelSelection = { provider, model, ...(reasoning ? { reasoning } : {}) }
        const resolved = resolveSkydiveModelRoute(sigmaRoutes(), selection, (ref) => credentials.get(ref))
        if (!resolved.ok) throw new Error(resolved.error)
        const stored = normalizeConfig(configs.get('skydive') as SkydivePluginConfig)
        const next: SkydivePluginConfig = { ...stored, model: selection }
        await configs.set('skydive', next as unknown as Record<string, unknown>)
        config = normalizeConfig(next)
        if (runtime.status().state === 'running') {
          await runtime.applyConfig(port(), toSkydiveConfigPayload(resolved.route, { virtualCursor: true }))
        }
        return { ok: true, model: selection }
      } catch (error) {
        throw new Error(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'listAudioDevices', {
    description: '列出本机可用的麦克风输入设备（含系统默认设备标记），用于选择 Skydive 的录音设备',
    async execute(): Promise<Record<string, unknown>> {
      const { env } = requireReadyInstall()
      if (!env.pythonPath) throw new Error('未找到 MiniSkydive 的 Python 环境')
      try {
        const devices = await listInputDevices(env.pythonPath)
        return { ok: true, devices, audioDevice: audioDevice() }
      } catch (error) {
        throw new Error(`读取麦克风设备失败：${errorMessage(error)}`)
      }
    },
  }))

  ctx.effect(() => rpc.register(ctx, 'setAudioDevice', {
    description: '设置 Skydive 使用的麦克风输入设备（空字符串表示系统默认设备）',
    async execute(payload: unknown): Promise<Record<string, unknown>> {
      try {
        const data = (payload ?? {}) as Record<string, unknown>
        const device = normalizeAudioDevice(data.device)
        const stored = normalizeConfig(configs.get('skydive') as SkydivePluginConfig)
        const next: SkydivePluginConfig = { ...stored }
        if (device) next.audioDevice = device
        else delete next.audioDevice
        await configs.set('skydive', next as unknown as Record<string, unknown>)
        config = normalizeConfig(next)
        return {
          ok: true,
          audioDevice: audioDevice(),
          restartRequired: runtime.status().state === 'running',
        }
      } catch (error) {
        throw new Error(errorMessage(error))
      }
    },
  }))

  ctx.effect(() => () => {
    void runtime.stop()
  })
}
